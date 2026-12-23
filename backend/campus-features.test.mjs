import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { apiClient, startTestServer } from "./test-server.mjs";

const port = 3181;

test("Assessment policies, attendance, notebook, grading and notifications", async (t) => {
  const { db } = await startTestServer(t, port);
  const password = randomUUID();
  const teacher = apiClient(port), rival = apiClient(port), ana = apiClient(port), ben = apiClient(port);
  const people = [[teacher, "teacher", "teach"], [rival, "teacher", "rival"], [ana, "student", "ana"], [ben, "student", "ben"]];
  for (const [client, role, name] of people) {
    const email = name + "@example.org";
    await client("auth/register", { name, email, password, role: "student" }, 201);
    if (role === "teacher") {
      await db.execute("UPDATE users SET role='teacher',approved=1 WHERE email=?", [email]);
      await client("auth/login", { email, password, role });
    }
  }
  const { id: classId } = await teacher("classes", { name: "Chemistry", students: ["ana@example.org"] }, 201);
  const question = { type: "mcq", questionText: "Pick A", points: 4, options: ["A", "B"], correctOptionIndex: 0 };
  const exam = { title: "Midterm", subject: "Chemistry", kind: "exam", durationMinutes: 30, startTime: null, classId, questions: [question] };
  const latest = async (client) => (await client("notifications")).items[0];

  await t.test("access codes work in every script", async () => {
    // 40 Tamil letters are 120 bytes, more than bcrypt accepts directly.
    const code = "\u0b95".repeat(40);
    const { id } = await teacher("exams", { ...exam, title: "Tamil", accessCode: code }, 201);
    await ana(`exams/${id}/start`, { accessCode: "\u0b95".repeat(39) + "\u0b99" }, 403);
    await ana(`exams/${id}/start`, { accessCode: code });
    await db.execute("DELETE FROM attempts WHERE exam_id=?", [id]);
    await db.execute("DELETE FROM exams WHERE id=?", [id]);
    await ana("notifications/read", {}, 204);
    await ana("notifications/clear", {}, 204);
  });

  await t.test("access codes, closing time and focus reports", async () => {
    await teacher("exams", { ...exam, startTime: new Date(Date.now() + 7200000).toISOString(), closesAt: new Date(Date.now() + 3600000).toISOString() }, 400);
    await teacher("exams", { ...exam, closesAt: new Date(Date.now() - 1000).toISOString() }, 400);
    const { id } = await teacher("exams", { ...exam, accessCode: "Beaker 7", trackFocus: true, closesAt: new Date(Date.now() + 300000).toISOString() }, 201);
    assert.equal((await latest(ana)).title, "New exam: Midterm");
    assert.equal((await ben("notifications")).unread, 0, "other classes are not notified");
    const [entry] = await ana("exams");
    assert.equal(entry.needsCode, 1);
    assert.ok(!JSON.stringify(entry).includes("$2b$"), "the code hash never reaches students");
    assert.equal((await teacher("exams/" + id)).hasAccessCode, true);
    assert.ok(!JSON.stringify(await teacher("exams/" + id)).includes("$2b$"));
    await ana(`exams/${id}/start`, {}, 403);
    await ana(`exams/${id}/start`, { accessCode: "wrong" }, 403);
    const attempt = await ana(`exams/${id}/start`, { accessCode: " beaker 7 " });
    assert.ok(attempt.remaining <= 300000, "closing time shortens the attempt");
    assert.equal(attempt.trackFocus, true);
    await ana(`exams/${id}/start`, {}, 200);
    await ana(`attempts/${attempt.id}/departure`, { seconds: 12 }, 204);
    await ana(`attempts/${attempt.id}/departure`, { seconds: 5 }, 204);
    await ben(`attempts/${attempt.id}/departure`, { seconds: 5 }, 404);
    const [progress] = await teacher(`exams/${id}/progress`);
    assert.equal(progress.departures, 2);
    assert.equal(progress.awaySeconds, 17);
    await ana(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: 0 } });
    await ana(`attempts/${attempt.id}/departure`, { seconds: 5 }, 404);
    const copy = await teacher(`exams/${id}/duplicate`, {}, 201);
    const detail = await teacher("exams/" + copy.id);
    assert.equal(detail.hasAccessCode, false);
    assert.equal(detail.closesAt, null);
    assert.equal(detail.trackFocus, true);
    await db.execute("UPDATE exam_policies SET closes_at=1,access_hash=NULL WHERE exam_id=?", [id]);
    await teacher("classes/" + classId, { name: "Chemistry", students: ["ana@example.org", "ben@example.org"] }, 200, "PUT");
    await ben(`exams/${id}/start`, {}, 403);
  });

  await t.test("held results stay private until released", async () => {
    const { id } = await teacher("exams", { ...exam, title: "Held final", holdResults: true }, 201);
    const attempt = await ana(`exams/${id}/start`, {});
    await ana(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: 1 } });
    const hidden = (await ana("submissions")).find((row) => row.id === attempt.id);
    assert.equal(hidden.status, "Awaiting release");
    assert.equal(hidden.score, null);
    await ana("submissions/" + attempt.id, undefined, 403);
    assert.equal((await teacher("submissions")).find((row) => row.id === attempt.id).status, "Graded");
    await rival(`exams/${id}/release`, {}, 404);
    await ana(`exams/${id}/release`, {}, 403);
    await teacher(`exams/${id}/release`, {}, 204);
    await teacher(`exams/${id}/release`, {}, 409);
    assert.equal((await ana("submissions")).find((row) => row.id === attempt.id).score, 0);
    assert.equal((await ana("submissions/" + attempt.id)).length, 1);
    assert.equal((await latest(ana)).title, "Results released: Held final");
  });

  await t.test("analytics and exports belong to the owner and are spreadsheet safe", async () => {
    const { id } = await teacher("exams", { ...exam, title: "=SUM(A1)", questions: [question, { type: "written", questionText: "Explain", points: 6 }] }, 201);
    for (const [client, choice] of [[ana, 0], [ben, 1]]) {
      const attempt = await client(`exams/${id}/start`, {});
      await client(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: choice, [attempt.questions[1].id]: "Because" } });
    }
    const review = (await teacher("notifications")).items.find((item) => item.kind === "review");
    assert.match(review.title, /^2 responses to review/);
    const mine = (await teacher("submissions")).filter((row) => row.examId === id);
    await teacher(`submissions/${mine.find((r) => r.name === "ana").id}/review`, { points: [4, 6], feedback: "Great" }, 204);
    await teacher(`submissions/${mine.find((r) => r.name === "ben").id}/review`, { points: [0, 2], feedback: "Review topic 2" }, 204);
    const stats = await teacher(`exams/${id}/analytics`);
    assert.equal(stats.average, 60);
    assert.equal(stats.passRate, 50);
    assert.equal(stats.distribution[9], 1);
    assert.equal(stats.distribution[2], 1);
    assert.deepEqual(stats.questions.map((q) => q.averagePercent), [50, 66.7]);
    await rival(`exams/${id}/analytics`, undefined, 404);
    await ana(`exams/${id}/analytics`, undefined, 403);
    await rival(`exams/${id}/export`, undefined, 404);
    await db.execute("UPDATE submissions SET candidate_name='=HYPERLINK(1)' WHERE exam_id=? AND candidate_name='ben'", [id]);
    const csv = await teacher(`exams/${id}/export`);
    assert.match(csv, /'=HYPERLINK\(1\)/);
    assert.doesNotMatch(csv, /(^|,)=HYPERLINK/m);
  });

  await t.test("attendance statuses, corrections, summary and export", async () => {
    const roll = { classId, date: "2026-12-10", period: 2 };
    await teacher("attendance", { ...roll, present: ["ana@example.org"], late: ["ana@example.org"] }, 400);
    await teacher("attendance", { ...roll, present: ["stranger@example.org"] }, 400);
    await teacher("attendance", { ...roll, present: ["ana@example.org"] }, 201);
    assert.match((await latest(ben)).title, /^Marked absent/);
    const unread = (await ben("notifications")).unread;
    await teacher("attendance", { ...roll, present: ["ana@example.org"] }, 201);
    assert.equal((await ben("notifications")).unread, unread, "saving the same roll again does not repeat the alert");
    const query = `classId=${classId}&date=2026-12-10&period=2`;
    assert.deepEqual((await teacher("attendance/roll?" + query)).statuses, { "ana@example.org": "Present", "ben@example.org": "Absent" });
    await ana("attendance/roll?" + query, undefined, 403);
    await teacher("attendance", { ...roll, present: [], late: ["ana@example.org"], excused: ["ben@example.org"] }, 201);
    await teacher("attendance", { ...roll, period: 3, present: ["ben@example.org"] }, 201);
    const summary = await teacher("attendance/summary?classId=" + classId);
    assert.deepEqual(summary.map((row) => [row.name, row.late, row.excused, row.rate]), [["ana", 1, 0, 50], ["ben", 0, 1, 100]]);
    const own = await ana("attendance/summary?classId=" + classId);
    assert.deepEqual(own.map((row) => row.email), ["ana@example.org"], "students only see their own totals");
    await ana("attendance/export?classId=" + classId, undefined, 403);
    assert.match(await teacher("attendance/export?classId=" + classId), /ana@example\.org,0,1,1,0,2,50/);
  });

  await t.test("private notebook entries are isolated per account", async () => {
    const { id } = await ana("notebook", { title: "Titration", body: "Steps", color: "iris" }, 201);
    await ana("notebook/" + id, { title: "Titration", body: "Updated", color: "stone", pinned: true }, 204, "PUT");
    assert.equal((await ana("notebook"))[0].body, "Updated");
    assert.deepEqual(await ben("notebook"), []);
    assert.deepEqual(await teacher("notebook"), []);
    await ben("notebook/" + id, { title: "Mine" }, 404, "PUT");
    await ben("notebook/" + id, {}, 404, "DELETE");
    await ana("notebook", { title: "x", color: "javascript" }, 400);
    await ana("notebook/" + id, {}, 204, "DELETE");
    assert.deepEqual(await ana("notebook"), []);
  });

  await t.test("coursework grading, topics and safe deletion", async () => {
    const file = { filename: "lab.txt", data: "data:text/plain;base64,SGVsbG8=" };
    await teacher("notes", { title: "Bonds", classId, file, topic: "Unit 1" }, 201);
    await teacher("notes", { title: "Acids", classId, file, topic: "unit 1" }, 201);
    const [[folders]] = await db.query("SELECT COUNT(*) total FROM course_folders");
    assert.equal(folders.total, 1, "topics are reused");
    assert.ok((await ana("notes")).every((note) => note.topic === "Unit 1" && !note.audience));
    assert.deepEqual((await teacher("notes"))[0].audience, ["Chemistry"]);
    await teacher("tasks", { title: "Lab report", classId, file: null, deadline: new Date(Date.now() + 600000).toISOString() }, 201);
    const [task] = await ana("tasks");
    await ana("task-submissions", { taskId: task.id, file }, 201);
    const [work] = await teacher("task-submissions");
    assert.match(work.submitted, /Z$/, "hand-in times must be marked as UTC");
    await ana(`task-submissions/${work.id}/review`, { score: 10, maximum: 10 }, 403);
    await teacher(`task-submissions/${work.id}/review`, { score: 11, maximum: 10 }, 400);
    await teacher(`task-submissions/${work.id}/review`, { score: 8, maximum: 10, feedback: "Label the axes" }, 204);
    const [graded] = await ana("task-submissions");
    assert.deepEqual([graded.score, graded.maximum, graded.feedback], [8, 10, "Label the axes"]);
    assert.deepEqual(await ben("task-submissions"), []);
    await teacher("tasks/" + task.id, {}, 409, "DELETE");
  });

  await t.test("notifications belong to one account", async () => {
    const mine = await ana("notifications");
    assert.ok(mine.unread > 3);
    await ben("notifications/read", { ids: [mine.items[0].id] }, 204);
    assert.equal((await ana("notifications")).unread, mine.unread, "another account cannot mark it read");
    await ana("notifications/read", { ids: [mine.items[0].id] }, 204);
    assert.equal((await ana("notifications")).unread, mine.unread - 1);
    await ana("notifications/read", {}, 204);
    await ana("notifications/clear", {}, 204);
    assert.deepEqual((await ana("notifications")).items, []);
    assert.ok((await ben("notifications")).items.length > 0);
  });

  await t.test("password change and device sign-out", async () => {
    const phone = apiClient(port), next = randomUUID();
    await phone("auth/login", { email: "ana@example.org", password, role: "student" });
    const list = await ana("auth/sessions");
    assert.equal(list.length, 2);
    assert.equal(list.filter((entry) => entry.current).length, 1);
    await ben("auth/sessions/revoke", { id: list.find((entry) => !entry.current).id }, 204);
    await phone("auth/me");
    await ana("auth/sessions/revoke", { id: list.find((entry) => !entry.current).id }, 204);
    await phone("auth/me", undefined, 401);
    await phone("auth/login", { email: "ana@example.org", password, role: "student" });
    await ana("auth/password", { current: "wrong password", password: next }, 403);
    await ana("auth/password", { current: password, password: "aaaaaaaaaaaa" }, 400);
    await ana("auth/password", { current: password, password }, 400);
    await ana("auth/password", { current: password, password: next }, 204);
    await ana("auth/me");
    await phone("auth/me", undefined, 401);
    await phone("auth/login", { email: "ana@example.org", password, role: "student" }, 401);
  });
});
