import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { apiClient, pythonExecutable, startTestServer } from "./test-server.mjs";

const port = 3180;
const tables = ["family_invitations", "family_links", "file_comments", "project_groups", "poll_votes", "polls", "checkin_marks", "checkins", "removal_requests", "two_step", "rechecks", "exam_draws", "question_extras", "dashboard_layouts", "push_keys", "push_devices", "reminders", "grade_weights", "discussion_posts", "leave_requests", "timetable_slots", "class_codes", "class_teachers", "question_bank", "question_guides", "replaced_submissions", "exam_allowances", "practice_results", "practice_papers", "record_owners", "notebook_progress", "saved_resources", "resource_links", "notice_reads", "notice_details", "task_details", "attendance_topics", "class_details", "profile_photos", "live_interviews", "question_code", "notifications", "notebook_entries", "session_details", "password_resets", "exam_policies", "attempt_signals", "work_reviews"];

test("Release works before the database upgrade, and an administrator can apply it", async (t) => {
  const { db, database } = await startTestServer(t, port);
  // Recreate the state of a deployment whose database still has the previous schema.
  for (const table of tables) await db.query("DROP TABLE " + table);
  await db.query("DELETE FROM schema_migrations WHERE version='2026-12-campus-v7'");

  const password = randomUUID();
  const admin = apiClient(port), teacher = apiClient(port), student = apiClient(port);
  for (const [client, role] of [[admin, "admin"], [teacher, "teacher"], [student, "student"]]) {
    const email = role + "@example.org";
    await client("auth/register", { name: role + " person", email, password, role: "student" }, 201);
    if (role !== "student") {
      await db.execute("UPDATE users SET role=?,approved=1 WHERE email=?", [role, email]);
      await client("auth/login", { email, password, role });
    }
  }
  await db.query("UPDATE users SET approved=1");

  await t.test("existing features keep working on the previous schema", async () => {
    assert.deepEqual(await student("health"), { status: "ok" });
    assert.deepEqual(await student("features"), { campus: false });
    const { id: classId } = await teacher("classes", { name: "Physics", students: ["student@example.org"] }, 201);
    const exam = {
      title: "Before upgrade", subject: "Physics", kind: "exam", durationMinutes: 10, startTime: null, classId,
      questions: [{ type: "mcq", questionText: "Pick", points: 2, options: ["A", "B"], correctOptionIndex: 0 }, { type: "written", questionText: "Why", points: 3 }],
    };
    const { id } = await teacher("exams", exam, 201);
    assert.equal((await student("exams"))[0].needsCode, 0);
    const attempt = await student(`exams/${id}/start`, {});
    await student(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: 0 } });
    await teacher(`submissions/${attempt.id}/review`, { points: [2, 1], feedback: "Good" }, 204);
    assert.equal((await student("submissions"))[0].score, 3);
    assert.equal((await teacher(`exams/${id}/analytics`)).average, 60);
    await teacher("notices", { title: "Lab", description: "Room 4", classId, priority: "urgent" }, 201);
    assert.equal((await student("notices"))[0].priority, "urgent");
    await teacher("attendance", { classId, date: "2026-12-01", period: 1, present: [], late: ["student@example.org"] }, 201);
    assert.equal((await student("attendance/summary"))[0].rate, 100);
    assert.equal((await student("auth/sessions")).length, 1);
    assert.deepEqual(await student("notifications"), { available: false, unread: 0, items: [] });
    assert.deepEqual(await teacher("task-submissions"), []);
  });

  await t.test("features that need new tables explain themselves instead of failing", async () => {
    await student("notebook", undefined, 503);
    await student("notebook", { title: "Note" }, 503);
    await teacher("exams", {
      title: "Held", subject: "Physics", kind: "exam", durationMinutes: 10, startTime: null, classId: null, holdResults: true,
      questions: [{ type: "written", questionText: "Why", points: 3 }],
    }, 503);
    assert.equal((await teacher("exams")).length, 1, "a rejected assessment is rolled back");
    assert.equal((await admin("admin/overview")).upgraded, false);
  });

  await t.test("only administrators can upgrade, and repeating it is safe", async () => {
    await student("admin/database/upgrade", {}, 403);
    await teacher("admin/database/upgrade", {}, 403);
    const [before] = await db.query("SELECT COUNT(*) total FROM submissions");
    assert.deepEqual(await admin("admin/database/upgrade", {}), { applied: true });
    // This session is older than the table that says when the password was given.
    await admin("auth/confirm", { password });
    assert.deepEqual(await admin("admin/database/upgrade", {}), { applied: false });
    const [after] = await db.query("SELECT COUNT(*) total FROM submissions");
    assert.deepEqual(after, before);
    assert.deepEqual(await student("features"), { campus: true });
    await student("notebook", { title: "Note" }, 201);
    const overview = await admin("admin/overview");
    assert.equal(overview.upgraded, true);
    assert.equal(overview.counts.classes, 1);
    assert.equal(overview.submissions.reduce((sum, day) => sum + day.total, 0), 1);
    assert.ok((await admin("admin/audit")).some((entry) => entry.action === "database_upgraded"));
  });

  await t.test("password links are single use, email bound and end old sessions", async () => {
    const { accounts } = await admin("admin/accounts?state=student");
    assert.equal(accounts.length, 1);
    const [target] = accounts;
    await teacher(`admin/accounts/${target.id}/reset`, {}, 403);
    const { token } = await admin(`admin/accounts/${target.id}/reset`, {}, 201);
    const [[stored]] = await db.query("SELECT token_digest FROM password_resets");
    assert.notEqual(stored.token_digest, token);
    const visitor = apiClient(port), next = randomUUID();
    await visitor("auth/reset", { token, email: "teacher@example.org", password: next }, 400);
    await visitor("auth/reset", { token, email: target.email, password: "Password123456!" }, 400);
    await visitor("auth/reset", { token, email: target.email, password: next }, 204);
    await visitor("auth/reset", { token, email: target.email, password: randomUUID() }, 400);
    await student("auth/me", undefined, 401);
    await student("auth/login", { email: target.email, password, role: "student" }, 401);
    await student("auth/login", { email: target.email, password: next, role: "student" });
    // A link stops working once the person picks a password themselves.
    const own = randomUUID();
    const { token: outdated } = await admin(`admin/accounts/${target.id}/reset`, {}, 201);
    await student("auth/password", { current: next, password: own }, 204);
    await visitor("auth/reset", { token: outdated, email: target.email, password: randomUUID() }, 400);
    // It never opens a suspended account or one that became an administrator.
    const { token: blocked } = await admin(`admin/accounts/${target.id}/reset`, {}, 201);
    for (const change of ["suspended=1", "suspended=0,role='admin'"]) {
      await db.query("UPDATE users SET " + change + " WHERE id=?", [target.id]);
      await visitor("auth/reset", { token: blocked, email: target.email, password: randomUUID() }, 400);
    }
    await db.query("UPDATE users SET role='student' WHERE id=?", [target.id]);
    await student("auth/login", { email: target.email, password: own, role: "student" });
    const { accounts: everyone } = await admin("admin/accounts");
    await admin(`admin/accounts/${everyone.find((a) => a.role === "admin").id}/reset`, {}, 403);
  });

  await t.test("broadcasts reach the chosen audience", async () => {
    assert.deepEqual(await admin("admin/broadcast", { title: "Holiday", message: "Closed Friday", audience: "students" }, 201), { recipients: 1 });
    await teacher("admin/broadcast", { title: "No", audience: "everyone" }, 403);
    const inbox = await student("notifications");
    assert.equal(inbox.unread, 1);
    assert.equal(inbox.items[0].title, "Holiday");
    assert.equal((await teacher("notifications")).unread, 0);
  });

  await t.test("a serverless instance adds the tables and clears old sessions as it starts", async () => {
    for (const table of tables) await db.query("DROP TABLE " + table);
    await db.query("DELETE FROM schema_migrations WHERE version='2026-12-campus-v7'");
    await db.query("INSERT INTO sessions(digest,user_id,expires) SELECT REPEAT('0',64),id,'2020-01-01' FROM users LIMIT 1");
    const [before] = await db.query("SELECT COUNT(*) total FROM submissions");
    for (let start = 0; start < 2; start++)
      execFileSync(pythonExecutable, ["-c", "import server; server.catch_up()"], { env: { ...process.env, DB_NAME: database } });
    for (const table of tables) await db.query("SELECT 1 FROM " + table);
    const [[old]] = await db.query("SELECT COUNT(*) total FROM sessions WHERE digest=REPEAT('0',64)");
    assert.equal(old.total, 0);
    assert.deepEqual((await db.query("SELECT COUNT(*) total FROM submissions"))[0], before);
  });
});
