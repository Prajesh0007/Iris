import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { startTestServer, pythonExecutable } from "./test-server.mjs";
import { createServer, preview } from "../frontend/node_modules/vite/dist/node/index.js";

// What the page says, so a failure explains itself.
const situation = (page) => page.evaluate(() => JSON.stringify({
  page: document.title + " " + location.pathname + location.hash,
  headings: [...document.querySelectorAll("h1, h2")].map((el) => el.textContent).slice(0, 4),
  messages: [...document.querySelectorAll("[role=alert], [role=status]")].map((el) => el.textContent),
  invalid: [...document.querySelectorAll("body :invalid[name]")].map((el) => el.name + ": " + el.validationMessage),
}));

test("Student and teacher workflows in Chromium", async (t) => {
  const { database } = await startTestServer(t, 3199);
  process.env.BACKEND_URL = "http://127.0.0.1:3199";
  const productionBundle = process.env.IRIS_TEST_BUILD === "1";
  const settings = { host: "127.0.0.1", port: 5184, strictPort: true };
  let vite;
  if (productionBundle) {
    // The preview applies the deployment's own header rules, from vercel.json.
    vite = await preview({
      root: "../frontend",
      preview: settings,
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
        // Vite prepares its dependencies on the first visit, which can take a while.
        const response = await page.goto(url, { timeout: 60000 });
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
          // On a phone, the less used pages and Sign out wait behind "More".
          async open(name) {
            const link = page.locator("aside").getByRole("button", { name, exact: true });
            if (!(await link.isVisible())) await page.getByRole("button", { name: "More", exact: true }).click();
            await link.click();
          },
          fill: (name, value) =>
            page.locator('body [name="' + name + '"]').fill(value),
          see: (text) =>
            page.getByText(text, { exact: true }).first().waitFor()
              .catch(async () => assert.fail("Expected \"" + text + "\" on " + (await situation(page)))),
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
  // Without a mail server, people are sent to their administrator. With one, Iris emails the link.
  const forgetful = await client(320);
  await forgetful.page.getByText("Forgot your password?").click();
  await forgetful.page.getByText("Ask your Iris administrator for a password link.", { exact: false }).waitFor();
  await forgetful.page.route("**/api/config", (route) => route.fulfill({ json: { maxUploadBytes: 1, email: true } }));
  await forgetful.page.route("**/api/auth/forgot", (route) => route.fulfill({ status: 204 }));
  await forgetful.page.reload();
  await forgetful.page.getByText("Forgot your password?").click();
  await forgetful.fill("email", "someone@example.org");
  await forgetful.click("Email me a link");
  await forgetful.page.getByText("If someone@example.org has an Iris account, a link is on its way.", { exact: false }).waitFor();
  await forgetful.fit();
  await forgetful.page.close();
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
    await c.open("Exams");
    await c.see("No exams yet");
    await c.fit();
    // Back returns to the page shown after signing in, whose address names no page.
    await c.page.goBack();
    await c.page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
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
    await page.locator("form").waitFor({ state: "detached" })
      .catch(async () => assert.fail("The form stayed open on " + (await situation(page))));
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
  await page.getByRole("radio", { name: "Late", exact: true }).check();
  await save();
  // Opening the same period again starts from the saved roll.
  await click("Take attendance");
  await fill("date", "2026-01-01");
  await fill("period", "2");
  await teacher.see("This period already has a roll. Saving replaces it.");
  assert.ok(await page.getByRole("radio", { name: "Late", exact: true }).isChecked());
  await page.getByRole("radio", { name: "Present", exact: true }).check();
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
    if (name === "Notices") await page.selectOption("[name=classId]", { label: "All students" });
    if (["Assignments", "Library"].includes(name)) {
      await page.selectOption("[name=classId]", { label: "Lab" });
      await page.setInputFiles("[name=file]", file);
    }
    await save();
    await teacher.see("Test " + name);
    await student.open(name);
    await student.see("Test " + name);
    await student.fit();
  }
  await student.page.setInputFiles("[name=file]", {
    ...file,
    name: "solution.txt",
  });
  await student.click("Submit work");
  await student.page.getByText(/solution.txt/).waitFor();
  await click("Assignments");
  await click("Refresh");
  await fill("score", "8");
  await fill("feedback", "Clear working");
  await click("Save grade");
  await teacher.see("8 / 10");
  await student.click("Refresh");
  await student.see("8 / 10");
  await student.see("Clear working");
  await student.open("Attendance");
  // The calendar has one marked day, already open, and says what it means without relying on colour.
  await student.page.getByRole("button", { name: /January 1, 2026: 1 present/ }).click();
  await student.page.locator(".periods li").getByText("Lab", { exact: true }).waitFor();
  await student.page.getByRole("img", { name: "Overall attendance 100%" }).waitFor();
  await student.fit();
  await click("Attendance");
  await page.locator(".sheet").getByText("Present", { exact: true }).waitFor();
  await page.locator("td").getByRole("button", { name: /student/ }).click();
  await page.getByRole("dialog").getByText("Period 2").waitFor();
  await click("Close");
  for (const kind of ["interview", "exam"]) {
    const exam = kind === "exam";
    const name = exam ? "Exams" : "Interviews";
    await click(name);
    await click("New " + kind);
    if (!exam) await page.getByRole("button", { name: /^Written interview/ }).click();
    await fill("title", "Test " + kind);
    await fill("subject", "Algorithms");
    await page.selectOption("[name=classId]", { label: "Lab" });
    await fill("duration", "15");
    await fill("points0", "5");
    await fill("prompt0", "Question");
    if (exam) {
      await fill("code", "Room 12");
      await page.check("[name=focus]");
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
        .locator(".exam-card")
        .filter({ hasText: "Test exam" })
        .getByText("Draft", { exact: true })
        .waitFor();
      await click("Manage");
      await click("Edit assessment");
    }
    await click("Publish " + kind);
    await teacher.see("Test " + kind);
    await student.open(name);
    await student.click("View details");
    if (exam) {
      const begin = student.page.getByRole("button", { name: "Start exam", exact: true });
      await student.see("Your teacher can see how often you leave this page and for how long.");
      assert.ok(await begin.isDisabled(), "an exam with a code needs the code first");
      await student.fill("accessCode", "Room 13");
      await begin.click();
      await student.page.getByRole("dialog").getByRole("alert").waitFor();
      await student.fill("accessCode", "Room 12");
    }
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
      await student.open("Exams");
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
    await student.page.getByRole("button", { name: "Submit " + kind, exact: true }).click({ delay: 1700 });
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
  // A coding exam: written with a hidden test, solved in the compiler, then marked by running every test.
  await click("Exams");
  await click("New exam");
  await fill("title", "Practical");
  await fill("subject", "Python");
  await page.selectOption("[name=classId]", { label: "Lab" });
  await page.locator(".author-question select").first().selectOption("coding");
  await fill("prompt0", "Double the number.");
  for (const [n, input, output] of [[1, "2", "4"], [2, "-3", "-6"]]) {
    await click("Add test");
    await page.getByLabel("Input " + n, { exact: true }).fill(input);
    await page.getByLabel("Expected output " + n, { exact: true }).fill(output);
  }
  assert.ok(await page.getByRole("checkbox", { name: "Hidden" }).nth(1).isChecked(), "later tests start hidden");
  await page.getByText("Record when students leave the page").click();
  await click("Publish exam");
  await teacher.see("Practical");
  await student.open("Exams");
  await student.page.locator(".exam-card", { hasText: "Practical" }).getByRole("button").click();
  await student.click("Start exam");
  await student.page.getByLabel("Your code").fill("print(abs(int(input())) * 2)");
  await student.click("Check 1 sample test");
  await student.page.getByText("1 of 1 tests passed").waitFor({ timeout: 60000 });
  await student.see("Saved");
  await student.fit();
  // Leaving is reported while the student is still away, and coming back adds the time.
  const look = (hidden) => student.page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  for (const [hidden, returned] of [[true, undefined], [false, true]]) {
    const report = student.page.waitForRequest("**/departure");
    await look(hidden);
    assert.equal((await report).postDataJSON().returned, returned);
  }
  await student.page.getByRole("button", { name: "Submit exam", exact: true }).click({ delay: 1700 });
  await click("Results");
  await page.locator(".record", { hasText: "Practical" }).click();
  await click("Run all 2 tests");
  await page.getByText("1 of 2 tests passed").waitFor({ timeout: 60000 });
  assert.equal(await page.locator("[name='0']").inputValue(), "3", "marks start from the share of tests passed");
  await fill("feedback", "Check negative numbers");
  await click("Publish feedback");
  await student.open("Results");
  await student.page.locator(".record", { hasText: "Practical" }).click();
  await student.see("1 of 2 tests passed");

  // A live interview: both people in one room, with code typed by the student reaching the teacher.
  await click("Interviews");
  await click("New interview");
  await page.getByRole("button", { name: /^Live interview/ }).click();
  await fill("title", "Mock round");
  await fill("role", "Developer");
  await page.selectOption("[name=candidate]", email);
  await fill("startsAt", future);
  await page.selectOption("[name=language]", "cpp");
  await page.getByRole("textbox", { name: "Question 1", exact: true }).fill("Print a greeting");
  await click("Schedule interview");
  await click("Open room");
  await student.open("Interviews");
  await student.click("Open room");
  await click("Start interview");
  await student.see("Print a greeting");
  const arrives = (code) => page.waitForFunction((code) => document.querySelector(".code-editor textarea")?.value === code, code);
  const program = '#include <iostream>\nint main() { std::cout << "from C++" << 6 * 7; }';
  await student.page.getByLabel("Shared code").fill(program);
  await arrives(program);
  await student.click("Run");
  await student.page.getByText("from C++42").waitFor({ timeout: 90000 });
  // Typing survives a lost connection, and leaving the room sends the last words.
  await student.page.route("**/change", (route) => route.abort());
  await student.page.getByLabel("Shared code").fill("typed offline");
  await student.page.waitForTimeout(3000);
  assert.equal(await student.page.getByLabel("Shared code").inputValue(), "typed offline");
  await student.page.unroute("**/change");
  await arrives("typed offline");
  await student.page.getByLabel("Shared code").fill("last words");
  await student.page.locator(".session-bar").getByRole("button", { name: "Interviews" }).click();
  await arrives("last words");
  await student.click("Join now");
  await student.fit();
  for (const group of await page.locator(".segmented").all()) await group.getByText("4", { exact: true }).click();
  await fill("feedback", "Well explained");
  await click("End interview");
  await student.see("Well explained");

  // The class: a join code, its week, leave and a question.
  await teacher.open("Classes");
  await click("Share Lab");
  await click("Create a join code");
  const joinCode = await page.locator(".join-code").innerText();
  await click("Close");
  await student.open("Classes");
  await student.fill("code", joinCode);
  await student.click("Join class");
  await student.see("You are already in Lab.");
  await student.page.getByText("Questions and answers").click();
  await student.fill("body", "Which chapter is first?");
  await student.click("Send");
  await student.see("Which chapter is first?");
  await teacher.open("Timetable");
  await click("Edit timetable");
  await click("Add a time");
  await click("Save timetable");
  await teacher.see("09:00 to 09:45, period 1");
  await student.open("Timetable");
  await student.see("09:00 to 09:45, period 1");
  await student.fit();
  await student.open("Attendance");
  await student.click("Ask for leave");
  await student.page.getByLabel("First day").fill(new Date().toISOString().slice(0, 10));
  await student.fill("reason", "Dentist");
  await student.click("Send request");
  await student.see("Waiting");
  await student.fit();
  await teacher.open("Attendance");
  await click("Leave requests");
  await click("Approve leave for student");
  await teacher.see("No requests waiting");

  // A practice test made from a spreadsheet, and an essay marked against a guide.
  await teacher.open("Exams");
  async function newPaper(title) {
    await click("New exam");
    await fill("title", title);
    await fill("subject", "Maths");
    await page.selectOption("[name=classId]", { label: "Lab" });
  }
  await newPaper("Drill");
  await page.getByText("Make this a practice test").click();
  await click("Import from a spreadsheet");
  await page.getByLabel("Pasted cells").fill("Question\tCorrect\tOption A\tOption B\n2 + 2\tB\t3\t4\nBroken\tZ\t1\t2");
  await page.getByText("Row 3: “Correct” must name the right options, such as B or A, C.").waitFor();
  await click("Add to this paper");
  await click("Save to my bank");
  await teacher.see("Saved to your bank.");
  await click("Publish exam");
  // Right after creating it, and at any time later, a teacher can see what students get.
  await teacher.see("“Drill” is published.");
  await click("See what students get");
  await teacher.see("Question 1 of 1, 1 point");
  await page.getByRole("radio", { name: "3", exact: true }).check();
  await page.getByRole("switch", { name: /Show the right answers/ }).check();
  await teacher.see("B. 4");
  await teacher.fit();
  await page.locator(".paper-view").getByRole("button", { name: "Exams" }).click();
  await click("View test: Drill");
  await click("Whole paper");
  await page.locator(".paper-view").getByRole("button", { name: "Exams" }).click();
  await newPaper("Essay");
  await click("From my question bank");
  await page.getByRole("checkbox", { name: /2 \+ 2/ }).check();
  await click("Add 1 to this paper");
  await page.locator(".add-question").getByRole("button", { name: "Written", exact: true }).click();
  const essay = page.locator(".author-question").nth(1);
  await essay.getByLabel("Prompt").fill("Why is it 4?");
  await essay.getByText("Marking guide (optional)").click();
  await essay.getByRole("button", { name: "Add part" }).click();
  await essay.getByLabel("What earns the marks").fill("Method");
  await teacher.see("Every question is complete");
  // Looking at the paper never loses what has been typed.
  await click("View as a student");
  await page.getByRole("heading", { name: "Essay", exact: true }).waitFor();
  await click("Back to editing");
  assert.equal(await page.locator("[name=title]").inputValue(), "Essay");
  await teacher.fit();
  await click("Publish exam");
  await student.open("Exams");
  await student.page.locator(".exam-card", { hasText: "Drill" }).getByRole("button", { name: "Practise" }).click();
  await student.page.getByLabel("4", { exact: true }).check();
  await student.click("Check my answers");
  await student.see("1 of 1 points");
  await student.fit();
  await student.open("Exams");
  await student.see("Your best is 100%");
  await student.page.locator(".exam-card", { hasText: "Essay" }).getByRole("button").click();
  await student.click("Start exam");
  await student.page.getByRole("radio", { name: "4", exact: true }).check();
  await student.click("Next");
  await student.page.getByLabel("Your response").fill("Two pairs");
  await student.see("Saved");
  await student.page.getByRole("button", { name: "Submit exam", exact: true }).click({ delay: 1700 });
  await teacher.open("Results");
  await page.locator(".record", { hasText: "Essay" }).click();
  await page.getByLabel("Method, out of 5").fill("4");
  await fill("feedback", "Nearly");
  await click("Publish feedback");
  await teacher.see("5 / 6");
  // Another attempt keeps the first result, marked as replaced.
  await teacher.open("Exams");
  await page.locator(".exam-card", { hasText: "Essay" }).getByRole("button", { name: "Manage" }).click();
  await page.getByText("Extra time and second attempts").click();
  await page.locator(".allowance select").selectOption(email);
  await click("Allow another attempt");
  await teacher.see("Saved. The student has been told.");
  await click("Close");
  await teacher.open("Results");
  await teacher.see("Earlier attempt");
  await page.locator(".record", { hasText: "Essay" }).first().click();
  await click("View test");
  await page.getByRole("heading", { name: "2 + 2", exact: true }).waitFor();
  await click("Back to marking");
  // The overview: drag a card, move another with buttons, remove one, and find it all after a reload.
  await teacher.open("Overview");
  await teacher.see("Your tests");
  await click("Arrange");
  const card = (name) => page.locator(`[data-widget=${name}]`);
  const spot = async (name) => { await page.waitForTimeout(600); return card(name).boundingBox(); };
  const before = await spot("attention"), target = await spot("exams");
  await page.mouse.move(before.x + 60, before.y + 30);
  await page.mouse.down();
  await page.mouse.move(target.x + 60, target.y + 60, { steps: 8 });
  await page.locator(".board-slot").waitFor();
  await page.mouse.up();
  const after = await spot("attention");
  assert.ok(after.x < before.x - 200, "the dragged card moved left");
  const pushed = await spot("exams");
  assert.ok(pushed.x >= after.x + after.width || pushed.y >= after.y + after.height || pushed.y + pushed.height <= after.y, "nothing overlaps");
  await click("Arrange Students");
  await click("Remove: Students");
  await click("Arrange Average score");
  await click("Wider: Average score");
  await click("Attendance by class");
  await click("Save layout");
  await card("classes").waitFor();
  await page.reload();
  await card("classes").waitFor();
  assert.equal(await card("students").count(), 0);
  assert.ok(Math.abs((await spot("attention")).x - after.x) < 3, "the layout is kept");
  await teacher.fit();
  await teacher.open("Grades");
  await page.locator(".gradebook").waitFor();
  await teacher.fit();
  await page.locator(".gradebook tbody").getByRole("button", { name: /student/ }).click();
  await page.locator(".report-subject", { hasText: "Lab" }).waitFor();
  await click("Gradebook");
  await student.open("Grades");
  await student.page.locator(".report-subject", { hasText: "Lab" }).waitFor();
  await student.fit();
  await student.open("Interviews");

  await teacher.open("Exams");
  await page.locator(".exam-card", { hasText: "Test exam" }).getByRole("button", { name: "Manage" }).click();
  await click("Scores and questions");
  await teacher.see("How scores are spread");
  await teacher.see("Pass mark 60%");
  await teacher.fit();

  await student.open("Notebook");
  await student.click("New note");
  await student.fill("title", "What does CSS describe?");
  await student.fill("body", "How a page looks");
  await student.click("Save note");
  await student.see("What does CSS describe?");
  await student.fit();
  await student.click("Revise as cards");
  await student.click("Show answer");
  await student.page.getByRole("button", { name: "Show question", exact: true }).waitFor();
  await student.fit();
  // The browser's own back button moves between pages.
  await student.page.goBack();
  await student.page.getByRole("heading", { name: "Interviews", exact: true }).waitFor();
  await student.page.getByRole("button", { name: /^Notifications, \d+ unread$/ }).click();
  await student.click("Mark all as read");
  await student.page.getByRole("button", { name: "Notifications, none unread" }).waitFor();
  await student.click("See all notifications");
  await student.page.getByRole("heading", { name: "Notifications", exact: true }).first().waitFor();
  await student.fit();

  // Iris is light even on a device set to dark, unless the person asks for dark or for a match.
  const scheme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await scheme(), "light");
  await page.getByRole("button", { name: /^Account, / }).click();
  assert.equal(await page.getByRole("radio", { name: "Light", exact: true }).isChecked(), true);
  await page.getByRole("radio", { name: "Match device", exact: true }).check();
  assert.equal(await scheme(), "dark");
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await scheme(), "light");
  await page.getByRole("radio", { name: "Dark", exact: true }).check();
  await page.reload();
  await page.getByRole("heading", { name: "Account", exact: true }).waitFor();
  assert.equal(await scheme(), "dark");
  await teacher.fit();

  // An administrator turns a forgotten password into a one-time link.
  const administrator = await client(390);
  await administrator.click("New to Iris? Create a student account");
  await administrator.fill("name", "Operator");
  await administrator.fill("email", "operator@example.org");
  await administrator.fill("password", password);
  await administrator.click("Create account");
  await administrator.page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  execFileSync(pythonExecutable, ["role.py", "admin", "operator@example.org"], { env: { ...process.env, DB_NAME: database } });
  await administrator.page.goto(url + "/admin");
  await administrator.page.getByRole("heading", { name: "Administrator sign in" }).waitFor();
  await administrator.fill("email", "operator@example.org");
  await administrator.fill("password", password);
  await administrator.click("Sign in as administrator");
  await administrator.see("The database is up to date.");
  await administrator.fit();
  await administrator.click("Announcements");
  await administrator.fill("title", "Library opens late");
  await administrator.click("Send announcement");
  await administrator.see("Sent to 2 people.");
  await administrator.fit();
  await administrator.click("Accounts");
  await administrator.click("Create password link for staff");
  const link = await administrator.page.getByLabel("Private link").inputValue();
  await administrator.fit();
  const visitor = await client(390);
  await visitor.page.goto(link);
  await visitor.page.reload();
  await visitor.fill("email", "staff@example.org");
  const replacement = randomUUID();
  for (const field of await visitor.page.locator("input[type=password]").all()) await field.fill(replacement);
  await visitor.click("Change password");
  await visitor.click("Go to sign in");
  await visitor.click("teacher");
  await visitor.fill("email", "staff@example.org");
  await visitor.fill("password", replacement);
  await visitor.click("Sign in");
  await visitor.page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  await visitor.fit();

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

  // Two marked results put the score columns on the Overview, with a caption that must stay readable.
  const marked = "**/api/submissions";
  await second.route(marked, (route) =>
    route.fulfill({
      json: [82, 64].map((score, n) => ({ id: `mark-${n}`, title: `Paper ${n}`, status: "Graded", score, maximum: 100 })),
    }),
  );
  await second.reload();
  const caption = second.getByText("Your last 2 marked scores: 64%, 82%");
  await caption.waitFor();
  await second.locator(".welcome-object canvas").waitFor();
  for (const width of [1280, 390]) {
    await second.setViewportSize({ width, height: 850 });
    const [scene, words] = await Promise.all([second.locator(".welcome-object .iris-scene").boundingBox(), caption.boundingBox()]);
    assert.ok(words.y >= scene.y + scene.height - 1, `caption overlaps the scene at ${width}px`);
  }
  await second.unroute(marked);
  await student.open("Sign out");
  await student.see("Welcome back");
  await second.getByText("Welcome back").waitFor({ timeout: 4000 });
  assert.deepEqual(errors, []);
});
