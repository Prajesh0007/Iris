import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { apiClient, startTestServer } from "./test-server.mjs";

const port = 3183;
const jpeg = (size = 40) => "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size)]).toString("base64");
const text = (value) => "data:text/plain;base64," + Buffer.from(value).toString("base64");

test("Code questions, live interviews, photos and classroom details", async (t) => {
  // A stand-in for the compiler service. It answers "still running" once, then upper-cases the input.
  const jobs = new Map();
  const judge = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const reply = (value) => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value)); };
    if (request.headers["x-auth-token"] !== "judge-key") { response.statusCode = 401; return response.end(); }
    if (request.method === "POST") {
      const id = randomUUID();
      jobs.set(id, { ...JSON.parse(body), polls: 0 });
      return reply({ token: id });
    }
    const job = jobs.get(request.url.split("/")[2].split("?")[0]);
    if (!job.polls++) return reply({ status: { id: 2, description: "Processing" } });
    const code = Buffer.from(job.source_code, "base64").toString();
    if (code.includes("broken")) return reply({ status: { id: 6, description: "Compilation Error" }, compile_output: Buffer.from("line 1: error").toString("base64") });
    reply({ status: { id: 3 }, stdout: Buffer.from(Buffer.from(job.stdin, "base64").toString().toUpperCase()).toString("base64"), time: "0.02" });
  }).listen(0, "127.0.0.1");
  await once(judge, "listening");
  t.after(() => judge.close());
  const { db } = await startTestServer(t, port, "test", {
    prepare: (_, env) => Object.assign(env, { JUDGE0_URL: `http://127.0.0.1:${judge.address().port}`, JUDGE0_KEY: "judge-key" }),
  });
  const password = randomUUID();
  const teacher = apiClient(port), rival = apiClient(port), ana = apiClient(port), ben = apiClient(port);
  for (const [client, role, name] of [[teacher, "teacher", "teach"], [rival, "teacher", "rival"], [ana, "student", "ana"], [ben, "student", "ben"]]) {
    const email = name + "@example.org";
    await client("auth/register", { name, email, password, role: "student" }, 201);
    if (role === "teacher") {
      await db.execute("UPDATE users SET role='teacher',approved=1 WHERE email=?", [email]);
      await client("auth/login", { email, password, role });
    }
  }
  const details = { subject: "Computing", section: "B", room: "Lab 2", term: "Semester 3", startsOn: "2026-07-01", endsOn: "2026-12-31", description: "Bring a laptop", minimum: 80 };
  const { id: classId } = await teacher("classes", { name: "Programming", students: ["ana@example.org"], ...details }, 201);

  await t.test("class details reach students without classmates' addresses", async () => {
    const [mine] = await ana("classes");
    assert.deepEqual({ term: mine.term, room: mine.room, endsOn: mine.endsOn, minimum: mine.minimum, size: mine.size }, { term: "Semester 3", room: "Lab 2", endsOn: "2026-12-31", minimum: 80, size: 1 });
    assert.equal(mine.students, undefined);
    await teacher("classes", { name: "Bad", students: ["ana@example.org"], startsOn: "2026-02-01", endsOn: "2026-01-01" }, 400);
  });

  await t.test("students never receive hidden tests, and teachers mark with all of them", async () => {
    const tests = [{ input: "1 2", output: "3", hidden: false }, { input: "40 2", output: "42-secret", hidden: true }];
    const question = { type: "coding", questionText: "Add two numbers", points: 10, language: "python", starter: "a, b = 1, 2", tests };
    const paper = { title: "Coding", subject: "Python", kind: "exam", durationMinutes: 30, startTime: null, classId, questions: [question] };
    await teacher("exams", { ...paper, questions: [{ type: "written", questionText: "No", points: 1, language: "python" }] }, 400);
    const { id } = await teacher("exams", paper, 201);
    assert.deepEqual((await teacher("exams/" + id)).questions[0].tests, tests);
    const attempt = await ana(`exams/${id}/start`, {});
    const [shown] = attempt.questions;
    assert.equal(shown.language, "python");
    assert.equal(shown.starter, "a, b = 1, 2");
    assert.equal(shown.hiddenTests, 1);
    assert.equal(shown.tests.length, 1);
    assert.ok(!JSON.stringify(attempt).includes("42-secret"));
    await ana(`attempts/${attempt.id}/submit`, { answers: { [shown.id]: "print(3)" } });
    assert.deepEqual((await teacher("submissions/" + attempt.id))[0].tests, tests);
    await teacher(`submissions/${attempt.id}/review`, { points: [5], feedback: "Half", checks: [{ passed: 3, total: 2 }] }, 400);
    await teacher(`submissions/${attempt.id}/review`, { points: [5], feedback: "Half", checks: [{ passed: 1, total: 2 }] }, 204);
    const [result] = await ana("submissions/" + attempt.id);
    assert.deepEqual([result.passed, result.total, result.tests], [1, 2, undefined]);
    assert.equal((await ana("submissions"))[0].subject, "Python");
    const copy = await teacher(`exams/${id}/duplicate`, {}, 201);
    assert.deepEqual((await teacher("exams/" + copy.id)).questions[0].tests, tests);
  });

  await t.test("compiled languages run on the service and report errors", async () => {
    assert.deepEqual((await ana("compiler")).languages, ["python", "javascript", "c", "cpp", "java"]);
    const { id } = await ana("compiler/run", { language: "java", code: "class Main {}", input: "hi" }, 201);
    assert.deepEqual(await ana("compiler/run/" + id), { done: false });
    assert.deepEqual(await ana("compiler/run/" + id), { done: true, output: "HI", error: "", seconds: 0.02 });
    const failed = await ana("compiler/run", { language: "java", code: "broken" }, 201);
    await ana("compiler/run/" + failed.id);
    assert.equal((await ana("compiler/run/" + failed.id)).error, "line 1: error");
    await ana("compiler/run", { language: "python", code: "1" }, 400);
    await ana("compiler/run/..%2Fabout", undefined, 404);
    await apiClient(port)("compiler/run", { language: "java", code: "x" }, 401);
  });

  await t.test("a live interview keeps private notes private and has one editor at a time", async () => {
    const plan = { title: "Backend round", role: "Engineer", candidate: "ana@example.org", startsAt: new Date(Date.now() + 3600000).toISOString(), minutes: 30, meetingUrl: "https://meet.google.com/abc", language: "python", prompts: ["Introduce yourself", "Reverse a list"] };
    await teacher("live", { ...plan, meetingUrl: "javascript:alert(1)" }, 400);
    await teacher("live", { ...plan, candidate: "nobody@example.org" }, 400);
    await ana("live", plan, 403);
    const { id } = await teacher("live", plan, 201);
    assert.equal((await ana("notifications")).items[0].title, "Live interview: Backend round");
    assert.equal((await ana("live"))[0].teacher, "teach");
    assert.deepEqual(await ben("live"), []);
    await ben("live/" + id, undefined, 404);
    await rival("live/" + id, undefined, 404);
    const early = await ana("live/" + id);
    assert.equal(early.prompt, null, "questions stay hidden until the interview starts");
    assert.ok(!JSON.stringify(early).includes("Reverse"));
    await ana(`live/${id}/change`, { code: "x" }, 409);
    await ana(`live/${id}/start`, {}, 403);
    await teacher(`live/${id}/start`, {}, 204);
    await teacher(`live/${id}/change`, { notes: "Strong start" });
    assert.deepEqual(await ana(`live/${id}/change`, { code: "print(1)" }), { revision: 1 });
    await ana(`live/${id}/change`, { editor: "student" }, 403);
    await teacher(`live/${id}/change`, { code: "mine" }, 409);
    await teacher(`live/${id}/change`, { editor: "teacher", current: 1 });
    await ana(`live/${id}/change`, { code: "late" }, 409);
    await teacher(`live/${id}/change`, { current: 2 }, 400);
    const seen = await ana("live/" + id);
    assert.deepEqual([seen.prompt, seen.code, seen.editor, seen.otherHere, seen.notes, seen.prompts], ["Reverse a list", "print(1)", "teacher", false, undefined, undefined]);
    assert.equal((await teacher("live/" + id)).otherHere, true);
    const outcome = { communication: 4, problemSolving: 5, technical: 3, feedback: "Clear thinking" };
    await teacher(`live/${id}/finish`, { ...outcome, technical: 6 }, 400);
    await teacher(`live/${id}/finish`, { ...outcome, share: false }, 204);
    assert.equal((await ana("live/" + id)).feedback, undefined, "feedback waits until it is shared");
    await teacher(`live/${id}/finish`, outcome, 204);
    const final = await ana("live/" + id);
    assert.deepEqual([final.state, final.feedback, final.scores.technical, final.notes], ["ended", "Clear thinking", 3, undefined]);
    await teacher("live/" + id, plan, 409, "PUT");
    await teacher("live/" + id, {}, 409, "DELETE");
    const other = await teacher("live", plan, 201);
    await rival("live/" + other.id, {}, 404, "DELETE");
    await teacher("live/" + other.id, {}, 204, "DELETE");
  });

  await t.test("photos are checked and seen only by the student, their teachers and administrators", async () => {
    await ana("photos/me", { data: text("not a photo") }, 400);
    await ana("photos/me", { data: jpeg(210000) }, 413);
    await ana("photos/me", { data: jpeg() }, 204);
    await ben("photos/me", { data: jpeg() }, 204);
    const mine = await ana("photos");
    assert.deepEqual(Object.keys(mine), ["ana@example.org"]);
    const path = mine["ana@example.org"].slice(5);
    await ana(path);
    await ben(path, undefined, 404);
    assert.deepEqual(Object.keys(await teacher("photos")), ["ana@example.org"], "ben is in no class yet");
    await teacher(path);
    await ana("photos/me", {}, 204, "DELETE");
    await ana(path, undefined, 404);
  });

  await t.test("attendance shows each day, its topics and only your own record", async () => {
    await teacher("classes/" + classId, { name: "Programming", students: ["ana@example.org", "ben@example.org"], ...details }, 200, "PUT");
    const roll = { classId, date: "2026-12-10", present: ["ana@example.org"], late: ["ben@example.org"] };
    await teacher("attendance", { ...roll, period: 1, topic: "Loops" }, 201);
    await teacher("attendance", { ...roll, period: 2, late: [] }, 201);
    const [day] = await teacher("attendance/days?classId=" + classId);
    assert.deepEqual(day, { date: "2026-12-10", present: 2, late: 1, absent: 1, excused: 0 });
    const sheet = await teacher(`attendance/day?classId=${classId}&date=2026-12-10`);
    assert.equal(sheet.marks.length, 4);
    assert.equal(sheet.topics[1], "Loops");
    const own = await ben("attendance");
    assert.deepEqual(own.map((r) => [r.period, r.status, r.topic, r.classId]), [[2, "Absent", "", classId], [1, "Late", "Loops", classId]]);
    await ben("attendance/days?classId=" + classId, undefined, 403);
    // A teacher can open one student in one class. A student asking for someone else still gets their own.
    assert.equal((await teacher(`attendance?classId=${classId}&email=ben@example.org`)).length, 2);
    assert.ok((await ben(`attendance?classId=${classId}&email=ana@example.org`)).every((r) => r.email === "ben@example.org"));
    await ben(`attendance/day?classId=${classId}&date=2026-12-10`, undefined, 403);
    assert.equal((await teacher(`attendance/roll?classId=${classId}&date=2026-12-10&period=1`)).topic, "Loops");
  });

  await t.test("notices can carry a picture, be pinned, expire and count readers", async () => {
    const notice = { title: "Trip", description: "Friday", classId, priority: "normal" };
    await teacher("notices", { ...notice, image: text("hello") }, 400);
    await teacher("notices", { ...notice, pinned: true, image: jpeg() }, 201);
    await teacher("notices", { ...notice, title: "Old", expiresOn: "2020-01-01" }, 201);
    const [seen, ...others] = await ana("notices");
    assert.equal(others.length, 0, "expired notices disappear for students");
    assert.deepEqual([seen.title, seen.pinned, seen.hasImage, seen.read, seen.readers], ["Trip", true, true, false, undefined]);
    await ana(`notices/${seen.id}/image`);
    await ana("notices/read", { ids: [seen.id] }, 204);
    await ana("notices/read", { ids: [seen.id] }, 204);
    assert.equal((await ana("notices"))[0].read, true);
    assert.equal((await teacher("notices")).find((n) => n.title === "Trip").readers, 1);
    await teacher("notices/" + seen.id, { ...notice, title: "Trip moved" }, 204, "PUT");
    const edited = (await ana("notices"))[0];
    assert.deepEqual([edited.title, edited.hasImage], ["Trip moved", true], "editing keeps the picture");
    const outsider = await teacher("classes", { name: "Other", students: ["ben@example.org"] }, 201);
    await teacher("notices", { ...notice, title: "Private", classId: outsider.id, image: jpeg() }, 201);
    const hidden = (await teacher("notices")).find((n) => n.title === "Private");
    await ana(`notices/${hidden.id}/image`, undefined, 404);
  });

  await t.test("the library takes links, pictures and personal bookmarks", async () => {
    await teacher("notes", { title: "Both", classId, file: { filename: "a.txt", data: text("a") }, url: "https://example.org" }, 400);
    await teacher("notes", { title: "Script", classId, url: "javascript:alert(1)" }, 400);
    await teacher("notes", { title: "Video", classId, url: "https://example.org/watch" }, 201);
    await teacher("notes", { title: "Diagram", classId, file: { filename: "d.jpg", data: jpeg() } }, 201);
    await teacher("notes", { title: "Page", classId, file: { filename: "p.jpg", data: text("<script>") } }, 201);
    const byTitle = async (client, title) => (await client("notes")).find((n) => n.title === title);
    const video = await byTitle(ana, "Video");
    assert.equal(video.url, "https://example.org/watch");
    await ana(`notes/${video.id}/saved`, { saved: true }, 204, "PUT");
    assert.equal((await byTitle(ana, "Video")).saved, true);
    assert.equal((await byTitle(ben, "Video")).saved, false);
    await ana(`notes/${(await byTitle(ana, "Diagram")).id}/picture`);
    await ana(`notes/${(await byTitle(ana, "Page")).id}/picture`, undefined, 404);
  });

  await t.test("assignments carry points, accept late work when allowed and can be edited", async () => {
    const task = { title: "Essay", description: "Write", classId, deadline: new Date(Date.now() + 600000).toISOString(), file: { filename: "brief.txt", data: text("brief") }, kind: "project", maximum: 25 };
    await teacher("tasks", task, 201);
    const [saved] = await teacher("tasks");
    assert.deepEqual([saved.kind, saved.maximum, saved.allowLate, saved.classIds], ["project", 25, false, [classId]]);
    const passed = new Date(Date.now() - 60000).toISOString();
    await teacher("tasks/" + saved.id, { ...task, deadline: passed, file: null }, 204, "PUT");
    assert.equal((await ana("tasks"))[0].filename, "brief.txt", "editing keeps the file");
    const work = { taskId: saved.id, file: { filename: "page.jpg", data: jpeg() } };
    await ana("task-submissions", work, 409);
    await teacher("tasks/" + saved.id, { ...task, deadline: passed, file: null, allowLate: true }, 204, "PUT");
    await ana("task-submissions", work, 201);
    const [mine] = await ana("task-submissions");
    await ana(`task-submissions/${mine.id}/picture`);
    await ben(`task-submissions/${mine.id}/picture`, undefined, 404);
    await ana("tasks/" + saved.id, task, 403, "PUT");
  });

  await t.test("only the teacher who made something can change, delete or grade it", async () => {
    const base = { classId, title: "Mine", description: "Text" };
    await teacher("notices", { ...base, priority: "normal" }, 201);
    await teacher("notes", { ...base, url: "https://example.org/mine" }, 201);
    const task = { ...base, deadline: new Date(Date.now() + 600000).toISOString(), file: null };
    await teacher("tasks", task, 201);
    await teacher("academic-events", { title: "Mine", description: "", date: new Date().toISOString() }, 201);
    const find = async (client, path) => (await client(path)).find((row) => (row.title ?? row.name) === (path === "classes" ? "Programming" : "Mine"));
    for (const path of ["notices", "notes", "tasks", "academic-events", "classes"]) {
      const row = await find(rival, path);
      assert.equal(row.locked, true, path);
      assert.equal((await find(teacher, path)).locked, false, path);
      await rival(`${path}/${row.id}`, {}, 403, "DELETE");
    }
    await rival("notices/" + (await find(rival, "notices")).id, { ...base, priority: "normal" }, 403, "PUT");
    const { id } = await find(teacher, "tasks");
    await rival("tasks/" + id, task, 403, "PUT");
    await rival("classes/" + classId, { name: "Taken", students: ["ben@example.org"] }, 403, "PUT");
    await ana("task-submissions", { taskId: id, file: { filename: "a.txt", data: text("a") } }, 201);
    const work = (await teacher("task-submissions")).find((row) => row.taskId === id);
    await rival(`task-submissions/${work.id}/review`, { score: 1, maximum: 10 }, 403);
    await teacher(`task-submissions/${work.id}/review`, { score: 9, maximum: 10 }, 204);
    await rival("attendance", { classId, date: "2026-12-11", period: 1, present: [] }, 201);
    // Suspending a teacher is how an administrator hands their items to the others.
    await db.query("UPDATE users SET suspended=1 WHERE email='teach@example.org'");
    assert.equal((await find(rival, "notices")).locked, false);
    await rival("notices/" + (await find(rival, "notices")).id, {}, 204, "DELETE");
    await db.query("UPDATE users SET suspended=0 WHERE email='teach@example.org'");
    await teacher("auth/login", { email: "teach@example.org", password, role: "teacher" });
  });

  await t.test("a class can be deleted only while nothing depends on it", async () => {
    const make = async () => (await teacher("classes", { name: "Mistake", students: ["ana@example.org"] }, 201)).id;
    const used = await make(), empty = await make();
    await teacher("notices", { title: "Uses it", description: "x", classId: used, priority: "normal" }, 201);
    await teacher("classes/" + used, {}, 409, "DELETE");
    await teacher("classes/" + classId, {}, 409, "DELETE");
    await ana("classes/" + empty, {}, 403, "DELETE");
    await teacher("classes/" + empty, {}, 204, "DELETE");
    await teacher("classes/" + empty, {}, 404, "DELETE");
  });

  await t.test("hand-ins are limited and attendance can't be taken for a future day", async () => {
    await teacher("tasks", { title: "Cap", description: "x", classId, deadline: new Date(Date.now() + 600000).toISOString(), file: null }, 201);
    const { id } = (await ben("tasks")).find((row) => row.title === "Cap");
    const work = { taskId: id, file: { filename: "a.txt", data: text("a") } };
    for (let n = 0; n < 9; n++) await ben("task-submissions", work, 201);
    const last = await Promise.allSettled([ben("task-submissions", work, 201), ben("task-submissions", work, 201)]);
    assert.deepEqual(last.map((r) => r.status).sort(), ["fulfilled", "rejected"], "two at once can't pass the limit");
    await teacher("attendance", { classId, date: "2099-01-01", period: 1, present: [] }, 400);
  });

  await t.test("correcting an old roll keeps the marks of students who have left the class", async () => {
    const { id } = await teacher("classes", { name: "Leavers", students: ["ana@example.org", "ben@example.org"] }, 201);
    const roll = { classId: id, date: "2026-12-09", period: 1, present: ["ana@example.org", "ben@example.org"] };
    await teacher("attendance", roll, 201);
    await teacher("classes/" + id, { name: "Leavers", students: ["ana@example.org"] }, 200, "PUT");
    await teacher("attendance", { ...roll, present: [], late: ["ana@example.org"] }, 201);
    const { statuses } = await teacher(`attendance/roll?classId=${id}&date=2026-12-09&period=1`);
    assert.deepEqual(statuses, { "ana@example.org": "Late", "ben@example.org": "Present" });
  });

  await t.test("a partly right answer never costs marks, a wrong one does", async () => {
    const question = { type: "multiple", questionText: "Pick three", points: 1, options: ["a", "b", "c", "d"], correctOptionIndexes: [0, 1, 2], scoring: "partial", penalty: 1 };
    const { id } = await teacher("exams", { title: "Partial", subject: "Marks", kind: "exam", durationMinutes: 10, startTime: null, classId: null, questions: [question] }, 201);
    for (const [client, picked, earned] of [[ana, [0], 0], [ben, [0, 3], -1]]) {
      const attempt = await client(`exams/${id}/start`, {});
      await client(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: picked } });
      assert.equal((await client("submissions/" + attempt.id))[0].earned, earned);
    }
  });

  await t.test("a student who leaves an exam is recorded even if they never come back", async () => {
    const { id } = await teacher("exams", { title: "Watched", subject: "Focus", kind: "exam", durationMinutes: 10, startTime: null, classId: null, trackFocus: true, questions: [{ type: "written", questionText: "Why", points: 1 }] }, 201);
    const attempt = await ana(`exams/${id}/start`, {});
    await ana(`attempts/${attempt.id}/departure`, { seconds: 0 }, 204);
    const seen = async () => { const [row] = await teacher(`exams/${id}/progress`); return [row.departures, row.awaySeconds]; };
    assert.deepEqual(await seen(), [1, 0]);
    await ana(`attempts/${attempt.id}/departure`, { seconds: 30, returned: true }, 204);
    assert.deepEqual(await seen(), [1, 30], "coming back adds the time, not another departure");
  });

  await t.test("moving a live interview to another student tells the first one", async () => {
    const plan = { title: "Moved round", role: "Engineer", candidate: "ana@example.org", startsAt: new Date(Date.now() + 3600000).toISOString(), minutes: 30, prompts: ["Hello"] };
    const { id } = await teacher("live", plan, 201);
    await teacher("live/" + id, { ...plan, candidate: "ben@example.org" }, 204, "PUT");
    assert.equal((await ana("notifications")).items[0].title, "Interview cancelled: Moved round");
    assert.equal((await ben("notifications")).items[0].title, "Live interview: Moved round");
  });

  await t.test("notebook cards remember their subject and how practice went", async () => {
    const { id } = await ana("notebook", { title: "Stack?", body: "Last in, first out", subject: "Data structures" }, 201);
    await ana(`notebook/${id}/recall`, { known: false }, 204);
    await ana(`notebook/${id}/recall`, { known: true }, 204);
    await ben(`notebook/${id}/recall`, { known: true }, 404);
    const [card] = await ana("notebook");
    assert.deepEqual([card.subject, card.known, card.missed, card.lastKnown], ["Data structures", 1, 1, true]);
  });
});
