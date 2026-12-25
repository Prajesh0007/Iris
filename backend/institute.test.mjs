import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { apiClient, startTestServer } from "./test-server.mjs";

const port = 3179;
const DOT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** What an authenticator app shows (RFC 6238). */
function totp(secret, step = Math.floor(Date.now() / 30000)) {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret].map((c) => letters.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", key).update(time).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
}

test("Exam corrections, privacy, families and classroom activities", async (t) => {
  const { db } = await startTestServer(t, port);
  const password = randomUUID();
  const people = {};
  async function person(name, role) {
    const client = apiClient(port), email = name + "@example.org";
    // Straight into the database, because registration allows five accounts from one address.
    await db.execute("INSERT INTO users(id,name,email,password_hash,role,approved) SELECT ?,?,?,COALESCE((SELECT h.password_hash FROM (SELECT password_hash FROM users WHERE email='admin@example.org') h),''),?,1", [randomUUID(), name + " person", email, role]);
    if (!(await db.execute("SELECT password_hash h FROM users WHERE email=?", [email]))[0][0].h) {
      await db.execute("DELETE FROM users WHERE email=?", [email]);
      await client("auth/register", { name: name + " person", email, password, role: "student" }, 201);
      await db.execute("UPDATE users SET role=?,approved=1 WHERE email=?", [role, email]);
    }
    await client("auth/login", { email, password, role: role === "admin" ? "admin" : "student" });
    const [[{ id }]] = await db.execute("SELECT id FROM users WHERE email=?", [email]);
    return people[name] = Object.assign(client, { id, email });
  }
  const admin = await person("admin", "admin"), teacher = await person("teacher", "teacher"), rival = await person("rival", "teacher");
  const ann = await person("ann", "student"), ben = await person("ben", "student"), cat = await person("cat", "student");
  const { id: classId } = await teacher("classes", { name: "Physics", students: [ann.email, ben.email, cat.email], term: "Autumn", room: "4", subject: "Physics" }, 201);
  const paper = (extra) => ({ title: "Forces", subject: "Physics", kind: "exam", durationMinutes: 30, startTime: null, classId, ...extra });

  await t.test("number, matching and ordering questions are marked, with pictures", async () => {
    const questions = [
      { type: "number", questionText: "g?", points: 2, numberAnswer: 9.81, tolerance: 0.05, image: DOT },
      { type: "matching", questionText: "Units", points: 3, scoring: "partial", pairs: [{ left: "Force", right: "newton" }, { left: "Energy", right: "joule" }, { left: "Power", right: "watt" }] },
      { type: "ordering", questionText: "Small to large", points: 4, items: ["mm", "cm", "m", "km"] },
    ];
    await teacher("exams", paper({ questions: [{ ...questions[0], numberAnswer: undefined }] }), 400);
    await teacher("exams", paper({ questions: [{ ...questions[1], pairs: [{ left: "A", right: "x" }, { left: "A", right: "y" }] }] }), 400);
    await teacher("exams", paper({ questions: [{ ...questions[0], image: "data:text/html;base64,PGI+" }] }), 400);
    const { id } = await teacher("exams", paper({ questions }), 201);
    const detail = await teacher("exams/" + id);
    assert.equal(detail.questions[0].image, DOT);
    assert.deepEqual(detail.questions[2].items, questions[2].items);
    const attempt = await ann(`exams/${id}/start`, {});
    const [number, matching, ordering] = attempt.questions;
    assert.equal(number.image, DOT);
    const sent = JSON.stringify(attempt.questions);
    for (const secret of ["numberAnswer", "tolerance", "pairs", "items", "9.81"]) assert.ok(!sent.includes(secret), secret + " stays on the server");
    const pick = (q, texts) => texts.map((text) => q.choices.indexOf(text));
    await ann(`attempts/${attempt.id}/save`, { answers: { [ordering.id]: [0, 0, 1, 2] } }, 400);
    await ann(`attempts/${attempt.id}/save`, { answers: { [matching.id]: [-1, 0, 0] } });
    await ann(`attempts/${attempt.id}/submit`, { answers: {
      [number.id]: "9.8", [matching.id]: pick(matching, ["newton", "watt", "joule"]), [ordering.id]: pick(ordering, ["mm", "cm", "m", "km"]),
    } });
    const [mark] = await ann("submissions");
    assert.deepEqual([mark.status, mark.score, mark.maximum], ["Graded", 2 + 1 + 4, 9]);
    const second = await ben(`exams/${id}/start`, {});
    await ben(`attempts/${second.id}/submit`, { answers: { [number.id]: "not a number" } });
    assert.equal((await ben("submissions"))[0].score, 0);
    const copy = await teacher(`exams/${id}/duplicate`, {}, 201);
    assert.equal((await teacher("exams/" + copy.id)).questions[0].image, DOT);
    await teacher("question-bank", { subject: "Physics", questions: [questions[0]] }, 201);
    const [saved] = await teacher("question-bank");
    assert.deepEqual([saved.image, saved.hasImage], [null, true]);
    assert.equal((await teacher("question-bank/" + saved.id)).image, DOT);
    await rival("question-bank/" + saved.id, undefined, 404);
  });

  await t.test("each student gets a random set that stays the same", async () => {
    const pool = Array.from({ length: 8 }, (_, n) => ({ type: "mcq", questionText: "Q" + n, points: 2, options: ["right", "wrong"], correctOptionIndex: 0 }));
    await teacher("exams", paper({ questions: pool, drawCount: 8 }), 400);
    await teacher("exams", paper({ questions: [...pool.slice(1), { ...pool[0], points: 3 }], drawCount: 3 }), 400);
    const { id } = await teacher("exams", paper({ title: "Drawn", questions: pool, drawCount: 3 }), 201);
    const texts = (attempt) => attempt.questions.map((q) => q.questionText).join();
    const first = await ann(`exams/${id}/start`, {}), others = [await ben(`exams/${id}/start`, {}), await cat(`exams/${id}/start`, {})];
    assert.equal(first.questions.length, 3);
    assert.equal(texts(await ann(`exams/${id}/start`, {})), texts(first));
    const unseen = (await teacher("exams/" + id)).questions.find((q) => !first.questions.some((f) => f.id === q.id));
    await ann(`attempts/${first.id}/save`, { answers: { [unseen.id]: 0 } }, 400);
    for (const [client, attempt] of [[ann, first], [ben, others[0]], [cat, others[1]]])
      await client(`attempts/${attempt.id}/submit`, { answers: Object.fromEntries(attempt.questions.map((q) => [q.id, 0])) });
    const mark = (await ann("submissions")).find((r) => r.title === "Drawn");
    assert.deepEqual([mark.score, mark.maximum], [6, 6]);
    const report = await teacher(`exams/${id}/analytics`);
    assert.equal(report.questions.reduce((sum, q) => sum + q.asked, 0), 9);
    assert.equal(report.average, 100);
    const book = await teacher(`classes/${classId}/gradebook`);
    assert.equal(book.items.find((i) => i.title === "Drawn").maximum, 6);
  });

  await t.test("correcting an answer key marks everyone again and keeps the teacher's own marks", async () => {
    const { id } = await teacher("exams", paper({ title: "Key", questions: [
      { type: "mcq", questionText: "Pick", points: 5, options: ["A", "B"], correctOptionIndex: 0 },
      { type: "written", questionText: "Why", points: 5 },
      { type: "ordering", questionText: "Order", points: 2, items: ["one", "two", "three"] },
    ] }), 201);
    const marks = async (client) => { const r = (await client("submissions")).find((s) => s.title === "Key"); return r.score; };
    for (const [client, choice] of [[ann, 0], [ben, 1]]) {
      const attempt = await client(`exams/${id}/start`, {});
      const [q, w, o] = attempt.questions;
      await client(`attempts/${attempt.id}/submit`, { answers: { [q.id]: choice, [w.id]: "Because", [o.id]: ["three", "two", "one"].map((x) => o.choices.indexOf(x)) } });
      await teacher(`submissions/${attempt.id}/review`, { points: [choice ? 0 : 5, 3, 0], feedback: "Fine" }, 204);
    }
    assert.deepEqual([await marks(ann), await marks(ben)], [8, 3]);
    const { questions: [q, w, o] } = await teacher("exams/" + id);
    await rival(`exams/${id}/key`, { questionId: q.id, correctOptionIndex: 1 }, 404);
    await teacher(`exams/${id}/key`, { questionId: w.id, exactAnswer: "x" }, 404);
    await teacher(`exams/${id}/key`, { questionId: q.id, correctOptionIndex: 7 }, 400);
    await teacher(`exams/${id}/key`, { questionId: o.id, items: ["one", "two", "four"] }, 400);
    assert.deepEqual(await teacher(`exams/${id}/key`, { questionId: q.id, correctOptionIndex: 1 }), { checked: 2, changed: 2 });
    assert.deepEqual([await marks(ann), await marks(ben)], [3, 8]);
    assert.deepEqual(await teacher(`exams/${id}/key`, { questionId: o.id, items: ["three", "two", "one"] }), { checked: 2, changed: 2 });
    assert.deepEqual([await marks(ann), await marks(ben)], [5, 10]);
    assert.deepEqual(await teacher(`exams/${id}/key`, { questionId: q.id, correctOptionIndex: 1 }), { checked: 2, changed: 0 });
    assert.ok((await ben("notifications")).items.some((n) => n.title === "Your mark changed: Key"));
  });

  await t.test("a student asks about a mark once, and the teacher replies", async () => {
    const row = (await ann("submissions")).find((r) => r.title === "Key");
    await ben(`submissions/${row.id}/recheck`, { message: "Not mine" }, 404);
    await ann(`submissions/${row.id}/recheck`, { message: "Please look at question 2" }, 201);
    await ann(`submissions/${row.id}/recheck`, { message: "Again" }, 409);
    await rival(`submissions/${row.id}/recheck/reply`, { message: "No" }, 404);
    assert.deepEqual((await teacher("submissions")).find((r) => r.id === row.id).recheck, { message: "Please look at question 2", reply: "", answered: false });
    await teacher(`submissions/${row.id}/recheck/reply`, { message: "It is right as it is" }, 204);
    assert.equal((await ann("submissions")).find((r) => r.id === row.id).recheck.reply, "It is right as it is");
  });

  await t.test("long lists arrive in pages and older items can be found", async () => {
    const [[{ id: owner }]] = await db.execute("SELECT id FROM users WHERE email=?", [teacher.email]);
    const exams = [], tasks = [];
    for (let n = 0; n < 75; n++) {
      exams.push([randomUUID(), "Old paper " + n, "Physics", "exam", 10, "2025-01-01T00:00:" + String(n % 60).padStart(2, "0") + "Z", "t", owner, "published", 60, 0]);
      tasks.push([randomUUID(), "Old task " + n, "2025-01-" + String(1 + (n % 28)).padStart(2, "0") + "T00:00:00+00:00"]);
    }
    await db.query("INSERT INTO exams(id,title,subject,kind,duration_minutes,created_at,author,owner_id,publication_state,pass_percent,archived) VALUES ?", [exams]);
    await db.query("INSERT INTO tasks(id,title,deadline) VALUES ?", [tasks]);
    await teacher("tasks", { title: "Open task", classId, deadline: new Date(Date.now() + 864e5).toISOString(), file: null }, 201);
    for (const [path, word, client] of [["exams", "Old paper", teacher], ["tasks", "Old task", teacher], ["tasks", "Old task", ann]]) {
      const first = await client(path), old = (rows) => rows.filter((r) => r.title.startsWith(word));
      assert.equal(old(first).length, 30, path);
      if (path === "tasks") assert.ok(first.some((r) => r.title === "Open task"));
      const seen = new Set(old(first).map((r) => r.id));
      for (const offset of [30, 60]) for (const row of await client(`${path}?older=${offset}`)) { assert.ok(!seen.has(row.id)); seen.add(row.id); }
      assert.equal(seen.size, 75, path);
      assert.deepEqual((await client(`${path}?search=${encodeURIComponent(word.toUpperCase() + " 74")}`)).map((r) => r.title), [word + " 74"]);
      assert.deepEqual(await client(`${path}?search=${encodeURIComponent("%")}`), []);
    }
    await db.query("UPDATE exams SET archived=1 WHERE title LIKE 'Old paper%'");
    await db.query("DELETE FROM tasks WHERE title LIKE 'Old task%'");
  });

  await t.test("administrators import and change many accounts at once", async () => {
    const list = { classId, people: [{ name: "Dee Dee", email: "Dee@example.org" }, { name: "Eve", email: "eve@example.org", role: "teacher" }, { name: "Ann", email: ann.email }] };
    await teacher("admin/import", list, 403);
    const { created, skipped } = await admin("admin/import", list, 201);
    assert.deepEqual([created.map((p) => p.email), skipped], [["dee@example.org", "eve@example.org"], [ann.email]]);
    const dee = apiClient(port), own = randomUUID();
    await dee("auth/login", { email: "dee@example.org", password: "anything at all", role: "student" }, 401);
    await dee("auth/reset", { token: created[0].token, email: "dee@example.org", password: own }, 204);
    await dee("auth/login", { email: "dee@example.org", password: own, role: "student" });
    assert.equal((await dee("classes")).length, 1);
    await db.query("UPDATE users SET approved=0 WHERE email IN ('dee@example.org','eve@example.org')");
    const [rows] = await db.query("SELECT id FROM users WHERE email IN ('dee@example.org','eve@example.org','admin@example.org')");
    const ids = rows.map((r) => r.id);
    assert.deepEqual(await admin("admin/accounts/bulk", { ids, action: "approve" }), { changed: 2 });
    assert.deepEqual(await admin("admin/accounts/bulk", { ids, action: "approve" }), { changed: 0 });
    assert.deepEqual(await admin("admin/accounts/bulk", { ids, action: "suspend" }), { changed: 2 }, "administrators are left alone");
    await rival("admin/accounts/bulk", { ids, action: "restore" }, 403);
  });

  await t.test("a class is copied for a new semester without its marks", async () => {
    await teacher(`classes/${classId}/timetable`, { slots: [{ weekday: 0, period: 1, starts: "09:00", ends: "10:00" }] }, 204, "PUT");
    await teacher(`classes/${classId}/weights`, { exams: 50, assignments: 30, attendance: 20 }, 204, "PUT");
    await rival(`classes/${classId}/copy`, { name: "Mine now" }, 403);
    const { id } = await teacher(`classes/${classId}/copy`, { name: "Physics spring", term: "Spring", withStudents: true }, 201);
    const empty = await teacher(`classes/${classId}/copy`, { name: "Physics empty" }, 201);
    const rows = await teacher("classes"), made = rows.find((c) => c.id === id);
    assert.deepEqual([made.term, made.room, made.subject, made.students.length, made.locked], ["Spring", "4", "Physics", 4, false]);
    assert.equal(rows.find((c) => c.id === empty.id).students.length, 0);
    assert.equal((await teacher("timetable")).filter((s) => s.classId === id).length, 1);
    const book = await teacher(`classes/${id}/gradebook`);
    assert.deepEqual([book.weights.exams, book.items.length], [50, 0]);
    await teacher("classes/" + id, {}, 204, "DELETE");
    await teacher("classes/" + empty.id, {}, 204, "DELETE");
  });

  await t.test("two-step sign-in asks for a code, once per code", async () => {
    await teacher("auth/two-step/start", { password: "wrong" }, 403);
    const { secret, address } = await teacher("auth/two-step/start", { password });
    assert.match(address, /^otpauth:\/\/totp\/Iris%3Ateacher%40example\.org\?secret=[A-Z2-7]{32}&issuer=Iris$/);
    const other = apiClient(port), login = { email: teacher.email, password, role: "teacher" };
    await other("auth/login", login);
    assert.equal((await other("auth/me")).user.email, teacher.email, "nothing is asked until a code has worked");
    await teacher("auth/two-step/confirm", { code: "000000" }, 400);
    // The step before now is accepted, which leaves the current one for signing in.
    const step = Math.floor(Date.now() / 30000);
    const { backupCodes } = await teacher("auth/two-step/confirm", { code: totp(secret, step - 1) });
    assert.equal(backupCodes.length, 8);
    const fresh = apiClient(port);
    assert.deepEqual(await fresh("auth/login", login), { codeNeeded: true });
    await fresh("auth/me", undefined, 401);
    await fresh("auth/login", { ...login, code: "123456" }, 401);
    await fresh("auth/login", { ...login, code: totp(secret, step - 1) }, 401);
    await fresh("auth/login", { ...login, code: totp(secret, step) });
    await apiClient(port)("auth/login", { ...login, code: totp(secret, step) }, 401);
    await apiClient(port)("auth/login", { ...login, code: backupCodes[0].toLowerCase() });
    await apiClient(port)("auth/login", { ...login, code: backupCodes[0] }, 401);
    assert.deepEqual(await teacher("auth/two-step"), { on: true, backupCodes: 7 });
    const [[row]] = await db.query("SELECT backup_codes FROM two_step");
    assert.ok(!JSON.stringify(row).includes(backupCodes[1].slice(0, 5)), "only digests of backup codes are kept");
    await rival(`admin/accounts/${teacher.id}`, { action: "two_step_off" }, 403);
    await admin(`admin/accounts/${teacher.id}`, { action: "two_step_off" }, 204);
    await teacher("auth/login", login);
  });

  await t.test("checking in needs the code on the screen now, and the teacher still saves the roll", async () => {
    const date = new Date().toISOString().slice(0, 10);
    await ann("checkins", { classId, date, period: 1 }, 403);
    const { id } = await teacher("checkins", { classId, date, period: 1 }, 201);
    const { code, secondsLeft } = await teacher("checkins/" + id);
    assert.ok(secondsLeft > 290);
    assert.deepEqual(await ann("checkin", { code }), { name: "Physics" });
    await ann("checkin", { code });
    const outsider = await person("zoe", "student");
    await outsider("checkin", { code }, 403);
    await ben("checkin", { code: `${id}.${"0".repeat(12)}` }, 409);
    const [[{ secret }]] = await db.execute("SELECT secret FROM checkins WHERE id=?", [id]);
    const old = createHmac("sha256", secret).update(String(Math.floor(Date.now() / 10000) - 4)).digest("hex").slice(0, 12);
    await ben("checkin", { code: `${id}.${old}` }, 409);
    assert.deepEqual((await teacher("checkins/" + id)).people.map((p) => p.email), [ann.email]);
    const roll = await teacher(`attendance/roll?classId=${classId}&date=${date}&period=1`);
    assert.deepEqual([roll.checkedIn, roll.recorded], [[ann.email], false]);
    await teacher(`checkins/${id}/close`, {}, 204);
    assert.equal((await teacher("checkins/" + id)).code, null);
    await ben("checkin", { code }, 409);
    await teacher("attendance", { classId, date, period: 1, present: [ann.email] }, 201);
  });

  await t.test("polls show other votes only after voting", async () => {
    await rival("polls", { classId, question: "Mine?", choices: ["a", "b"] }, 403);
    await teacher("polls", { classId, question: "Clear?", choices: ["Yes", "Yes"] }, 400);
    await teacher("polls", { classId, question: "Clear?", choices: ["Yes", "No"] }, 201);
    const [poll] = await ann("polls");
    assert.equal(poll.votes, null);
    await ann(`polls/${poll.id}/vote`, { choice: 5 }, 400);
    await ann(`polls/${poll.id}/vote`, { choice: 0 }, 204);
    await ann(`polls/${poll.id}/vote`, { choice: 1 }, 204);
    assert.deepEqual((await ann("polls"))[0].votes, [0, 1]);
    assert.equal((await ben("polls"))[0].votes, null);
    assert.deepEqual(await rival("polls"), []);
    await people.zoe(`polls/${poll.id}/vote`, { choice: 0 }, 404);
    await teacher(`polls/${poll.id}/close`, {}, 204);
    await ben(`polls/${poll.id}/vote`, { choice: 0 }, 409);
    assert.deepEqual((await ben("polls"))[0].votes, [0, 1]);
    await rival("polls/" + poll.id, {}, 404, "DELETE");
    await teacher("polls/" + poll.id, {}, 204, "DELETE");
  });

  await t.test("a project group shares one hand-in, its comments and its mark", async () => {
    const task = (await teacher("tasks")).find((r) => r.title === "Open task");
    const groups = [{ name: "Team A", emails: [ann.email, ben.email] }, { name: "Team B", emails: [cat.email] }];
    await rival(`tasks/${task.id}/groups`, { groups }, 403, "PUT");
    await teacher(`tasks/${task.id}/groups`, { groups: [groups[0], { name: "team a", emails: [cat.email] }] }, 400, "PUT");
    await teacher(`tasks/${task.id}/groups`, { groups }, 204, "PUT");
    assert.deepEqual((await ann(`tasks/${task.id}/groups`)).map((g) => g.name), ["Team A"]);
    await ann("task-submissions", { taskId: task.id, file: { filename: "work.png", data: DOT } }, 201);
    const [work] = await ben("task-submissions");
    assert.deepEqual([work.team, work.email], ["Team A", ann.email]);
    await ben(`task-submissions/${work.id}/download`);
    await cat(`task-submissions/${work.id}/download`, undefined, 404);
    const comment = { page: 1, x: 0.5, y: 0.25, body: "Label this axis" };
    await ann(`task-submissions/${work.id}/comments`, comment, 403);
    await rival(`task-submissions/${work.id}/comments`, comment, 403);
    await teacher(`task-submissions/${work.id}/comments`, { ...comment, x: 1.5 }, 400);
    const { id } = await teacher(`task-submissions/${work.id}/comments`, comment, 201);
    assert.equal((await ben(`task-submissions/${work.id}/comments`))[0].body, comment.body);
    await cat(`task-submissions/${work.id}/comments`, undefined, 404);
    await rival("file-comments/" + id, {}, 404, "DELETE");
    await teacher(`task-submissions/${work.id}/review`, { score: 8, maximum: 10 }, 204);
    assert.ok((await ben("notifications")).items.some((n) => n.title === "Assignment graded: Open task"));
    const book = await teacher(`classes/${classId}/gradebook`), cells = (email) => book.rows.find((r) => r.email === email).cells[task.id];
    assert.deepEqual([cells(ann.email).score, cells(ben.email).score, cells(cat.email)], [8, 8, undefined]);
    const card = (await ben("report")).classes[0].items.find((i) => i.id === task.id);
    assert.equal(card.score, 8);
  });

  await t.test("a parent sees only their own child, and nothing that is still held", async () => {
    await teacher(`admin/accounts/${ann.id}/parents`, { email: "mum@example.org" }, 403);
    await admin(`admin/accounts/${ann.id}/parents`, { email: teacher.email }, 409);
    const { token } = await admin(`admin/accounts/${ann.id}/parents`, { email: "mum@example.org" }, 201);
    const mum = apiClient(port), details = { token, email: "mum@example.org", name: "Mum", password: randomUUID() };
    await mum("auth/family-invitation", { ...details, email: "dad@example.org" }, 400);
    assert.equal((await mum("auth/family-invitation", details, 201)).user.role, "parent");
    await apiClient(port)("auth/family-invitation", details, 400);
    assert.deepEqual((await mum("family")).map((c) => c.id), [ann.id]);
    const { id: heldId } = await teacher("exams", paper({ title: "Held", holdResults: true, questions: [{ type: "exact", questionText: "?", points: 4, exactAnswer: "x" }] }), 201);
    const attempt = await ann(`exams/${heldId}/start`, {});
    await ann(`attempts/${attempt.id}/submit`, { answers: { [attempt.questions[0].id]: "x" } });
    const child = await mum("family/" + ann.id);
    const held = child.results.find((r) => r.title === "Held");
    assert.deepEqual([held.status, held.score, held.feedback], ["Awaiting release", null, null]);
    assert.equal(child.attendance[0].present, 1);
    assert.ok(child.assignments.find((a) => a.title === "Open task").handedIn);
    await mum("family/" + ben.id, undefined, 404);
    for (const path of ["exams", "submissions", "classes", "attendance", "tasks", "notes", "report", "polls", "admin/accounts"]) await mum(path, undefined, 403);
    await ann("family", undefined, 403);
    await admin(`admin/accounts/${ben.id}/parents`, { email: "mum@example.org" }, 201);
    assert.equal((await mum("family")).length, 2);
    const [parent] = (await admin(`admin/accounts/${ben.id}/parents`)).parents;
    await admin(`admin/accounts/${parent.id}`, { action: "promote_teacher" }, 409);
    await admin(`admin/accounts/${ben.id}/parents/${parent.id}/remove`, {}, 204);
    await mum("family/" + ben.id, undefined, 404);
    await mum("auth/login", { email: details.email, password: details.password, role: "student" });
  });

  await t.test("people can download their data, and removal keeps marks without the name", async () => {
    await ann("notebook", { title: "My secret note", body: "x" }, 201);
    await ann("leave", { startsOn: "2027-01-04", endsOn: "2027-01-05", reason: "Travel" }, 201);
    await ann(`discussion/class/${classId}`, { body: "Is there homework?" }, 201);
    const data = await ann("account/data"), text = JSON.stringify(data);
    assert.equal(data.profile.email, ann.email);
    assert.equal(data.results.find((r) => r.title === "Held").score, null);
    assert.ok(text.includes("My secret note") && !text.includes(ben.email));
    const averages = async () => { const { id } = (await teacher("exams")).find((e) => e.title === "Key"); const a = await teacher(`exams/${id}/analytics`); return [a.average, a.submitted]; };
    const before = await averages();
    await admin(`admin/removals/${ann.id}/approve`, {}, 404);
    await ann("account/removal", { password: "wrong" }, 403);
    await ann("account/removal", { password }, 201);
    await ann("account/removal/cancel", {}, 204);
    assert.deepEqual(await admin("admin/removals"), []);
    await ann("account/removal", { password, reason: "Leaving" }, 201);
    await teacher("account/removal", { password }, 201);
    await rival(`admin/removals/${ann.id}/approve`, {}, 403);
    await admin(`admin/removals/${teacher.id}/approve`, {}, 409);
    await admin(`admin/removals/${teacher.id}/decline`, {}, 204);
    await admin(`admin/removals/${ann.id}/approve`, {}, 204);
    await ann("auth/me", undefined, 401);
    await ann("auth/login", { email: ann.email, password, role: "student" }, 401);
    assert.deepEqual(await averages(), before);
    const kept = (await teacher("submissions")).find((r) => r.title === "Key" && r.name === "Former student");
    assert.equal(kept.score, 5);
    // Nothing anywhere in the database still names the person.
    const [columns] = await db.query("SELECT TABLE_NAME t,COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND DATA_TYPE IN ('varchar','char','text','longtext','mediumtext','json')");
    for (const { t: table, c: column } of columns) {
      const [[{ n }]] = await db.query(`SELECT COUNT(*) n FROM \`${table}\` WHERE CAST(\`${column}\` AS CHAR) LIKE '%ann@example.org%' OR CAST(\`${column}\` AS CHAR) LIKE '%ann person%'`);
      assert.equal(n, 0, `${table}.${column} still names the person`);
    }
    // A teacher who leaves keeps nothing either, once a colleague has taken over their work.
    await rival("notices", { title: "Trip", description: "Bring lunch", classId: null }, 201);
    await rival("account/removal", { password }, 201);
    await admin(`admin/removals/${rival.id}/approve`, {}, 409);
    await admin(`admin/accounts/${rival.id}/handover`, { email: teacher.email }, 201);
    await admin(`admin/removals/${rival.id}/approve`, {}, 204);
    assert.equal((await teacher("notices")).find((n) => n.title === "Trip").author, "Former teacher");
    const [[named]] = await db.query("SELECT (SELECT COUNT(*) FROM users WHERE name='rival person')+(SELECT COUNT(*) FROM notices WHERE author='rival person')+(SELECT COUNT(*) FROM notifications WHERE CONCAT(title,body) LIKE '%rival person%') n");
    assert.equal(Number(named.n), 0);
    // A later correction must not take the mark away.
    const { id } = (await teacher("exams")).find((e) => e.title === "Key");
    const [q] = (await teacher("exams/" + id)).questions;
    await teacher(`exams/${id}/key`, { questionId: q.id, correctOptionIndex: 0 });
    assert.equal((await teacher("submissions")).find((r) => r.id === kept.id).score, 5);
    await admin(`admin/accounts/${ann.id}`, { action: "restore" }, 409);
    assert.ok((await admin("admin/audit")).some((e) => e.action === "identity_removed"));
  });

  await t.test("the daily job runs without a secret but not endlessly", async () => {
    const visitor = apiClient(port);
    for (let n = 0; n < 6; n++) assert.ok("processed" in await visitor("internal/maintenance"));
    await visitor("internal/maintenance", undefined, 429);
  });
});

test("The administrator's area has several locks", async (t) => {
  const { db } = await startTestServer(t, 3176, "test", { prepare: (_, env) => { env.REQUIRE_ADMIN_TWO_STEP = "true"; } });
  const password = randomUUID(), email = "admin@example.org", admin = apiClient(3176), stolen = apiClient(3176);
  const sleepy = () => db.execute("UPDATE session_details SET created_at=DATE_SUB(created_at,INTERVAL 16 MINUTE)");
  await admin("auth/register", { name: "Admin", email, password, role: "student" }, 201);
  await admin("admin/overview", undefined, 403);
  await db.execute("UPDATE users SET role='admin',approved=1 WHERE email=?", [email]);
  await db.execute("DELETE FROM sessions");
  await admin("auth/login", { email, password: "not the password", role: "admin" }, 401);
  await admin("auth/login", { email, password, role: "admin" });
  const [[{ minutes }]] = await db.query("SELECT TIMESTAMPDIFF(MINUTE,d.created_at,s.expires) minutes FROM sessions s JOIN session_details d ON d.digest=s.digest");
  assert.ok(minutes >= 119 && minutes <= 121, "an administrator's session lasts two hours");

  // Lock 1: nothing opens before two-step sign-in is on.
  await admin("admin/overview", undefined, 403);
  await admin("admin/broadcast", { title: "Hi", audience: "everyone" }, 403);
  assert.deepEqual(await admin("auth/two-step"), { on: false, backupCodes: 0, required: true });
  const { secret } = await admin("auth/two-step/start", { password }), step = Math.floor(Date.now() / 30000);
  await admin("auth/two-step/confirm", { code: totp(secret, step - 1) });
  await admin("admin/overview");
  // Lock 2: the password alone is not enough.
  assert.deepEqual(await stolen("auth/login", { email, password, role: "admin" }), { codeNeeded: true });
  await stolen("admin/overview", undefined, 401);
  // Lock 3: a browser left open can read, and must give the password again to change anything.
  await admin("admin/broadcast", { title: "Hi", audience: "everyone" }, 201);
  await sleepy();
  await admin("admin/overview");
  await admin("admin/broadcast", { title: "Hi", audience: "everyone" }, 428);
  await admin("auth/confirm", { password: "not the password" }, 403);
  await admin("admin/broadcast", { title: "Hi", audience: "everyone" }, 428);
  await admin("auth/confirm", { password });
  await admin("admin/broadcast", { title: "Hi", audience: "everyone" }, 201);
  assert.equal((await db.query("SELECT COUNT(*) n FROM sessions"))[0][0].n, 1, "confirming replaces the old session");
  // Lock 4: every sign-in is written down, and so are failed tries before it.
  assert.ok((await admin("admin/audit")).some((e) => e.action === "signed_in_after_failed_tries"));
});
