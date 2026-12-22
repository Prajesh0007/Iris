import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startTestServer } from "./test-server.mjs";

test("Iris authenticated workflows on a disposable database", async (t) => {
  const { db } = await startTestServer(t, 3198);
  const readiness = await fetch("http://127.0.0.1:3198/api/health");
  assert.equal(readiness.status, 200);
  assert.deepEqual(await readiness.json(), { status: "ok" });
  function client() {
    let cookie = "";
    return async (
      path,
      data,
      status = 200,
      method = data === undefined ? "GET" : "POST",
    ) => {
      const r = await fetch("http://127.0.0.1:3198/api/" + path, {
        method,
        body: JSON.stringify(data),
        headers: { cookie, "X-Iris": "1", "Content-Type": "application/json" },
      });
      assert.equal(r.headers.get("cache-control"), "no-store");
      if (r.headers.has("set-cookie")) {
        const cookieHeader = r.headers.get("set-cookie");
        for (const attribute of ["HttpOnly", "SameSite=strict", "Path=/api"])
          assert.ok(cookieHeader.includes(attribute));
      }
      const text = await r.text();
      assert.equal(r.status, status, path + ": " + text.slice(0, 100));
      if (r.headers.has("set-cookie") && status !== 204)
        cookie = r.headers.get("set-cookie").split(";")[0];
      return r.headers.get("content-type")?.includes("json")
        ? JSON.parse(text)
        : text;
    };
  }
  const staff = client(),
    student = client(),
    other = client();
  const password = randomUUID(),
    role = "student",
    email = "student@example.org";
  const creds = { password, role, email };
  await t.test(
    "registration, login, session revocation and role checks",
    async () => {
      await student("exams", undefined, 401);
      await staff(
        "auth/register",
        { ...creds, role: "teacher", name: "T" },
        400,
      );
      await staff(
        "auth/register",
        { ...creds, email: "teacher@example.org", name: "Teacher" },
        201,
      );
      await staff("auth/logout", {}, 204);
      await staff("auth/me", undefined, 401);
      await db.query("UPDATE users SET role='teacher' WHERE name='Teacher'");
      await staff(
        "auth/login",
        { password, email: "teacher@example.org", role: "teacher" },
        403,
      );
      await db.query("UPDATE users SET approved=1 WHERE name='Teacher'");
      await staff("auth/login", {
        password,
        email: "teacher@example.org",
        role: "teacher",
      });
      await student("auth/register", { ...creds, name: "Student" }, 201);
      await other(
        "auth/register",
        { ...creds, email: "other@example.org", name: "Other" },
        201,
      );
      await student("exams", {}, 403);
      assert.deepEqual(await student("exams"), []);
      await staff("classes", { name: "Class", students: [email] }, 201);
    },
  );
  const classId = (await staff("classes"))[0].id;
  await t.test(
    "assessment visibility, autosave, scoring and review",
    async () => {
      const exam = {
        kind: "exam",
        classId,
        title: "Assessment",
        subject: "Math",
        durationMinutes: 15,
        startTime: null,
        questions: [
          {
            type: "mcq",
            questionText: "2+2",
            points: 5,
            options: ["3", "4"],
            correctOptionIndex: 1,
          },
          { type: "written", questionText: "Explain", points: 3 },
        ],
      };
      const { id } = await staff("exams", exam, 201);
      assert.equal((await student("exams")).length, 1);
      assert.deepEqual(await other("exams"), []);
      await other("exams/" + id + "/start", {}, 403);
      const a = await student("exams/" + id + "/start", {});
      assert.ok(!JSON.stringify(a).includes("correctOptionIndex"));
      const answers = { [a.questions[0].id]: 1, [a.questions[1].id]: "Reason" };
      await student("attempts/" + a.id + "/save", { answers });
      assert.equal((await staff("exams/" + id + "/progress"))[0].saved, 2);
      await student("exams/" + id + "/progress", undefined, 403);
      assert.deepEqual(
        (await student("exams/" + id + "/start", {})).answers,
        answers,
      );
      await Promise.all(
        [1, 2].map(() => student("attempts/" + a.id + "/submit", { answers })),
      );
      assert.equal((await student("submissions")).length, 1);
      await student("exams/" + id + "/start", {}, 409);
      const [r] = await student("submissions");
      assert.equal(r.score, 5);
      assert.equal(r.maximum, 8);
      await other("submissions/" + r.id, undefined, 404);
      await staff(
        "submissions/" + r.id + "/review",
        { feedback: "Good", points: [5, 2] },
        204,
      );
      assert.equal((await student("submissions"))[0].score, 7);
      await staff("exams/" + id, {}, 204, "DELETE");
      const interview = await staff(
        "exams",
        { ...exam, kind: "interview", classId: null },
        201,
      );
      const b = await student("exams/" + interview.id + "/start", {});
      await db.execute("UPDATE attempts SET deadline=0 WHERE id=?", [b.id]);
      await student("attempts/" + b.id + "/submit", {
        answers: { [b.questions[0].id]: 1 },
      });
      assert.equal(
        (await student("submissions")).find((s) => s.id === b.id).score,
        0,
      );
    },
  );
  await t.test("campus records, restricted downloads and uploads", async () => {
    const file = {
        filename: "test.txt",
        data: "data:text/plain;base64,SGVsbG8=",
      },
      item = { title: "File", description: "Work" },
      date = new Date(Date.now() + 600000).toISOString();
    for (const [path, body] of Object.entries({
      notes: { ...item, file, classId },
      tasks: { ...item, file, classId, deadline: date },
      notices: item,
      "academic-events": { ...item, date },
      attendance: {
        classId,
        period: 1,
        date: date.slice(0, 10),
        present: [email],
      },
    })) {
      await staff(path, body, 201);
      assert.equal((await student(path)).length, 1);
    }
    const taskId = (await student("tasks"))[0].id;
    await other("tasks/" + taskId + "/download", undefined, 404);
    await student("task-submissions", { taskId, file }, 201);
    const [s] = await staff("task-submissions");
    assert.equal(
      await staff("task-submissions/" + s.id + "/download"),
      "Hello",
    );
    await other("task-submissions/" + s.id + "/download", undefined, 404);
  });
  await t.test(
    "Resource visibility, deadlines and classroom changes",
    async () => {
      assert.deepEqual(await other("notes"), []);
      assert.deepEqual(await other("attendance"), []);
      const [note] = await student("notes");
      assert.equal(await student("notes/" + note.id + "/download"), "Hello");
      await other("notes/" + note.id + "/download", undefined, 404);
      const [task] = await student("tasks");
      assert.equal(await student("tasks/" + task.id + "/download"), "Hello");
      const file = {
        filename: "answer.txt",
        data: "data:text/plain;base64,SGVsbG8=",
      };
      await staff(
        "notes",
        { title: "Notes", file, classId: randomUUID() },
        400,
      );
      await db.execute("UPDATE tasks SET deadline=? WHERE id=?", [
        new Date(Date.now() - 60000).toISOString(),
        task.id,
      ]);
      await student("task-submissions", { taskId: task.id, file }, 409);
      const [roll] = await student("attendance");
      await staff(
        "attendance",
        { period: roll.period, date: roll.date, classId, present: [] },
        201,
      );
      const updated = await student("attendance");
      assert.equal(updated.length, 1);
      assert.equal(updated[0].status, "Absent");
      for (const path of ["notes", "notices", "academic-events"]) {
        const [record] = await staff(path);
        await student(path + "/" + record.id, {}, 403, "DELETE");
        await staff(path + "/" + record.id, {}, 204, "DELETE");
        assert.deepEqual(await staff(path), []);
      }
    },
  );
  await t.test(
    "Scheduled openings and automatic expiry preserve the saved response",
    async () => {
      const { id } = await staff(
        "exams",
        {
          title: "Scheduled",
          kind: "exam",
          subject: "Math",
          durationMinutes: 1,
          classId: null,
          startTime: new Date(Date.now() + 600000).toISOString(),
          questions: [
            {
              type: "mcq",
              questionText: "2+2",
              points: 3,
              options: ["4", "5"],
              correctOptionIndex: 0,
            },
          ],
        },
        201,
      );
      await student("exams/" + id + "/start", {}, 403);
      await db.execute("UPDATE exams SET start_time=NULL WHERE id=?", [id]);
      const attempt = await student("exams/" + id + "/start", {});
      await student("attempts/" + attempt.id + "/save", {
        answers: { [attempt.questions[0].id]: 0 },
      });
      await db.execute("UPDATE attempts SET deadline=0 WHERE id=?", [
        attempt.id,
      ]);
      const timeout = Date.now() + 20000;
      let result;
      do {
        result = (await student("submissions")).find(
          (s) => s.id === attempt.id,
        );
        if (!result) await new Promise((resolve) => setTimeout(resolve, 500));
      } while (!result && Date.now() < timeout);
      assert.equal(result?.score, 3);
      await student("exams/" + id + "/start", {}, 409);
    },
  );
  await t.test(
    "Expired sessions can still sign out and clear the cookie",
    async () => {
      await db.query(
        "UPDATE sessions SET expires=UTC_TIMESTAMP() WHERE user_id=(SELECT id FROM users WHERE email=?)",
        [email],
      );
      await student("auth/me", undefined, 401);
      await student("auth/logout", {}, 204);
      await student("auth/logout", {}, 204);
      await student("auth/login", creds);
      assert.equal((await student("auth/me")).user.email, email);
    },
  );
  await t.test(
    "Draft editing, duplication, normalized keys and stable attempt order",
    async () => {
      const exam = {
        title: "Draft for revision",
        kind: "exam",
        subject: "Design",
        durationMinutes: 20,
        classId,
        startTime: null,
        publicationState: "draft",
        shuffleQuestions: true,
        passPercent: 75,
        questions: [
          {
            type: "mcq",
            questionText: "Select one",
            points: 3,
            options: ["A", "B"],
            correctOptionIndex: 0,
          },
          {
            type: "exact",
            questionText: "Name a color",
            points: 2,
            exactAnswer: "amber",
            penalty: 1,
          },
          {
            type: "multiple",
            questionText: "Select formats",
            points: 6,
            options: ["PNG", "JPEG", "CSS"],
            correctOptionIndexes: [0, 1],
            scoring: "partial",
          },
        ],
      };
      const { id } = await staff("exams", exam, 201);
      assert.ok(
        (await staff("exams")).some(
          (x) => x.id === id && x.publicationState === "draft",
        ),
      );
      assert.ok(!(await student("exams")).some((x) => x.id === id));
      await student("exams/" + id + "/start", {}, 404);
      const copy = await staff("exams/" + id + "/duplicate", {}, 201);
      assert.equal((await staff("exams/" + copy.id)).publicationState, "draft");
      await staff(
        "exams/" + id,
        { ...exam, publicationState: "published" },
        200,
        "PUT",
      );
      const attempt = await student("exams/" + id + "/start", {});
      assert.ok(
        attempt.questions.every(
          (q) => !("correctOptionIndexes" in q) && !("exactAnswer" in q),
        ),
      );
      await staff("exams/" + id, exam, 409, "PUT");
      const choice = attempt.questions.find((q) => q.type === "mcq").id;
      const short = attempt.questions.find((q) => q.type === "exact").id;
      const multiple = attempt.questions.find((q) => q.type === "multiple").id;
      await student(
        "attempts/" + attempt.id + "/save",
        { answers: { [multiple]: [0, 0] } },
        400,
      );
      const answers = { [choice]: 0, [short]: "   ", [multiple]: [0] };
      const saved = await student("attempts/" + attempt.id + "/save", {
        answers,
        reviewFlags: [multiple],
        revision: attempt.revision,
      });
      assert.equal(saved.revision, attempt.revision + 1);
      for (const action of ["save", "submit"]) {
        await student(
          "attempts/" + attempt.id + "/" + action,
          {
            answers: { [choice]: 1 },
            revision: attempt.revision,
          },
          409,
        );
      }
      const resumed = await student("exams/" + id + "/start", {});
      assert.deepEqual(resumed.questions, attempt.questions);
      assert.deepEqual(resumed.answers, answers);
      assert.deepEqual(resumed.reviewFlags, [multiple]);
      assert.equal(resumed.revision, saved.revision);
      await student("attempts/" + attempt.id + "/submit", {
        answers,
        revision: resumed.revision,
      });
      const result = (await student("submissions")).find(
        (r) => r.id === attempt.id,
      );
      assert.equal(result.score, 6);
      assert.equal(result.maximum, 11);
      assert.equal(result.passPercent, 75);
      const [keyCount] = await db.query(
        "SELECT COUNT(*) AS total FROM assessment_answer_keys k JOIN assessment_questions q ON q.id=k.question_id WHERE q.exam_id=?",
        [id],
      );
      assert.equal(keyCount[0].total, 3);
    },
  );
  await t.test("IP registration and per-account login limits", async () => {
    await other("auth/register", {}, 400);
    await other("auth/register", {}, 429);
    for (let i = 0; i < 8; i++)
      await other("auth/login", { ...creds, password: "incorrect" }, 401);
    await other("auth/login", creds, 429);
  });
});
