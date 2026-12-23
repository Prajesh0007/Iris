import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startTestServer } from "./test-server.mjs";

test("Vercel-mode readiness on an isolated database", async (t) => {
  const secret = randomUUID();
  const { db } = await startTestServer(t, 3196, "test", { serverless: true, cronSecret: secret });
  const base = "http://127.0.0.1:3196/api/";
  const password = randomUUID();

  async function request(path, data, cookie = "", authorization = "") {
    return fetch(base + path, {
      method: data === undefined ? "GET" : "POST",
      headers: { cookie, authorization, "Content-Type": "application/json", "X-Iris": "1" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  }
  async function account(email, role) {
    let r = await request("auth/register", { email, password, name: role, role: "student" });
    assert.equal(r.status, 201);
    assert.deepEqual(await r.json(), { pending: true });
    assert.equal(r.headers.get("set-cookie"), null);
    r = await request("auth/login", { email, password, role: "student" });
    assert.equal(r.status, 403, "unapproved registration must stay blocked");
    await db.execute("UPDATE users SET role=?,approved=1 WHERE email=?", [role, email]);
    r = await request("auth/login", { email, password, role });
    assert.equal(r.status, 200);
    const header = r.headers.get("set-cookie");
    assert.match(header, /; Secure/i);
    assert.match(header, /HttpOnly/i);
    assert.match(header, /SameSite=strict/i);
    return header.split(";")[0];
  }

  const health = await request("health");
  assert.equal(health.status, 200);
  assert.deepEqual(await (await request("config")).json(), { maxUploadBytes: 3_000_000, email: false });
  assert.equal((await request("internal/maintenance")).status, 401);

  const teacher = await account("educator@example.org", "teacher");
  const student = await account("learner@example.org", "student");
  const fixture = {
    title: "Serverless assessment",
    subject: "Verification",
    description: "",
    kind: "exam",
    durationMinutes: 15,
    startTime: null,
    classId: null,
    questions: [{
      type: "mcq", questionText: "Choose one", points: 5,
      options: ["Correct", "Incorrect"], correctOptionIndex: 0,
    }],
  };
  async function expiredAttempt() {
    let r = await request("exams", fixture, teacher);
    assert.equal(r.status, 201);
    const exam = await r.json();
    r = await request("exams/" + exam.id + "/start", {}, student);
    assert.equal(r.status, 200);
    const attempt = await r.json();
    r = await request("attempts/" + attempt.id + "/save", {
      answers: { [attempt.questions[0].id]: 0 },
      revision: attempt.revision,
    }, student);
    assert.equal(r.status, 200);
    await db.execute("UPDATE attempts SET deadline=0 WHERE id=?", [attempt.id]);
    return attempt.id;
  }
  const first = await expiredAttempt();
  const r1 = await request("submissions", undefined, student);
  assert.equal(r1.status, 200);
  const results = await r1.json();
  assert.equal(results.find((r) => r.id === first).score, 5);

  const second = await expiredAttempt();
  assert.equal((await request("internal/maintenance", undefined, "", "Bearer wrong")).status, 401);
  const [before] = await db.execute("SELECT finished FROM attempts WHERE id=?", [second]);
  assert.equal(before[0].finished, 0);
  const run = await request("internal/maintenance", undefined, "", "Bearer " + secret);
  assert.equal(run.status, 200);
  assert.equal((await run.json()).processed, 1);
  const again = await request("internal/maintenance", undefined, "", "Bearer " + secret);
  assert.equal((await again.json()).processed, 0);
  const [finished] = await db.execute("SELECT COUNT(*) AS n FROM submissions WHERE id IN (?,?)", [first,second]);
  assert.equal(finished[0].n, 2, "expiry is idempotent");

  const file = { filename: "valid.txt", data: "data:text/plain;base64," + Buffer.alloc(3_000_000, 65).toString("base64") };
  const resource = { title: "Valid upload", description: "", classId: null, file };
  assert.equal((await request("notes", resource, teacher)).status, 201);
  file.data = "data:text/plain;base64," + Buffer.alloc(3_000_001, 65).toString("base64");
  assert.equal((await request("notes", resource, teacher)).status, 413);

  // A larger attachment stored by a previous deployment remains downloadable.
  const legacy = randomUUID();
  const legacyBytes = Buffer.alloc(4_800_000, 66);
  await db.execute("INSERT INTO notes(id,title,description,filename,file_data,uploaded_by) VALUES(?,?,?,?,?,?)", [
    legacy, "Existing resource", "", "historical.txt",
    "data:text/plain;base64,"+legacyBytes.toString("base64"), "Teacher",
  ]);
  const download = await request("notes/" + legacy + "/download", undefined, student);
  assert.equal(download.status, 200);
  assert.equal(Buffer.from(await download.arrayBuffer()).length, legacyBytes.length);
  // Restoring an old class id must not retroactively grant access through
  // an unresolved migration target; its foreign-key relation is still NULL.
  const restoredClass = randomUUID();
  const unresolvedNote = randomUUID();
  await db.execute("INSERT INTO notes(id,title,description) VALUES(?,?,?)", [unresolvedNote,"Unresolved audience",""]);
  await db.execute("INSERT INTO notes_class_targets(record_id,class_key,class_id) VALUES(?,?,NULL)", [unresolvedNote,restoredClass]);
  await db.execute("INSERT INTO classes(id,name) VALUES(?,?)", [restoredClass,"Restored class"]);
  await db.execute("INSERT INTO class_members(class_id,email) VALUES(?,?)", [restoredClass,"learner@example.org"]);
  const notes = await (await request("notes", undefined, student)).json();
  assert.ok(!notes.some((note) => note.id === unresolvedNote));

  const unresolvedExam = await (await request("exams", fixture, teacher)).json();
  await db.execute("INSERT INTO exams_class_targets(record_id,class_key,class_id) VALUES(?,?,NULL)", [unresolvedExam.id,restoredClass]);
  assert.equal((await request("exams/" + unresolvedExam.id + "/start", {}, student)).status, 403);
  console.log("Verified approval, secure cookies, serverless expiry, cron auth, upload cap, historical download and unresolved audiences.");
});
