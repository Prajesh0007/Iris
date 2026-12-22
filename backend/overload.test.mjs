import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { startTestServer } from "./test-server.mjs";

function stats(samples) {
  const sorted=[...samples].sort((a,b)=>a-b);
  const q=p=>Math.round(sorted[Math.ceil(p*sorted.length)-1]);
  return {count:sorted.length,p50Ms:q(.5),p95Ms:q(.95),maxMs:q(1)};
}
test("Bounded isolated MySQL contention, pool recovery and API timings", async t => {
  const { db, database }=await startTestServer(t, 3193);
  const base="http://127.0.0.1:3193/api/";
  const password=randomUUID();
  async function request(path,data,cookie=""){
    const started=performance.now();
    const response=await fetch(base+path,{method:data===undefined?"GET":"POST",
      body:data===undefined?undefined:JSON.stringify(data),
      headers:{cookie,"X-Iris":"1","Content-Type":"application/json"},signal:AbortSignal.timeout(15000)});
    const json=await response.json();
    return {status:response.status,elapsed:performance.now()-started,json,cookie:response.headers.get("set-cookie")?.split(";")[0]};
  }
  const teacherEmail="perf-teacher@example.org";
  await request("auth/register",{name:"Teacher",email:teacherEmail,password,role:"student"});
  await db.execute("UPDATE users SET role='teacher',approved=1 WHERE email=?",[teacherEmail]);
  const teacher=await request("auth/login",{email:teacherEmail,password,role:"teacher"});
  const student=await request("auth/register",{name:"Student",email:"perf-student@example.org",password,role:"student"});
  assert.equal(teacher.status,200); assert.equal(student.status,201);
  const exam=await request("exams",{title:"Bounded load",subject:"Performance",kind:"exam",classId:null,startTime:null,durationMinutes:15,
      questions:[{type:"mcq",questionText:"Check",points:1,options:["One","Two"],correctOptionIndex:0}]},teacher.cookie);
  assert.equal(exam.status,201);
  const id=exam.json.id;
  const baseline=[];
  for(let i=0;i<5;i++){const r=await request("exams",undefined,student.cookie);assert.equal(r.status,200);baseline.push(r.elapsed);}
  // This exclusive lock is entirely within the newly created disposable schema.
  // Eighteen requests contend for the same row, with the API's nine-request
  // DB semaphore and one additional health connection. Release after 800ms.
  await db.beginTransaction();
  let burst;
  let health;
  try {
    await db.execute("SELECT id FROM exams WHERE id=? FOR UPDATE",[id]);
    burst=Promise.all(Array.from({length:18},()=>request("exams/"+id+"/start",{},student.cookie)));
    await delay(800);
    health=await request("health");
  } finally {
    await db.commit();
  }
  assert.equal(health.status,200,"reserved pool capacity should keep health responsive");
  const after=await burst;
  assert.ok(after.every(r=>r.status===200));
  const attempts=new Set(after.map(r=>r.json.id));
  assert.equal(attempts.size,1,"contention cannot create duplicate attempts");
  const [[count]]=await db.execute("SELECT COUNT(*) AS n FROM attempts WHERE exam_id=?",[id]);
  assert.equal(count.n,1);
  console.log("Baseline catalog",JSON.stringify(stats(baseline)));
  console.log("18 concurrent locked starts",JSON.stringify(stats(after.map(r=>r.elapsed))));
  console.log("Health during contention ms",Math.round(health.elapsed));

  // Terminate exactly one idle connection belonging to this test schema.
  // Never change global server settings or terminate another database session.
  const [[connection]]=await db.query("SELECT CONNECTION_ID() AS own");
  const [idle]=await db.execute("SELECT ID FROM information_schema.PROCESSLIST WHERE DB=? AND COMMAND='Sleep' AND ID<>? LIMIT 1",[database, connection.own]);
  assert.equal(idle.length,1,"expected an idle connection from the isolated API pool");
  const target=Number(idle[0].ID);
  assert.ok(Number.isSafeInteger(target) && target!==connection.own);
  await db.query("KILL CONNECTION "+target);
  const recovery=await Promise.all(Array.from({length:12},()=>request("exams",undefined,student.cookie)));
  assert.ok(recovery.every(r=>r.status===200),"pool pre-ping must recover after a connection is killed");
  const final=await request("health");
  assert.equal(final.status,200);
  console.log("12 post-recovery catalog requests",JSON.stringify(stats(recovery.map(r=>r.elapsed))));
  console.log("Final health ms",Math.round(final.elapsed));
});
