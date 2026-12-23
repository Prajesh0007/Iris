import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { startTestServer, pythonExecutable } from "./test-server.mjs";

test("Teacher invitation, administrator approval, role isolation and session revocation", async (t) => {
  const { db, database } = await startTestServer(t, 3190);
  const base = "http://127.0.0.1:3190/api/";
  const password = randomUUID();
  const adminEmail = "operator@example.org";
  const teacherEmail = "educator@example.org";
  async function request(path, data, cookie = "") {
    return fetch(base + path, {
      method: data === undefined ? "GET" : "POST",
      headers: { cookie, "X-Iris": "1", "Content-Type": "application/json", Connection: "close" },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(10000),
    });
  }

  const setup = async () => (await (await request("auth/admin-setup")).json()).state;
  assert.equal(await setup(), "unconfigured", "a missing key must not look like finished setup");
  const signup = await request("auth/register", { name: "Operator", email: adminEmail, password, role: "student" });
  assert.equal(signup.status, 201);
  const studentCookie = signup.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("admin/accounts", undefined, studentCookie)).status, 403);
  execFileSync(pythonExecutable, ["role.py", "admin", adminEmail], { env: { ...process.env, DB_NAME: database } });
  assert.equal((await request("auth/me", undefined, studentCookie)).status, 401);
  const adminLogin = await request("auth/login", { email: adminEmail, password, role: "admin" });
  assert.equal(adminLogin.status, 200);
  assert.equal(await setup(), "complete");
  const elsewhere = await request("auth/login", { email: adminEmail, password, role: "student" });
  assert.equal(elsewhere.status, 403);
  assert.match((await elsewhere.json()).error, /Sign in at \/admin/);
  assert.equal((await request("auth/login", { email: adminEmail, password: "wrong password 1", role: "student" })).status, 401);
  const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("exams", undefined, adminCookie)).status, 403);
  assert.equal((await request("admin/accounts", undefined, adminCookie)).status, 200);

  const invitation = await request("admin/invitations", { email: teacherEmail }, adminCookie);
  assert.equal(invitation.status, 201);
  const { id, token } = await invitation.json();
  const [stored] = await db.execute("SELECT token_digest FROM teacher_invitations WHERE id=?", [id]);
  assert.equal(stored[0].token_digest, createHash("sha256").update(token).digest("hex"));
  const list = await (await request("admin/invitations", undefined, adminCookie)).json();
  assert.ok(!Object.hasOwn(list[0], "token_digest") && !Object.hasOwn(list[0], "token"));
  const registration = { token, email: teacherEmail, name: "Educator", password };
  assert.equal((await request("auth/teacher-invitation", { ...registration, email: "wrong@example.org" })).status, 400);
  const accepted = await request("auth/teacher-invitation", registration);
  assert.equal(accepted.status, 201);
  assert.deepEqual(await accepted.json(), { pending: true });
  assert.equal(accepted.headers.get("set-cookie"), null);
  assert.equal((await request("auth/teacher-invitation", registration)).status, 400);
  const credentials = { email: teacherEmail, password, role: "teacher" };
  assert.equal((await request("auth/login", credentials)).status, 403);
  const accounts = await (await request("admin/accounts", undefined, adminCookie)).json();
  const target = accounts.accounts.find((account) => account.email === teacherEmail);
  assert.equal(target.role, "teacher");
  assert.equal(Number(target.approved), 0);
  assert.equal((await request("admin/accounts/" + target.id, { action: "approve" }, adminCookie)).status, 204);
  const login = await request("auth/login", credentials);
  assert.equal(login.status, 200);
  const teacherCookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("exams", undefined, teacherCookie)).status, 200);
  assert.equal((await request("admin/accounts", undefined, teacherCookie)).status, 403);
  // Choosing the wrong tab still signs a teacher in, with a teacher's access and nothing more.
  const wrongTab = await request("auth/login", { ...credentials, role: "student" });
  assert.equal(wrongTab.status, 200);
  assert.equal((await wrongTab.json()).user.role, "teacher");
  assert.equal((await request("auth/login", { ...credentials, role: "admin" })).status, 403);
  assert.equal((await request("admin/accounts/" + target.id, { action: "suspend" }, adminCookie)).status, 204);
  assert.equal((await request("auth/me", undefined, teacherCookie)).status, 401);
  assert.equal((await request("auth/login", credentials)).status, 403);
  assert.equal((await request("admin/accounts/" + target.id, { action: "restore" }, adminCookie)).status, 204);
  assert.equal((await request("auth/login", credentials)).status, 200);

  const revoked = await (await request("admin/invitations", { email: "revoked@example.org" }, adminCookie)).json();
  assert.equal((await request(`admin/invitations/${revoked.id}/revoke`, {}, adminCookie)).status, 204);
  assert.equal((await request("auth/teacher-invitation", { ...registration, email: "revoked@example.org", token: revoked.token })).status, 400);
  const activity = await (await request("admin/audit", undefined, adminCookie)).json();
  assert.ok(activity.some((event) => event.action === "approve"));
  assert.ok(activity.some((event) => event.action === "suspend"));
});
