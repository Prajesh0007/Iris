import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import "dotenv/config";

export const pythonExecutable = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";

/** Cookie-aware client. Each call asserts the status and returns the decoded body. */
export function apiClient(port) {
  let cookie = "";
  return async (path, data, status = 200, method = data === undefined ? "GET" : "POST") => {
    const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
      method,
      body: JSON.stringify(data),
      // Python helpers can block this process longer than the server keeps
      // idle connections open, so never reuse one.
      headers: { cookie, "X-Iris": "1", "Content-Type": "application/json", Connection: "close" },
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    assert.equal(response.status, status, `${method} ${path}: ${text.slice(0, 200)}`);
    if (response.headers.has("set-cookie") && status !== 204)
      cookie = response.headers.get("set-cookie").split(";")[0];
    return response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text;
  };
}

export async function startTestServer(t, port, mode = "test", options = {}) {
  const host = process.env.DB_HOST || "localhost";
  assert.ok(
    process.env.DB_SOCKET || ["localhost", "127.0.0.1", "::1"].includes(host.toLowerCase()),
    "Destructive integration tests require a local MySQL server or local socket.",
  );
  const database = "iris_test_" + randomUUID().replaceAll("-", "");
  const db = await mysql.createConnection({
    socketPath: process.env.DB_SOCKET,
    host,
    user: process.env.DB_USER,
    port: Number(process.env.DB_PORT) || 3306,
    password: process.env.DB_PASSWORD,
  });
  let created = false;
  let server;
  t.after(async () => {
    try {
      if (server && server.exitCode === null && server.signalCode === null) {
        const exited = once(server, "exit");
        server.kill();
        await exited;
      }
    } finally {
      if (created) await db.query("DROP DATABASE " + database);
      await db.end();
    }
  });
  await db.query(
    "CREATE DATABASE " +
      database +
      " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
  );
  created = true;
  await db.query("USE " + database);
  const env = {
    ...process.env,
    DB_NAME: database,
    NODE_ENV: mode,
    REQUIRE_STUDENT_APPROVAL: "false",
    VERCEL: options.serverless ? "1" : "",
    CRON_SECRET: options.cronSecret ?? "",
    PORT: String(port),
  };
  if (options.prepare) await options.prepare(db, env);
  if (options.serverless) {
    execFileSync(pythonExecutable, ["-c", "from db import migrate; migrate()"], { env });
  }
  server = spawn(pythonExecutable, ["server.py"], {
    env,
    stdio: ["ignore", "inherit", "pipe"],
  });
  let logs = "";
  const startup = await Promise.race([
    new Promise((resolve, reject) => {
      server.on("error", reject);
      server.stderr.on("data", (chunk) => {
        const data = String(chunk);
        process.stderr.write(data);
        logs = (logs + data).slice(-2000);
        if (logs.includes("Uvicorn running")) resolve("Uvicorn running");
      });
    }),
    once(server, "exit"),
    sleep(60000, null, { ref: false }),
  ]);
  assert.match(String(startup), /Uvicorn running/);
  return { db, database };
}
