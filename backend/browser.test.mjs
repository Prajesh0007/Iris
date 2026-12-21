import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { startTestServer } from "./test-server.mjs";
import { createServer } from "../frontend/node_modules/vite/dist/node/index.js";

test("Student and teacher workflows in Chromium", async (t) => {
  const { database } = await startTestServer(t, 3199);
  process.env.BACKEND_URL = "http://127.0.0.1:3199";
  const vite = await createServer({
    root: "../frontend",
    server: { host: "127.0.0.1", port: 5184, strictPort: true },
    logLevel: "error",
  });
  t.after(() => vite.close());
  await vite.listen();
  const url = "http://127.0.0.1:5184";
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  });
  t.after(() => browser.close());
  const errors = [];
  function client(width) {
    return browser
      .newContext({ viewport: { width, height: 850 } })
      .then((context) => context.newPage())
      .then(async (page) => {
        page.setDefaultTimeout(8000);
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("dialog", (d) => d.accept());
        await page.goto(url);
        return {
          page,
          click: (name) =>
            page.getByRole("button", { name, exact: true }).click(),
          fill: (name, value) =>
            page.locator('[name="' + name + '"]').fill(value),
          see: (text) =>
            page.getByText(text, { exact: true }).first().waitFor(),
          async fit() {
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            );
            assert.equal(await page.getByRole("alert").count(), 0);
          },
        };
      });
  }
  const teacher = await client(1280),
    student = await client(320);
  const password = randomUUID();
  const email = "student@example.org";
  async function signup(c, address) {
    await c.click("New to Iris? Create a student account");
    await c.fill("name", address.split("@")[0]);
    await c.fill("email", address);
    await c.fill("password", password);
    await c.click("Create account");
    await c.see("No exams yet");
    await c.fit();
  }
  await signup(student, email);
  await signup(teacher, "staff@example.org");
  await teacher.click("Sign out");
  await teacher.see("Welcome back");
  execFileSync(
    ".venv/bin/python",
    ["role.py", "teacher", "staff@example.org"],
    { env: { ...process.env, DB_NAME: database } },
  );
  await teacher.page.locator(".switch button").last().click();
  await teacher.fill("email", "staff@example.org");
  await teacher.fill("password", password);
  await teacher.click("Sign in");
  const { click, fill, page } = teacher;
  async function save() {
    await click("Save");
    await page.locator("form").waitFor({ state: "detached" });
    await teacher.fit();
  }
  await click("Classes");
  await click("Add class");
  await fill("name", "Lab");
  await fill("students", email);
  await save();
  await click("Attendance");
  await click("Take attendance");
  await page.selectOption("[name=classId]", { label: "Lab" });
  await fill("date", "2026-01-01");
  await fill("period", "2");
  await page.check("[name=present]");
  await save();
  const future = new Date(Date.now() + 864000000).toISOString().slice(0, 16);
  const file = {
    name: "work.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Class exercise"),
  };
  for (const [name, action] of [
    ["Calendar", "Add event"],
    ["Notices", "Add notice"],
    ["Library", "Add resource"],
    ["Assignments", "Add assignment"],
  ]) {
    await click(name);
    await click(action);
    await fill("title", "Test " + name);
    await fill("description", "Read carefully");
    if (name === "Calendar") await fill("date", future);
    if (name === "Assignments") await fill("deadline", future);
    if (["Assignments", "Library"].includes(name)) {
      await page.selectOption("[name=classId]", { label: "Lab" });
      await page.setInputFiles("[name=file]", file);
    }
    await save();
    await teacher.see("Test " + name);
    await student.click(name);
    await student.see("Test " + name);
    await student.fit();
  }
  await student.page.setInputFiles("[name=file]", {
    ...file,
    name: "solution.txt",
  });
  await student.click("Submit work");
  await student.page.getByText(/solution.txt/).waitFor();
  await student.click("Attendance");
  await student.page.getByText(/Present/).waitFor();
  await student.fit();
  for (const kind of ["interview", "exam"]) {
    const exam = kind === "exam";
    const name = exam ? "Exams" : "Interviews";
    await click(name);
    await click("New " + kind);
    await fill("title", "Test " + kind);
    await fill("subject", "Algorithms");
    await page.selectOption("[name=classId]", { label: "Lab" });
    await fill("duration", "15");
    await fill("points0", "5");
    await fill("prompt0", "Question");
    if (exam) {
      for (let i = 0; i < 4; i++)
        await page.locator("[name=option0]").nth(i).fill(String(i));
      await page.locator("[name=correct0]").first().check();
    }
    await click("Publish " + kind);
    await teacher.see("Test " + kind);
    await student.click(name);
    await student.click("View details");
    await student.click("Start " + kind);
    if (exam) await student.page.locator("input[type=radio]").first().check();
    else await student.page.locator("textarea").fill("My explanation");
    await student.see("Saved");
    await student.fit();
    if (exam) {
      await student.page.reload();
      await student.click("Resume");
      await student.page
        .getByRole("dialog")
        .getByRole("button", { name: "Resume" })
        .click();
      assert.ok(
        await student.page.locator("input[type=radio]").first().isChecked(),
      );
    }
    await student.click("Submit " + kind);
    await student.see(exam ? "5 / 5" : "Pending review");
    await student.fit();
    if (!exam) {
      await click("Results");
      await page.getByText("Test interview", { exact: true }).click();
      await fill("0", "4");
      await fill("feedback", "Good explanation");
      await click("Publish feedback");
      await teacher.see("4 / 5");
      await student.click("Refresh");
      await student.see("4 / 5");
    }
  }
  const second = await student.page.context().newPage();
  await second.goto(url);
  await second.getByText("Test exam", { exact: true }).waitFor();
  await student.click("Sign out");
  await student.see("Welcome back");
  await second.getByText("Welcome back").waitFor({ timeout: 4000 });
  assert.deepEqual(errors, []);
});
