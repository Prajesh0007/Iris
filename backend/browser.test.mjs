import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { startTestServer, pythonExecutable } from "./test-server.mjs";
import { createServer, preview } from "../frontend/node_modules/vite/dist/node/index.js";

test("Student and teacher workflows in Chromium", async (t) => {
  const { database } = await startTestServer(t, 3199);
  process.env.BACKEND_URL = "http://127.0.0.1:3199";
  const productionBundle = process.env.IRIS_TEST_BUILD === "1";
  const settings = { host: "127.0.0.1", port: 5184, strictPort: true };
  let vite;
  if (productionBundle) {
    const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
    const headers = Object.fromEntries(config.services.frontend.headers[0].headers.map(({key,value}) => [key,value]));
    vite = await preview({
      root: "../frontend",
      preview: { ...settings, headers },
      logLevel: "error",
    });
    t.after(() => vite.close());
  } else {
    vite = await createServer({
      root: "../frontend",
      server: settings,
      logLevel: "error",
    });
    t.after(() => vite.close());
    await vite.listen();
  }
  const url = "http://127.0.0.1:5184";
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  });
  t.after(() => browser.close());
  const errors = [];
  function client(width) {
    return browser
      .newContext({ viewport: { width, height: 850 }, reducedMotion: "reduce" })
      .then((context) => context.newPage())
      .then(async (page) => {
        page.setDefaultTimeout(15000);
        page.on("console", (message) => {
          if (message.type() === "error" && /Content Security Policy/i.test(message.text())) errors.push(message.text());
        });
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("dialog", (d) => d.accept());
        const response = await page.goto(url);
        assert.equal(response.status(), 200);
        if (productionBundle) {
          const headers = response.headers();
          assert.match(headers["content-security-policy"], /font-src 'self'/);
          assert.equal(headers["x-frame-options"], "DENY");
          assert.equal(headers["cross-origin-opener-policy"], "same-origin-allow-popups");
        }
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
    await c.page
      .getByRole("heading", { name: "Overview", exact: true })
      .waitFor();
    await c.click("Exams");
    await c.see("No exams yet");
    await c.fit();
  }
  await signup(student, email);
  await signup(teacher, "staff@example.org");
  await teacher.click("Sign out");
  await teacher.see("Welcome back");
  execFileSync(
    pythonExecutable,
    ["role.py", "teacher", "staff@example.org"],
    { env: { ...process.env, DB_NAME: database } },
  );
  await teacher.page.getByRole("button", { name: "teacher", exact: true }).click();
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
      await click("Add question");
      const question2 = page.locator(".author-question").nth(1);
      await question2.locator("select").first().selectOption("exact");
      await fill("prompt1", "Name the styling language.");
      await question2.getByLabel("Accepted answer").fill("CSS");
      await click("Add question");
      const question3 = page.locator(".author-question").nth(2);
      await question3.locator("select").first().selectOption("multiple");
      await fill("prompt2", "Choose the two image formats.");
      for (const [i, choice] of ["PNG", "JPEG", "CSS", "HTML"].entries()) {
        await page.locator("[name=option2]").nth(i).fill(choice);
      }
      await page.locator("[name=correct2]").nth(0).check();
      await page.locator("[name=correct2]").nth(1).check();
      await question3.getByLabel("Scoring").selectOption("partial");
      await click("Save draft");
      await page
        .locator("article")
        .filter({ hasText: "Test exam" })
        .getByText("Draft", { exact: true })
        .waitFor();
      await click("Manage");
      await click("Edit assessment");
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
      const autosave = "**/api/attempts/*/save";
      await student.page.route(autosave, (route) =>
        route.fulfill({
          status: 503,
          json: { error: "Simulated interrupted autosave" },
        }),
      );
      await student.click("Next");
      await student.page.getByLabel("Short answer").fill("css");
      await student.click("Next");
      await student.page
        .getByRole("checkbox", { name: "PNG", exact: true })
        .check();
      await student.click("Mark for review");
      await student.see("Not saved to Iris");
      await student.page.unroute(autosave);
      await student.page.reload();
      await student.click("Exams");
      await student.click("Resume");
      await student.page
        .getByRole("dialog")
        .getByRole("button", { name: "Resume" })
        .click();
      assert.ok(
        await student.page.locator("input[type=radio]").first().isChecked(),
      );
      await student.page
        .getByRole("button", {
          name: "Question 3, answered, marked for review",
        })
        .click();
      assert.ok(
        await student.page
          .getByRole("checkbox", { name: "PNG", exact: true })
          .isChecked(),
      );
      await student.click("Back");
      assert.equal(
        await student.page.getByLabel("Short answer").inputValue(),
        "css",
      );
      await student.see("Saved");
    }
    await student.click("Submit " + kind);
    await student.see(exam ? "12 / 15" : "Pending review");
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
  const sessionEndpoint = "**/api/auth/me";
  await second.route(sessionEndpoint, (route) =>
    route.fulfill({
      status: 503,
      json: { error: "Simulated session check failure" },
    }),
  );
  await second.goto(url);
  await second
    .getByRole("alert")
    .getByText("Simulated session check failure")
    .waitFor();
  assert.equal(
    await second.getByText("Welcome back", { exact: true }).count(),
    0,
  );
  await second.unroute(sessionEndpoint);
  await second.getByRole("button", { name: "Retry connection" }).click();
  await second.getByText("Test exam", { exact: true }).waitFor();
  await student.click("Sign out");
  await student.see("Welcome back");
  await second.getByText("Welcome back").waitFor({ timeout: 4000 });
  assert.deepEqual(errors, []);
});
