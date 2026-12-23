import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { apiClient, startTestServer } from "./test-server.mjs";

const port = 3182;

/** A mail server that keeps what it is sent. Python talks to it exactly as it would to a real one. */
async function mailbox(t) {
  const messages = [];
  const server = createServer((socket) => {
    let body = null, pending = "";
    socket.on("error", () => {});
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      pending += chunk;
      for (let end; (end = pending.indexOf("\r\n")) >= 0; pending = pending.slice(end + 2)) {
        const line = pending.slice(0, end);
        if (body !== null) {
          if (line !== ".") { body += line + "\n"; continue; }
          // Undo quoted-printable, as a mail app would.
          messages.push(body.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/g, (_, code) => String.fromCharCode(parseInt(code, 16))));
          body = null;
          socket.write("250 kept\r\n");
        } else if (line === "DATA" || line === "data") { body = ""; socket.write("354 go on\r\n"); }
        else if (/^quit/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return { messages, server, port: server.address().port };
}

test("Password links and invitations are emailed", async (t) => {
  const mail = await mailbox(t);
  const { db } = await startTestServer(t, port, "test", {
    prepare: (_, env) => Object.assign(env, { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(mail.port), SMTP_USER: "", MAIL_FROM: "iris@example.org", APP_URL: "https://iris.example.org/" }),
  });
  const password = randomUUID(), admin = apiClient(port), student = apiClient(port), visitor = apiClient(port);
  for (const [client, role] of [[admin, "admin"], [student, "student"]]) {
    const email = role + "@example.org";
    await client("auth/register", { name: role + " person", email, password, role: "student" }, 201);
    if (role === "admin") {
      await db.query("UPDATE users SET role='admin',approved=1 WHERE email=?", [email]);
      await client("auth/login", { email, password, role });
    }
  }
  assert.equal((await visitor("config")).email, true);

  await t.test("the answer never says whether an account exists, and only that person gets a link", async () => {
    await visitor("auth/forgot", { email: "nobody@example.org" }, 204);
    await visitor("auth/forgot", { email: "admin@example.org" }, 204);
    assert.equal(mail.messages.length, 0, "administrators and strangers get nothing");
    await visitor("auth/forgot", { email: "STUDENT@example.org" }, 204);
    assert.equal(mail.messages.length, 1);
    assert.match(mail.messages[0], /^To: student@example\.org$/m);
    const [, token] = mail.messages[0].match(/^https:\/\/iris\.example\.org\/#password-reset=([\w-]{43})$/m);
    const next = randomUUID();
    await visitor("auth/reset", { token, email: "student@example.org", password: next }, 204);
    await student("auth/me", undefined, 401);
    await student("auth/login", { email: "student@example.org", password: next, role: "student" });
    await visitor("auth/reset", { token, email: "student@example.org", password: randomUUID() }, 400);
  });

  await t.test("invitations are emailed, and still work by hand when the mail server is down", async () => {
    const sent = await admin("admin/invitations", { email: "teacher@example.org" }, 201);
    assert.equal(sent.emailed, true);
    assert.ok(mail.messages[1].includes("#teacher-invitation=" + sent.token));
    mail.server.close();
    const unsent = await admin("admin/invitations", { email: "second@example.org" }, 201);
    assert.equal(unsent.emailed, false);
    assert.equal(unsent.token.length, 43);
    await visitor("auth/forgot", { email: "student@example.org" }, 204);
  });

  await t.test("requests are limited and suspended people get no link", async () => {
    await db.query("UPDATE users SET suspended=1 WHERE email='student@example.org'");
    await db.query("DELETE FROM password_resets");
    await visitor("auth/forgot", { email: "student@example.org" }, 204);
    assert.equal((await db.query("SELECT COUNT(*) total FROM password_resets"))[0][0].total, 0);
    await visitor("auth/forgot", { email: "student@example.org" }, 429);
  });
});
