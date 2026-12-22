import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { startTestServer, pythonExecutable } from "./test-server.mjs";

test("Legacy migration preserves data and enforces new relations", async (t) => {
  const ids = {
    user: randomUUID(), class: randomUUID(), missingClass: randomUUID(),
    assessment: randomUUID(), missingExam: randomUUID(), question: randomUUID(),
    attempt: randomUUID(), attendance: randomUUID(), submission: randomUUID(), note: randomUUID(),
  };
  let isolatedEnvironment;
  const { db } = await startTestServer(t, 3195, "test", {
    prepare: async (connection, env) => {
      isolatedEnvironment = env;
      const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
      for (const sql of schema.split(";").filter((part) => part.trim())) {
        try { await connection.query(sql); }
        catch (error) {
          if (![1060,1061].includes(error.errno)) throw error;
        }
      }
      await connection.execute("INSERT INTO users(id,name,email,password_hash,role) VALUES(?,?,?,?,?)", [ids.user,"Legacy","legacy@example.org","unused","student"]);
      await connection.execute("INSERT INTO classes(id,name,students) VALUES(?,?,?)", [ids.class,"Legacy Class", JSON.stringify([{email:"legacy@example.org"}])]);
      await connection.execute("INSERT INTO exams(id,title,subject,kind,target_classes) VALUES(?,?,?,?,?)", [ids.assessment,"Historical assessment","Subject","exam",JSON.stringify([ids.class])]);
      await connection.execute("INSERT INTO assessment_questions(id,exam_id,position,response_type,prompt,points,difficulty,category,scoring,penalty) VALUES(?,?,?,?,?,?,?,?,?,?)", [ids.question,ids.assessment,0,"mcq","Choose",5,"foundation","","exact",0]);
      await connection.execute("INSERT INTO assessment_options VALUES(?,?,?),(?,?,?)", [ids.question,0,"Correct",ids.question,1,"Incorrect"]);
      await connection.execute("INSERT INTO assessment_answer_keys VALUES(?,?,NULL)", [ids.question,JSON.stringify([0])]);
      await connection.execute("INSERT INTO attempts(id,exam_id,user_id,started,deadline,answers,review_flags) VALUES(?,?,?,?,?,?,?)", [
        ids.attempt,ids.assessment,ids.user,Date.now(),Date.now()+600000,JSON.stringify({[ids.question]:0}),JSON.stringify([ids.question]),
      ]);
      await connection.execute("INSERT INTO attendance(id,class_id,student_email,date,period,status) VALUES(?,?,?,?,?,?)", [ids.attendance,ids.missingClass,"legacy@example.org","2025-01-01",1,"Present"]);
      await connection.execute("INSERT INTO submissions(id,exam_id,exam_title,candidate_email,answers) VALUES(?,?,?,?,?)", [ids.submission,ids.missingExam,"Old result","legacy@example.org",JSON.stringify([{legacy:true}])]);
      await connection.execute("INSERT INTO notes(id,title,target_classes) VALUES(?,?,?)", [ids.note,"Old resource",JSON.stringify([ids.missingClass])]);
    },
  });
  async function assertPreserved() {
    const [[attendance]] = await db.execute("SELECT class_id,legacy_class_id,status FROM attendance WHERE id=?", [ids.attendance]);
    assert.equal(attendance.class_id,null);
    assert.equal(attendance.legacy_class_id,ids.missingClass);
    assert.equal(attendance.status,"Present");
    const [[submission]] = await db.execute("SELECT exam_id,legacy_exam_id,answers FROM submissions WHERE id=?", [ids.submission]);
    assert.equal(submission.exam_id,null);
    assert.equal(submission.legacy_exam_id,ids.missingExam);
    assert.deepEqual(submission.answers,[{legacy:true}]);
    const [[target]] = await db.execute("SELECT class_key,class_id FROM notes_class_targets WHERE record_id=?", [ids.note]);
    assert.equal(target.class_key,ids.missingClass);
    assert.equal(target.class_id,null);
    const [[member]] = await db.execute("SELECT email FROM class_members WHERE class_id=?", [ids.class]);
    assert.equal(member.email,"legacy@example.org");
    const [[answer]] = await db.execute("SELECT question_id,response FROM attempt_answers WHERE attempt_id=?", [ids.attempt]);
    assert.equal(answer.question_id,ids.question);
    assert.equal(Number(answer.response),0);
    const [[flag]] = await db.execute("SELECT question_id FROM attempt_review_flags WHERE attempt_id=?", [ids.attempt]);
    assert.equal(flag.question_id,ids.question);
    const [[correct]] = await db.execute("SELECT position FROM assessment_correct_options WHERE question_id=?", [ids.question]);
    assert.equal(correct.position,0);
    const [markers] = await db.query("SELECT version FROM schema_migrations ORDER BY version");
    assert.ok(markers.some((row) => row.version === "2026-12-normalized-v1"));
    assert.ok(markers.some((row) => row.version === "2026-12-administration-v1"));
  }
  await assertPreserved();
  execFileSync(pythonExecutable, ["-B","-c","from db import migrate; migrate()"], {env:isolatedEnvironment});
  await assertPreserved();
  await assert.rejects(
    db.execute("INSERT INTO attendance(id,class_id,student_email,date,period,status) VALUES(?,?,?,?,?,?)", [randomUUID(),ids.missingClass,"legacy@example.org","2025-01-02",1,"Present"]),
    (error) => error.errno === 1452,
  );
  console.log("Verified orphan snapshots, membership backfill, attempt answers, correct keys, repeat migration, and FK rejection.");
});
