import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { apiClient, startTestServer } from "./test-server.mjs";

const port = 3184;
const jpeg = "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]).toString("base64");
const soon = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

test("Practice, retakes, question bank, shared classes, leave, grades and reminders", async (t) => {
  const { db } = await startTestServer(t, port);
  const password = randomUUID();
  const [teacher, colleague, rival, ana, ben, cat, admin] = Array.from({ length: 7 }, () => apiClient(port));
  const mail = (name) => name + "@example.org";
  for (const [client, role, name] of [[teacher, "teacher", "teach"], [colleague, "teacher", "colleague"], [rival, "teacher", "rival"], [admin, "admin", "admin"], [ana, "student", "ana"], [ben, "student", "ben"], [cat, "student", "cat"]]) {
    // Five accounts an hour from one address is the limit for real visitors.
    await db.query("DELETE FROM auth_limits");
    await client("auth/register", { name, email: mail(name), password, role: "student" }, 201);
    if (role !== "student") {
      await db.execute("UPDATE users SET role=?,approved=1 WHERE email=?", [role, mail(name)]);
      await client("auth/login", { email: mail(name), password, role });
    }
  }
  const { id: classId } = await teacher("classes", { name: "Maths", students: [mail("ana"), mail("ben")], term: "Semester 1", room: "R1" }, 201);
  const mcq = { type: "mcq", questionText: "2+2", points: 4, options: ["3", "4"], correctOptionIndex: 1 };
  const written = { type: "written", questionText: "Why?", points: 5, guide: [{ name: "Method", points: 3 }, { name: "Answer", points: 2 }] };
  const paper = { title: "Paper", subject: "Maths", kind: "exam", durationMinutes: 10, startTime: null, classId, questions: [mcq] };

  await t.test("a practice test can be taken again and again, and is never an exam attempt", async () => {
    await teacher("exams", { ...paper, practice: true, holdResults: true }, 400);
    const secret = { type: "coding", questionText: "Add", points: 2, language: "python", tests: [{ input: "1", output: "1", hidden: false }, { input: "2", output: "hidden-42", hidden: true }] };
    const { id } = await teacher("exams", { ...paper, title: "Drill", practice: true, questions: [mcq, written, secret] }, 201);
    assert.equal((await teacher("exams/" + id)).practice, true);
    await ana(`exams/${id}/start`, {}, 409);
    const copy = await ana(`exams/${id}/practice`);
    assert.ok(!JSON.stringify(copy).match(/hidden-42|correctOption/), "the answers are not in the questions");
    await cat(`exams/${id}/practice`, undefined, 403);
    const q = copy.questions[0].id;
    const first = await ana(`exams/${id}/practice`, { answers: { [q]: 0 } });
    assert.deepEqual([first.score, first.maximum, first.answers[0].expected, first.answers[1].earned], [0, 4, "4", null]);
    assert.ok(!JSON.stringify(first).includes("hidden-42"));
    assert.equal((await ana(`exams/${id}/practice`, { answers: { [q]: 1 } })).score, 4);
    await ana(`exams/${id}/practice`, { answers: { [q]: 9 } }, 400);
    const listed = (await ana("exams")).find((e) => e.id === id);
    assert.deepEqual([listed.practice, listed.tries, listed.best, listed.deadline], [1, 2, 100, null]);
    assert.deepEqual((await teacher(`exams/${id}/practised`)).map((r) => [r.name, r.tries, r.best]), [["ana", 2, 100]]);
    await rival(`exams/${id}/practised`, undefined, 404);
    assert.equal((await ana("submissions")).length, 0);
    const twin = await teacher(`exams/${id}/duplicate`, {}, 201);
    assert.deepEqual((await teacher("exams/" + twin.id)).questions[1].guide, written.guide);
  });

  await t.test("extra time reaches a running attempt and counts past the closing time", async () => {
    const { id } = await teacher("exams", { ...paper, title: "Timed", closesAt: soon(4) }, 201);
    const attempt = await ana(`exams/${id}/start`, {});
    assert.ok(attempt.remaining <= 4 * 60000, "the closing time cuts the attempt short");
    await rival(`exams/${id}/allowances`, { email: mail("ana"), extraMinutes: 5 }, 404);
    await ana(`exams/${id}/allowances`, { email: mail("ana"), extraMinutes: 5 }, 403);
    await teacher(`exams/${id}/allowances`, { email: "nobody@example.org", extraMinutes: 5 }, 400);
    await teacher(`exams/${id}/allowances`, { email: mail("ana"), extraMinutes: 5 }, 204);
    const { remaining } = await ana(`attempts/${attempt.id}/time`);
    assert.ok(remaining > 8 * 60000 && remaining <= 9 * 60000, String(remaining));
    assert.equal((await ben(`attempts/${attempt.id}/time`)).remaining, 0);
    const saved = await ana(`attempts/${attempt.id}/save`, { answers: {} });
    assert.ok(saved.remaining > 8 * 60000);
    // Lowering it later never shortens an attempt that is running.
    await teacher(`exams/${id}/allowances`, { email: mail("ana"), extraMinutes: 0 }, 204);
    assert.ok((await ana(`attempts/${attempt.id}/time`)).remaining > 8 * 60000);
    // Someone who was ill can start after everyone else has finished.
    await db.execute("UPDATE exam_policies SET closes_at=? WHERE exam_id=?", [Date.now() - 1000, id]);
    await ben(`exams/${id}/start`, {}, 403);
    await teacher(`exams/${id}/allowances`, { email: mail("ben") }, 400);
    await teacher(`exams/${id}/allowances`, { email: mail("ben"), extraMinutes: 2, openUntil: soon(60) }, 204);
    assert.equal((await teacher(`exams/${id}/allowances`)).length, 2);
    assert.ok((await ben("exams")).find((e) => e.id === id).closesAt > Date.now());
    assert.ok((await ben(`exams/${id}/start`, {})).remaining > 11 * 60000);
  });

  let retaken;
  await t.test("a retake replaces the first result and keeps it readable", async () => {
    ({ id: retaken } = await teacher("exams", { ...paper, title: "Retaken" }, 201));
    const sit = async (choice) => {
      const attempt = await ana(`exams/${retaken}/start`, {});
      await ana(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: choice } });
      return attempt.id;
    };
    const first = await sit(0);
    await ana(`exams/${retaken}/start`, {}, 409);
    await teacher(`exams/${retaken}/allowances`, { email: mail("ana"), extraMinutes: 5 }, 409);
    await teacher(`exams/${retaken}/allowances`, { email: mail("ben"), retake: true }, 409);
    await teacher(`exams/${retaken}/allowances`, { email: mail("ana"), retake: true }, 204);
    const second = await sit(1);
    const mine = (await ana("submissions")).filter((r) => r.examId === retaken);
    assert.deepEqual(mine.map((r) => [r.id, r.replaced, r.score]).sort(), [[first, true, 0], [second, false, 4]].sort());
    const report = await teacher(`exams/${retaken}/analytics`);
    assert.deepEqual([report.submitted, report.started, report.average], [1, 1, 100]);
    await teacher(`submissions/${first}/review`, { points: [0], feedback: "Old attempt" }, 204);
  });

  await t.test("a marking guide must add up, and shows the student where the marks went", async () => {
    await teacher("exams", { ...paper, questions: [{ ...written, points: 6 }] }, 400);
    await teacher("exams", { ...paper, questions: [{ ...mcq, guide: [{ name: "x", points: 4 }] }] }, 400);
    const { id } = await teacher("exams", { ...paper, title: "Essay", questions: [written] }, 201);
    const attempt = await ben(`exams/${id}/start`, {});
    assert.equal(attempt.questions[0].guide, undefined, "the guide stays with the teacher during the exam");
    await ben(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: "Because" } });
    const review = (guides, points = [4]) => ({ points, feedback: "Good", guides });
    await teacher(`submissions/${attempt.id}/review`, review([[3, 3]]), 400);
    await teacher(`submissions/${attempt.id}/review`, review([[4, 0]]), 400);
    await teacher(`submissions/${attempt.id}/review`, review([[3, 1]]), 204);
    assert.deepEqual((await ben("submissions/" + attempt.id))[0].guide, [{ name: "Method", points: 3, earned: 3 }, { name: "Answer", points: 2, earned: 1 }]);
  });

  await t.test("the question bank is private and keeps whole questions", async () => {
    assert.deepEqual(await teacher("question-bank", { subject: "Algebra", questions: [{ ...mcq, category: "Sums", difficulty: "advanced" }, written] }, 201), { saved: 2 });
    const saved = await teacher("question-bank");
    const kept = saved.find((q) => q.type === "mcq");
    assert.deepEqual([kept.subject, kept.category, kept.difficulty, kept.correctOptionIndex], ["Algebra", "Sums", "advanced", 1]);
    await teacher("question-bank", { subject: "Bad", questions: [{ ...mcq, correctOptionIndex: 7 }] }, 400);
    assert.deepEqual(await rival("question-bank"), []);
    await rival("question-bank/" + kept.id, {}, 404, "DELETE");
    await ana("question-bank", undefined, 403);
    await teacher("question-bank/" + kept.id, {}, 204, "DELETE");
    assert.equal((await teacher("question-bank")).length, 1);
  });

  await t.test("programs that share their structure are pointed out, renamed variables or not", async () => {
    const code = (total, item) => `# mine\n${total} = 0\nfor ${item} in range(10):\n    if ${item} % 2 == 0:\n        ${total} = ${total} + ${item} * 3\n    else:\n        ${total} -= 1\nwhile ${total} > 5:\n    ${total} = ${total} // 2\nprint(${total})`;
    const other = "import sys\nlines = sys.stdin.read().split()\nnumbers = [int(x) for x in lines if x.isdigit()]\nnumbers.sort(key=lambda n: -n)\nbest = max(numbers, default=None)\nprint('none' if best is None else best, len(numbers))";
    const { id } = await teacher("exams", { ...paper, title: "Code", classId: null, questions: [{ type: "coding", questionText: "Loop", points: 5, language: "python" }] }, 201);
    for (const [client, answer] of [[ana, code("total", "i")], [ben, code("s", "number")], [cat, other]]) {
      const attempt = await client(`exams/${id}/start`, {});
      await client(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: answer } });
    }
    const [{ pairs }] = await teacher(`exams/${id}/similar`);
    assert.deepEqual(pairs.map((p) => [p.likeness, p.people.map((x) => x.name).sort()]), [[100, ["ana", "ben"]]]);
    await rival(`exams/${id}/similar`, undefined, 404);
    await ana(`exams/${id}/similar`, undefined, 403);
  });

  await t.test("a join code lets a student in until it is replaced or removed", async () => {
    await rival(`classes/${classId}/code`, {}, 403);
    const { code } = await teacher(`classes/${classId}/code`, {});
    assert.match(code, /^[A-HJKMNP-Z2-9]{8}$/);
    assert.equal((await rival("classes")).find((c) => c.id === classId).code, null);
    const { code: fresh } = await teacher(`classes/${classId}/code`, {});
    await cat("classes/join", { code }, 404);
    assert.deepEqual(await cat("classes/join", { code: ` ${fresh.slice(0, 4).toLowerCase()}-${fresh.slice(4)} ` }), { name: "Maths" });
    await cat("classes/join", { code: fresh }, 409);
    await teacher("classes/join", { code: fresh }, 403);
    assert.equal((await teacher("notifications")).items[0].title, "1 student joined Maths");
    await teacher(`classes/${classId}/code`, {}, 204, "DELETE");
    await db.execute("DELETE FROM class_members WHERE email=?", [mail("cat")]);
    await cat("classes/join", { code: fresh }, 404);
  });

  await t.test("a shared class gives a colleague its work and its papers, and only those", async () => {
    await teacher("tasks", { title: "Sheet", description: "Do it", classId, deadline: soon(600), file: null, maximum: 20 }, 201);
    const { id: whole } = await teacher("exams", { ...paper, title: "Whole school", classId: null }, 201);
    const sheet = (await teacher("tasks")).find((r) => r.title === "Sheet");
    assert.equal((await colleague("tasks")).find((r) => r.id === sheet.id).locked, true);
    await colleague("exams/" + retaken, undefined, 404);
    await colleague(`classes/${classId}/teachers`, { emails: [] }, 403, "PUT");
    await teacher(`classes/${classId}/teachers`, { emails: [mail("ana")] }, 400, "PUT");
    await teacher(`classes/${classId}/teachers`, { emails: [mail("colleague")] }, 204, "PUT");
    assert.deepEqual((await teacher("classes"))[0].teachers, [{ name: "colleague", email: mail("colleague") }]);
    assert.equal((await colleague("tasks")).find((r) => r.id === sheet.id).locked, false);
    assert.equal((await colleague("exams/" + retaken)).title, "Retaken");
    const seen = await colleague("exams");
    assert.ok(seen.every((e) => !e.mine) && !seen.some((e) => e.id === whole));
    assert.ok((await colleague("submissions")).some((r) => r.examId === retaken));
    await rival("notices", { title: "From outside", description: "x", classId, priority: "normal" }, 201);
    assert.equal((await colleague("notices")).find((r) => r.title === "From outside").locked, true, "work by a teacher outside the team stays theirs");
    await colleague("exams/" + retaken, {}, 404, "DELETE");
    await colleague(`classes/${classId}/teachers`, { emails: [] }, 403, "PUT");
    const { id: theirs } = await colleague("exams", { ...paper, title: "By colleague" }, 201);
    assert.equal((await teacher("exams/" + theirs)).title, "By colleague");
    await rival("exams/" + theirs, undefined, 404);
    await teacher(`classes/${classId}/teachers`, { emails: [] }, 204, "PUT");
    await colleague("exams/" + retaken, undefined, 404);
  });

  await t.test("the timetable is checked, and students see only their own classes", async () => {
    const slot = { weekday: 0, period: 1, starts: "09:00", ends: "09:45" };
    const set = (slots, status, client = teacher) => client(`classes/${classId}/timetable`, { slots }, status, "PUT");
    await set([{ ...slot, ends: "08:00" }], 400);
    await set([slot, slot], 400);
    await set([{ ...slot, starts: "9am" }], 400);
    await set([slot], 403, rival);
    await set([slot, { ...slot, weekday: 2, room: "Lab" }], 204);
    assert.deepEqual((await ana("timetable")).map((r) => [r.weekday, r.name, r.room]), [[0, "Maths", "R1"], [2, "Maths", "Lab"]]);
    assert.deepEqual(await cat("timetable"), []);
    assert.equal((await rival("timetable"))[0].mine, false);
  });

  await t.test("approved leave turns absences into excused sessions, before and after", async () => {
    const roll = (date, present = []) => teacher("attendance", { classId, date, period: 1, present }, 201);
    await roll(day(-1), [mail("ben")]);
    const ask = { startsOn: day(-1), endsOn: day(1), reason: "Fever", image: jpeg };
    await cat("leave", ask, 409);
    await ana("leave", { ...ask, endsOn: day(-3) }, 400);
    await ana("leave", ask, 201);
    const [request] = await teacher("leave");
    assert.deepEqual([request.name, request.state, request.hasImage], ["ana", "pending", true]);
    assert.deepEqual(await rival("leave"), []);
    assert.deepEqual(await ben("leave"), []);
    await rival(`leave/${request.id}/image`, undefined, 404);
    await ben(`leave/${request.id}/image`, undefined, 404);
    await teacher(`leave/${request.id}/image`);
    await rival(`leave/${request.id}/decision`, { approve: true }, 404);
    await ana(`leave/${request.id}/decision`, { approve: true }, 403);
    await teacher(`leave/${request.id}/decision`, { approve: true, note: "Get well" }, 204);
    await teacher(`leave/${request.id}/decision`, { approve: false }, 409);
    await ana("leave/" + request.id, {}, 409, "DELETE");
    assert.deepEqual((await teacher(`attendance/roll?classId=${classId}&date=${day(0)}&period=1`)).leave, [mail("ana")]);
    await roll(day(0));
    const marks = (await ana("attendance")).map((r) => [r.date, r.status]);
    assert.deepEqual(marks, [[day(0), "Excused"], [day(-1), "Excused"]]);
    assert.equal((await ben("attendance"))[0].status, "Absent");
    assert.match((await ana("notifications")).items[0].title, /^Leave approved/);
    await ben("leave", { startsOn: day(2), endsOn: day(2), reason: "Trip" }, 201);
    await ben("leave/" + (await ben("leave"))[0].id, {}, 204, "DELETE");
  });

  await t.test("questions about classwork reach the right people", async () => {
    const task = (await teacher("tasks")).find((r) => r.title === "Sheet");
    const path = "discussion/task/" + task.id;
    await cat(path, { body: "Hello?" }, 404);
    await ana(path, { body: "  " }, 400);
    await ana(path, { body: "Is question 3 right?" }, 201);
    assert.equal((await teacher("notifications")).items[0].title, "1 new message: Sheet");
    await teacher(path, { body: "Yes" }, 201);
    await ben(path, { body: "Thanks" }, 201);
    assert.equal((await ana("notifications")).items[0].title, "2 new messages: Sheet");
    const posts = await ben(path);
    assert.deepEqual(posts.map((p) => [p.name, p.teacher, p.mine, p.removable, p.email]), [["ana", false, false, false, null], ["teach", true, false, false, null], ["ben", false, true, true, null]]);
    assert.equal((await ana("tasks")).find((r) => r.id === task.id).messages, 3);
    await ben("discussion/" + posts[0].id, {}, 403, "DELETE");
    await rival("discussion/" + posts[0].id, {}, 403, "DELETE");
    await teacher("discussion/" + posts[0].id, {}, 204, "DELETE");
    await ana("discussion/class/" + classId, { body: "Hi class" }, 201);
    await cat("discussion/class/" + classId, undefined, 404);
  });

  await t.test("the gradebook and the report card agree, and held results stay hidden", async () => {
    const task = (await teacher("tasks")).find((r) => r.title === "Sheet");
    await ana("task-submissions", { taskId: task.id, file: { filename: "a.txt", data: "data:text/plain;base64,YQ==" } }, 201);
    const work = (await teacher("task-submissions")).find((r) => r.taskId === task.id);
    await teacher(`task-submissions/${work.id}/review`, { score: 10, maximum: 20 }, 204);
    await rival(`classes/${classId}/gradebook`, undefined, 403);
    await ana(`classes/${classId}/gradebook`, undefined, 403);
    const row = async (name) => (await teacher(`classes/${classId}/gradebook`)).rows.find((r) => r.email === mail(name));
    // Retake 4 of 4 and "Timed" unanswered 0 of 4 for ana, assignment 10 of 20.
    await db.execute("UPDATE attempts SET deadline=1 WHERE finished=0");
    await teacher("submissions");
    let mine = await row("ana");
    assert.deepEqual([mine.cells[retaken].score, mine.averages.exams, mine.averages.assignments, mine.final], [4, 50, 50, 50]);
    await teacher(`classes/${classId}/weights`, { exams: 50, assignments: 30, attendance: 10 }, 400, "PUT");
    await rival(`classes/${classId}/weights`, { exams: 50, assignments: 30, attendance: 20 }, 403, "PUT");
    // Ben: Timed 0 of 4 and Essay 4 of 5, nothing handed in, half the sessions attended.
    await teacher(`classes/${classId}/weights`, { exams: 50, assignments: 0, attendance: 50 }, 204, "PUT");
    assert.deepEqual((await row("ben")).averages, { attendance: 50, exams: 44.4, assignments: null });
    assert.equal((await row("ben")).final, 47.2);
    // Work that is overdue counts as nothing only when the teacher says so.
    await teacher("tasks/" + task.id, { title: "Sheet", description: "Do it", classId, deadline: soon(-1), file: null, maximum: 20 }, 204, "PUT");
    assert.equal((await row("ben")).cells[task.id].state, "missing");
    await teacher(`classes/${classId}/weights`, { exams: 50, assignments: 50, attendance: 0, missingZero: true }, 204, "PUT");
    assert.equal((await row("ben")).averages.assignments, 0);
    const { id: held } = await teacher("exams", { ...paper, title: "Held", holdResults: true }, 201);
    const attempt = await ana(`exams/${held}/start`, {});
    await ana(`attempts/${attempt.id}/submit`, { answers: {} });
    const report = await ana("report?email=" + mail("ben"));
    assert.equal(report.email, mail("ana"), "a student only ever gets their own report");
    const [subject] = report.classes;
    assert.deepEqual([subject.term, subject.sessions.excused], ["Semester 1", 2]);
    const shown = subject.items.find((i) => i.id === held);
    assert.deepEqual([shown.state, shown.score], ["held", undefined]);
    await teacher(`exams/${held}/release`, {}, 204);
    mine = await row("ana");
    const after = (await ana("report")).classes[0];
    assert.deepEqual([after.final, after.averages], [mine.final, mine.averages]);
    assert.equal((await teacher("report?email=" + mail("ana"))).classes[0].final, mine.final);
    await rival("report?email=" + mail("ana"), undefined, 404);
    assert.match(await teacher(`classes/${classId}/gradebook/export`), /Retaken \(4\)/);
  });

  await t.test("each deadline is announced once, to the students who still need it", async () => {
    await teacher("tasks", { title: "Tomorrow", description: "x", classId, deadline: soon(20 * 60), file: null }, 201);
    await teacher("tasks", { title: "Next week", description: "x", classId, deadline: soon(7 * 24 * 60), file: null }, 201);
    await teacher("exams", { ...paper, title: "Opening", startTime: soon(300) }, 201);
    const task = (await teacher("tasks")).find((r) => r.title === "Tomorrow");
    await ben("task-submissions", { taskId: task.id, file: { filename: "a.txt", data: "data:text/plain;base64,YQ==" } }, 201);
    const reminded = async (client) => (await client("notifications")).items.filter((i) => i.kind === "reminder").map((i) => i.title).sort();
    const nextHour = () => db.query("DELETE FROM auth_limits");
    await nextHour();
    assert.deepEqual(await reminded(ana), ["Due tomorrow: Tomorrow", "Opens soon: Opening"]);
    assert.deepEqual(await reminded(ben), ["Opens soon: Opening"], "no reminder for work already handed in");
    assert.deepEqual(await reminded(cat), []);
    await nextHour();
    assert.equal((await reminded(ana)).length, 2, "never twice");
  });

  await t.test("each person keeps their own overview, and a bad layout is refused", async () => {
    assert.equal((await ana("dashboard")).cells, null);
    const cells = [{ id: "now", x: 0, y: 0, w: 8, h: 3 }, { id: "agenda", x: 8, y: 0, w: 4, h: 3 }];
    for (const wrong of [[{ ...cells[0], x: 6 }], [cells[0], cells[0]], [{ ...cells[0], id: "<b>" }], [{ ...cells[0], h: 9 }]]) await ana("dashboard", { cells: wrong }, 400, "PUT");
    await ana("dashboard", { cells }, 204, "PUT");
    await ana("dashboard", { cells: cells.slice(1) }, 204, "PUT");
    assert.deepEqual((await ana("dashboard")).cells, cells.slice(1));
    assert.equal((await ben("dashboard")).cells, null);
    await admin("dashboard", undefined, 403);
  });

  await t.test("a teacher can read a test in any state, archived ones included", async () => {
    const { id } = await teacher("exams", { ...paper, title: "Old paper" }, 201);
    const attempt = await ana(`exams/${id}/start`, {});
    assert.deepEqual((({ writing, handedIn }) => [writing, handedIn])((await teacher("exams")).find((e) => e.id === id)), [1, 0]);
    assert.equal((await ana("exams")).find((e) => e.id === id).writing, undefined, "students are not told");
    await ana(`attempts/${attempt.id}/submit`, { answers: {} });
    assert.deepEqual((({ writing, handedIn }) => [writing, handedIn])((await teacher("exams")).find((e) => e.id === id)), [0, 1]);
    await teacher("exams/" + id, {}, 204, "DELETE");
    assert.equal((await teacher("exams/" + id)).questions.length, 1);
    await teacher("exams/" + id, paper, 404, "PUT");
    await rival("exams/" + id, undefined, 404);
    await ana("exams/" + id, undefined, 403);
  });

  await t.test("phone alerts only ever go to a browser's own service", async () => {
    assert.equal(Buffer.from((await ana("push")).key, "base64url").length, 65);
    for (const endpoint of ["http://fcm.googleapis.com/send/abc", "https://169.254.169.254/latest/meta", "https://evil.example/fcm.googleapis.com", "https://fcm.googleapis.com:8080/send/x", "https://a@fcm.googleapis.com/send/x"])
      await ana("push", { endpoint }, 400);
    const endpoint = "https://fcm.googleapis.com/fcm/send/not-a-real-device";
    await ana("push", { endpoint }, 204);
    await ben("push/remove", { endpoint }, 204);
    assert.equal((await db.query("SELECT COUNT(*) n FROM push_devices"))[0][0].n, 1, "nobody can remove another person's device");
    await ana("push/remove", { endpoint }, 204);
    assert.equal((await db.query("SELECT COUNT(*) n FROM push_devices"))[0][0].n, 0);
  });

  await t.test("an administrator hands a leaving teacher's work to a colleague", async () => {
    const [[{ id }]] = await db.query("SELECT id FROM users WHERE email='teach@example.org'");
    await teacher(`admin/accounts/${id}/handover`, { email: mail("rival") }, 403);
    await admin(`admin/accounts/${id}/handover`, { email: mail("ana") }, 400);
    await admin(`admin/accounts/${id}`, { action: "suspend" }, 204);
    assert.ok((await admin(`admin/accounts/${id}/handover`, { email: mail("rival") }, 201)).papers > 5);
    assert.equal((await rival("exams/" + retaken)).title, "Retaken");
    assert.equal((await rival("classes")).find((c) => c.id === classId).locked, false);
    await admin(`admin/accounts/${id}/handover`, { email: mail("rival") }, 409);
  });
});
