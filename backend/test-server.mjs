import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import "dotenv/config";

export async function startTestServer(t, port, mode = "test") {
  const database = "iris_test_" + randomUUID().replaceAll("-", "");
  const db = await mysql.createConnection({
    socketPath: process.env.DB_SOCKET,
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    port: Number(process.env.DB_PORT) || 3306,
    password: process.env.DB_PASSWORD,
  });
  await db.query(
    "CREATE DATABASE " +
      database +
      " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
  );
  await db.query("USE " + database);
  const server = spawn(".venv/bin/python", ["server.py"], {
    env: {
      ...process.env,
      DB_NAME: database,
      NODE_ENV: mode,
      REQUIRE_STUDENT_APPROVAL: "false",
      PORT: String(port),
    },
    stdio: ["ignore", "inherit", "pipe"],
  });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill();
      await once(server, "exit");
    }
    await db.query("DROP DATABASE " + database);
    await db.end();
  });
  const startup = await Promise.race([
    new Promise((resolve) =>
      server.stderr.on("data", (data) => {
        process.stderr.write(data);
        if (String(data).includes("Uvicorn running")) resolve(data);
      }),
    ),
    once(server, "exit"),
    sleep(10000, null, { ref: false }),
  ]);
  assert.match(String(startup), /Uvicorn running/);
  return { db, database };
}
