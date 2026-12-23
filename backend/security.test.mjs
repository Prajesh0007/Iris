import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startTestServer } from "./test-server.mjs";

test("Defensive authentication, authorization, validation and download handling", async t => {
  const { db } = await startTestServer(t, 3194);
  const base = "http://127.0.0.1:3194/api/";
  const password = randomUUID();
  async function request(path, data, cookie="", method=data===undefined?"GET":"POST", extra={}) {
    return fetch(base+path,{method,headers:{cookie,"X-Iris":"1","Content-Type":"application/json",...extra},body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(10000)});
  }
  const unauth=await request("exams");
  assert.equal(unauth.status,401);
  assert.equal(unauth.headers.get("cache-control"),"no-store");
  assert.equal((await request("auth/login",{}, "", "POST",{"X-Iris":""})).status,403);
  assert.equal((await request("auth/login",{}, "", "POST",{"Sec-Fetch-Site":"cross-site"})).status,403);
  assert.equal((await request("auth/login",{}, "", "POST",{"Content-Type":"text/plain"})).status,403);
  assert.equal((await request("auth/me",undefined,"iris_session="+ "a".repeat(64))).status,401);
  assert.equal((await request("auth/register",{name:"Test",email:"long@example.org",role:"student",password:"🔒".repeat(20)})).status,400);
  assert.equal((await request("auth/register",{name:"Test",email:"extra@example.org",role:"student",password,approved:true})).status,400);

  async function account(email,role){
    let r=await request("auth/register",{name:role,email,role:"student",password});
    assert.equal(r.status,201);
    if(role==="teacher"){
      await db.execute("UPDATE users SET role='teacher',approved=1 WHERE email=?",[email]);
      r=await request("auth/login",{email,role:"teacher",password});
      assert.equal(r.status,200);
    }
    const header=r.headers.get("set-cookie");
    assert.match(header,/HttpOnly/i);
    assert.match(header,/SameSite=strict/i);
    return header.split(";")[0];
  }
  const teacher=await account("teacher-security@example.org","teacher");
  const other=await account("other-security@example.org","teacher");
  const student=await account("student-security@example.org","student");
  const creds={email:"student-security@example.org",role:"teacher",password};
  // Claiming to be a teacher signs a student in as a student. The account decides, not the request.
  const claimed=await request("auth/login",creds);
  assert.equal((await claimed.json()).user.role,"student");
  const claimedCookie=claimed.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("auth/login",{...creds,role:"admin"})).status,403);
  assert.equal((await request("admin/accounts",undefined,claimedCookie)).status,403);

  const fixture={title:"Safe ' OR 1=1 -- text",subject:"Test",kind:"exam",durationMinutes:15,startTime:null,classId:null,
    questions:[{type:"mcq",questionText:"Choose one",points:1,options:["Yes","No"],correctOptionIndex:0}]};
  assert.equal((await request("exams",fixture,student)).status,403);
  assert.equal((await request("exams",fixture,claimedCookie)).status,403);
  const published=await request("exams",fixture,teacher);
  assert.equal(published.status,201);
  const {id}=await published.json();
  assert.equal((await request("exams/"+id,undefined,student)).status,403);
  assert.equal((await request("exams/"+id,{},other,"DELETE")).status,404);
  assert.equal((await request("exams/"+id,undefined,other)).status,404);
  assert.equal((await request("exams/"+encodeURIComponent("missing' OR 1=1 --"),undefined,teacher)).status,404);
  const attempt=await request("exams/"+id+"/start",{},student);
  assert.equal(attempt.status,200);
  const payload=await attempt.json();
  assert.ok(!Object.hasOwn(payload.questions[0],"correctOptionIndex"));
  assert.equal((await request("attempts/"+payload.id+"/save",{answers:{unknown:0}},student)).status,400);

  const title="<img src=x onerror=window.__irisSecurity=1>";
  assert.equal((await request("notices",{title,description:"Literal text"},teacher)).status,201);
  assert.ok((await (await request("notices",undefined,student)).json()).some(r=>r.title===title));

  const filename="test\r\nX-Injected: yes.txt";
  const note={title:"Download",description:"",classId:null,file:{filename,data:"data:text/plain;base64,SGVsbG8="}};
  assert.equal((await request("notes",{...note,file:{filename,data:"data:text/plain;base64,invalid!"}},teacher)).status,400);
  assert.equal((await request("notes",note,teacher)).status,201);
  const notes=await (await request("notes",undefined,student)).json();
  const stored=notes.find(r=>r.title==="Download");
  const file=await request("notes/"+stored.id+"/download",undefined,student);
  assert.equal(file.status,200);
  assert.equal(file.headers.get("x-injected"),null);
  assert.match(file.headers.get("content-disposition"),/%0D%0A/);
  assert.equal(await file.text(),"Hello");
  const tooLarge=await request("notices",{title:"Oversized",description:"x".repeat(1_050_000)},teacher);
  assert.equal(tooLarge.status,413);
  assert.equal((await request("auth/logout",{},student)).status,204);
  assert.equal((await request("auth/me",undefined,student)).status,401);
  console.log("Passed: anonymous access, cross-site/JSON guard, role checks, IDOR, input validation, SQL metacharacter handling, answer secrecy, header encoding, upload and session revocation.");
});
