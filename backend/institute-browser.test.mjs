import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { apiClient, startTestServer } from "./test-server.mjs";
import { createServer, preview } from "../frontend/node_modules/vite/dist/node/index.js";

const port = 3178, url = "http://127.0.0.1:5185";
const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F 24 Tf 40 330 Td (My lab report) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R/Size 6>>
%%EOF`);
function totp(secret, step) {
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(time).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
}

test("New exam, class, security and family screens in Chromium", async (t) => {
  const { db } = await startTestServer(t, port, "test", { prepare: (_, env) => { env.REQUIRE_ADMIN_TWO_STEP = "true"; } });
  process.env.BACKEND_URL = "http://127.0.0.1:" + port;
  const settings = { host: "127.0.0.1", port: 5185, strictPort: true };
  let vite;
  if (process.env.IRIS_TEST_BUILD === "1") vite = await preview({ root: "../frontend", preview: settings, logLevel: "error" });
  else { vite = await createServer({ root: "../frontend", server: settings, logLevel: "error" }); await vite.listen(); }
  t.after(() => vite.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  t.after(() => browser.close());

  const password = randomUUID(), calls = {};
  for (const [name, role] of [["teacher", "teacher"], ["ann", "student"], ["ben", "student"], ["admin", "admin"]]) {
    const client = calls[name] = apiClient(port), email = name + "@example.org";
    await client("auth/register", { name: name + " person", email, password, role: "student" }, 201);
    await db.execute("UPDATE users SET role=?,approved=1 WHERE email=?", [role, email]);
    await client("auth/login", { email, password, role: role === "admin" ? "admin" : "student" });
  }
  const { id: classId } = await calls.teacher("classes", { name: "Physics", students: ["ann@example.org", "ben@example.org"], term: "Autumn" }, 201);

  const errors = [];
  let adminSecret;
  const adminPassword = randomUUID();
  let shots = 0;
  async function visit(width, path = "/", reducedMotion = "reduce") {
    const page = await (await browser.newContext({ viewport: { width, height: 850 }, reducedMotion })).newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy/i.test(m.text())) errors.push(m.text()); });
    page.on("dialog", (d) => d.accept());
    await page.goto(url + path, { timeout: 60000 });
    const button = (name) => page.getByRole("button", { name, exact: true });
    return {
      page, button,
      click: (name) => button(name).click(),
      async open(name) {
        const link = page.locator("aside").getByRole("button", { name, exact: true });
        if (!(await link.isVisible())) await button("More").click();
        await link.click();
      },
      async see(text) {
        await page.getByText(text).first().waitFor().catch(async () => assert.fail(`Expected "${text}" on: ${(await page.locator("body").innerText()).slice(0, 900)}`));
      },
      async signIn(name) {
        await page.locator("[name=email]").fill(name + "@example.org");
        await page.locator("[name=password]").fill(password);
        await button(path === "/admin" ? "Sign in as administrator" : "Sign in").click();
      },
      /** Nothing wider than the screen, and a picture when someone wants to look. */
      async fits(name) {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(wide <= 0, `${name} is ${wide}px too wide`);
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${String(++shots).padStart(2, "0")}-${name}.png`, fullPage: true });
      },
    };
  }
  const teacher = await visit(1280), ann = await visit(390);
  await teacher.signIn("teacher");
  await ann.signIn("ann");
  await ann.page.getByRole("heading", { name: "Overview", exact: true }).waitFor();

  await t.test("a teacher writes a paper with a picture, a formula and the new question types", async () => {
    const { page, click, open, see } = teacher;
    await open("Exams");
    await click("New exam");
    await page.locator("[name=title]").fill("Forces");
    await page.locator("[name=subject]").fill("Physics");
    await page.locator("[name=classId]").selectOption(classId);
    const last = page.locator(".author-question").last();
    await last.getByLabel("Response type").selectOption("number");
    await last.getByLabel("Prompt").fill("What is $\\frac{F}{m}$ for a falling ball?");
    await last.locator(".question-preview .katex").waitFor();
    await last.getByLabel("Question picture").setInputFiles({ name: "ball.png", mimeType: "image/png", buffer: DOT });
    await last.getByAltText("The picture students see").waitFor();
    await last.getByLabel("Right answer", { exact: true }).fill("9.81");
    await last.getByLabel("Allowed margin", { exact: false }).fill("0.05");
    await click("Matching");
    await last.getByLabel("Prompt").fill("Match the units");
    for (const [n, left, right] of [[1, "Force", "newton"], [2, "Energy", "joule"], [3, "Power", "watt"]]) {
      await last.getByLabel("Left side " + n).fill(left);
      await last.getByLabel("Right side " + n).fill(right);
    }
    await click("Ordering");
    await last.getByLabel("Prompt").fill("Smallest first");
    for (const [n, text] of [[1, "mm"], [2, "cm"], [3, "km"]]) await last.getByLabel("Item " + n, { exact: true }).fill(text);
    await teacher.fits("builder");
    await click("View as a student");
    await click("Whole paper");
    await page.getByRole("switch", { name: "Show the right answers" }).check();
    await see("Force → newton, Energy → joule, Power → watt");
    await teacher.fits("student-view");
    await click("Back to editing");
    await click("Publish exam");
    await see("“Forces” is published.");
  });

  await t.test("a student answers it on a phone", async () => {
    const { page, click, open, see } = ann;
    await open("Exams");
    await click("View details");
    await click("Start exam");
    await page.locator("h2 .katex").waitFor();
    await page.getByAltText("Picture for this question").waitFor();
    await page.getByLabel("Your answer").fill("9.8");
    await ann.fits("number-question");
    await click("Next");
    for (const [left, right] of [["Force", "newton"], ["Energy", "joule"], ["Power", "watt"]]) await page.getByLabel(left).selectOption({ label: right });
    await ann.fits("matching-question");
    await click("Next");
    // Put them in the wrong order on purpose: km, cm, mm.
    for (const [text, place] of [["km", 0], ["cm", 1]]) {
      while ((await page.locator(".arrange li > span").allTextContents()).indexOf(text) > place) await click("Move up: " + text);
    }
    if (await page.getByRole("button", { name: "This order is right" }).count()) await click("This order is right");
    await ann.fits("ordering-question");
    await see("3 of 3 answered");
    // Letting go early changes nothing and says what to do.
    await click("Submit exam");
    await see("Hold to submit");
    await ann.button("Submit exam").click({ delay: 1700 });
    await see("10 / 15");
  });

  await t.test("the teacher corrects a wrong key and the student's mark follows", async () => {
    const { page, click, see } = teacher;
    await page.getByRole("button", { name: "Refresh" }).first().click();
    await click("Manage");
    await page.getByRole("button", { name: "Correct this answer" }).last().click();
    const dialog = page.getByRole("dialog", { name: "Correct the answer" });
    for (const [text, place] of [["km", 0], ["cm", 1]]) {
      while ((await dialog.locator(".arrange li > span").allTextContents()).indexOf(text) > place) await dialog.getByRole("button", { name: "Move up: " + text }).click();
    }
    await teacher.fits("correct-key");
    await click("Save and mark again");
    await see("1 paper marked again, 1 score changed.");
    await click("Close");
    await ann.page.getByRole("button", { name: "Refresh" }).click();
    await ann.see("15 / 15");
  });

  await t.test("a re-check is asked for and answered", async () => {
    await ann.page.locator("button.record").first().click();
    await ann.page.getByLabel("Do you think a mark is wrong?").fill("Is question 1 right?");
    await ann.click("Ask for a re-check");
    await ann.see("Your teacher has your question.");
    await ann.fits("recheck");
    await teacher.open("Results");
    await teacher.see("Re-check asked");
    await teacher.page.locator("button.record").first().click();
    await teacher.page.getByLabel("Your reply").fill("Yes, it is.");
    await teacher.click("Send reply");
    await teacher.page.locator("blockquote.reply").waitFor();
  });

  await t.test("students check in with the code on the screen", async () => {
    const { page, click, open } = teacher;
    await open("Attendance");
    await click("Take attendance");
    const shown = page.waitForResponse((r) => /\/checkins\/[^/]+$/.test(r.url()) && r.request().method() === "GET");
    await click("Students scan a code");
    const { code } = await (await shown).json();
    await page.getByRole("img", { name: "Check-in code for this class" }).waitFor();
    await teacher.fits("check-in");
    await ann.page.goto(url + "/#checkin=" + code);
    await ann.page.reload();
    await ann.see("You’re checked in");
    await ann.fits("checked-in");
    await ann.click("Continue to Iris");
    await teacher.see("1 checked in");
    await click("Close and fill in the roll");
    await page.locator("fieldset[aria-label='Attendance for ann person'] input[value=Present]:checked").waitFor({ state: "attached" });
    await click("Mark the rest absent");
    await click("Save");
    await page.getByRole("heading", { name: "Day by day" }).waitFor();
  });

  await t.test("a poll, and a class copied for a new semester", async () => {
    const { page, click, open, see } = teacher;
    await open("Classes");
    await click("New poll");
    await page.getByLabel("Question").fill("Clear so far?");
    await click("Start poll");
    await ann.open("Classes");
    await ann.see("Clear so far?");
    await ann.click("Yes");
    await ann.see("1, 100%");
    await ann.fits("poll");
    await click("Copy Physics to a new semester");
    await page.getByLabel("Class name").fill("Physics spring");
    await page.locator("dialog [name=term]").fill("Spring");
    await click("Create class");
    await see("Physics spring");
    await teacher.fits("classes");
  });

  await t.test("a teacher groups students and comments on a PDF", async () => {
    await calls.teacher("tasks", { title: "Lab report", classId, deadline: new Date(Date.now() + 864e5).toISOString(), file: null, kind: "project" }, 201);
    const { page, click, open, see } = teacher;
    await open("Assignments");
    await click("Project groups for Lab report");
    await click("Make random groups");
    await teacher.fits("groups");
    await click("Save groups");
    await ann.open("Assignments");
    await ann.see("One of you hands in for everyone.");
    await ann.page.locator("input[name=file]").setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: PDF });
    await ann.click("Submit work");
    await ann.page.getByRole("link", { name: "report.pdf" }).waitFor();
    await page.getByRole("button", { name: "Refresh" }).click();
    await click("Open and comment");
    const sheet = page.getByRole("img", { name: "Page 1" });
    await sheet.waitFor();
    // The page is drawn once its size is known and there is ink on it.
    await page.waitForFunction(() => { const c = document.querySelector(".sheet canvas"); return c?.style.aspectRatio && c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((v, n) => n % 4 === 0 && v < 100); });
    await sheet.click({ position: { x: 200, y: 160 } });
    await page.getByLabel("Comment on page 1").fill("Add a date here");
    await click("Add comment");
    await page.getByRole("button", { name: "Comment 1: Add a date here" }).waitFor();
    await teacher.fits("file-comments");
    await ann.page.getByRole("button", { name: "Refresh" }).click();
    await ann.click("See comments (1)");
    await ann.see("Add a date here");
    await ann.fits("file-comments-phone");
  });

  await t.test("two-step sign-in is turned on and then asked for", async () => {
    const { page, click, see } = teacher;
    await page.getByRole("button", { name: /^Account, / }).click();
    await click("Turn on two-step sign-in");
    await page.locator("dialog [name=password]").fill(password);
    await click("Continue");
    await page.getByRole("img", { name: "Code for your authenticator app" }).waitFor();
    await teacher.fits("two-step");
    await page.getByText("I can’t scan it").click();
    const secret = (await page.locator(".setup-key").textContent()).replace(/\s/g, "");
    const step = Math.floor(Date.now() / 30000);
    await page.locator("[name=code]").fill(totp(secret, step - 1));
    await click("Turn on");
    await see("Save your backup codes");
    assert.equal(await page.locator(".backup-codes li").count(), 8);
    await click("I’ve saved them");
    await teacher.fits("account");
    await click("Sign out");
    await teacher.signIn("teacher");
    await page.getByLabel("Code from your authenticator app").fill(totp(secret, step + 1));
    await click("Sign in");
    await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
  });

  await t.test("an administrator imports people and invites a parent, who sees only their child", async () => {
    const admin = await visit(1280, "/admin");
    await admin.signIn("admin");
    await admin.page.getByRole("heading", { name: "Security", exact: true }).waitFor();
    assert.equal(await admin.page.locator(".admin-sidebar nav button").count(), 1, "only Security opens before two-step sign-in is on");
    await admin.fits("admin-locked");
    await admin.click("Turn on two-step sign-in");
    await admin.page.locator("dialog [name=password]").fill(password);
    await admin.click("Continue");
    await admin.page.getByText("I can’t scan it").click();
    adminSecret = (await admin.page.locator(".setup-key").textContent()).replace(/\s/g, "");
    await admin.page.locator("[name=code]").fill(totp(adminSecret, Math.floor(Date.now() / 30000)));
    await admin.click("Turn on");
    await admin.see("Save your backup codes");
    await admin.click("I’ve saved them");
    await admin.page.locator("[name=current]").fill(password);
    for (const name of ["password", "repeat"]) await admin.page.locator(`form [name=${name}]`).fill(adminPassword);
    await admin.click("Change password");
    await admin.see("Password changed. Your other devices have been signed out.");
    await admin.see("Sessions end by themselves after 2 hours.");
    await admin.fits("admin-security");
    await admin.click("Announcements");
    // As if the screen had been left open for a while.
    await db.execute("UPDATE session_details SET created_at=DATE_SUB(created_at,INTERVAL 16 MINUTE)");
    await admin.page.locator("[name=title]").fill("Library opens late");
    await admin.click("Send announcement");
    await admin.see("Is it still you?");
    await admin.fits("admin-confirm");
    await admin.click("Cancel");
    await admin.see("Nothing was changed.");
    await admin.click("Send announcement");
    await admin.page.locator("dialog [name=password]").fill(adminPassword);
    await admin.click("Continue");
    await admin.page.getByText(/^Sent to \d+ people\.$/).waitFor();
    await admin.click("Accounts");
    await admin.click("Import people");
    await admin.page.getByLabel("Pasted cells").fill("Name\tEmail\tRole\nDee Dee\tdee@example.org\tStudent\nNo Mail\tnope\tStudent");
    await admin.see("1 person ready.");
    await admin.see("Row 3: “nope” isn’t an email address.");
    await admin.fits("import");
    await admin.click("Create accounts");
    await admin.see("1 account created.");
    await admin.page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await admin.page.getByLabel("Select Dee Dee").check();
    await admin.see("1 selected");
    await admin.click("Clear");
    await admin.click("Parents of ann person");
    await admin.page.getByLabel("Parent’s email").fill("mum@example.org");
    await admin.click("Invite parent");
    const link = await admin.page.getByLabel("Private link").inputValue();
    await admin.fits("accounts");
    const mum = await visit(390, new URL(link).pathname + new URL(link).hash);
    await mum.page.locator("[name=name]").fill("Mum");
    await mum.page.locator("[name=email]").fill("mum@example.org");
    await mum.page.locator("[name=password]").fill(randomUUID());
    await mum.click("Create parent account");
    await mum.page.getByRole("heading", { name: "ann person" }).waitFor();
    await mum.see("15 / 15, 100%");
    await mum.fits("parent");
    await mum.click("Account");
    await mum.see("Your data");
    await mum.fits("parent-account");
  });

  await t.test("deleting takes a full hold, by mouse or keyboard, and a theme spreads as a wave", async () => {
    const ben = await visit(1280, "/", "no-preference"), { page, see } = ben;
    const look = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/hold-${name}.png` }); };
    await calls.ben("notebook", { title: "Kept", body: "x" }, 201);
    await calls.ben("notebook", { title: "Gone", body: "x" }, 201);
    await ben.signIn("ben");
    await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
    await ben.open("Notebook");
    const remove = ben.button("Delete Gone");
    await remove.click();
    await see("Hold to delete");
    await remove.hover();
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up();
    assert.equal(await page.getByRole("heading", { name: "Gone" }).count(), 1, "letting go early keeps the note");
    await remove.click({ delay: 1250 });
    await page.getByRole("heading", { name: "Gone" }).waitFor({ state: "detached" });
    await ben.button("Delete Kept").focus();
    await page.keyboard.down("Enter");
    await page.waitForTimeout(1250);
    await page.keyboard.up("Enter");
    await page.getByRole("heading", { name: "Kept" }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: /^Account, / }).click();
    await page.getByRole("heading", { name: "Two-step sign-in" }).waitFor();
    await look("light");
    await page.getByRole("radio", { name: "Dark" }).check();
    assert.equal(await page.evaluate(() => "wave" in document.documentElement.dataset), true);
    await page.waitForTimeout(330);
    await look("wave");
    await page.waitForFunction(() => !("wave" in document.documentElement.dataset) && document.documentElement.dataset.theme === "dark");
    await look("dark");
  });

  await t.test("every page is in the chosen language, and what people wrote is not touched", async () => {
    // What this test typed in, and names that stay as they are.
    const own = /\S+@\S+|Forces|Physics|Spring|spring|Autumn|Lab report|Library opens late|(ann|ben|teacher|admin) person|, ann( person)?(?!@)|Mum|Dee Dee|report\.pdf|Group 1|Clear so far|Yes(, it is)?|\bNo\b|Is question 1 right|Add a date here|Match the units|Smallest first|falling ball|ABCD 2345|\$[^$]+\$|\d+ (Dec|Jan)|Iris|Google|CSV|PDF|UTC|English|Chrome|Windows|Linux|\bMB\b|Ctrl K|Install|Add to Home screen|\/admin/g;
    const english = (page) => page.evaluate((source) => {
      const found = new Set(), names = new RegExp(source, "g");
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const box = node.parentElement;
        if (box.closest("script, style, pre, code, .katex, textarea") || !box.getClientRects().length) continue;
        if (/[A-Za-z]{3,}/.test(node.nodeValue.replace(names, ""))) found.add(node.nodeValue.trim());
      }
      for (const field of document.querySelectorAll("[placeholder], [aria-label], [title]"))
        for (const name of ["placeholder", "aria-label", "title"]) if (/[A-Za-z]{3,}/.test((field.getAttribute(name) ?? "").replace(names, ""))) found.add(name + "=" + field.getAttribute(name));
      return [...found];
    }, own.source);
    const left = {};
    async function check(page, name) { await page.waitForTimeout(300); await page.waitForFunction(() => !document.querySelector(".loading")); await page.waitForLoadState("networkidle"); const found = await english(page); if (found.length) left[name] = found; }
    const places = ["overview", "exams", "interviews", "results", "grades", "assignments", "library", "notebook", "timetable", "calendar", "notices", "classes", "attendance", "notifications", "account"];
    const teacher2 = await visit(1280);
    await db.execute("DELETE t FROM two_step t JOIN users u ON u.id=t.user_id WHERE u.role<>'admin'");
    await teacher2.signIn("teacher");
    await teacher2.page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
    for (const [who, visitor, codes] of [["student", ann, ["hi", "ta", "te"]], ["teacher", teacher2, ["te", "ta"]]])
      for (const code of codes) {
        await visitor.page.evaluate((c) => localStorage.setItem("iris-language", c), code);
        for (const place of places) {
          await visitor.page.goto(url + "/#/" + place);
          if (place === "overview") await visitor.page.reload();
          await visitor.page.locator("h1").first().waitFor();
          await check(visitor.page, `${who} ${code} ${place}`);
          if (["overview", "exams", "assignments", "account"].includes(place)) await visitor.fits(`${who}-${code}-${place}`);
        }
        await visitor.page.goto(url + "/#/exams");
        await visitor.page.getByRole("heading", { name: "Forces" }).waitFor();
      }
    // The exam builder and the administrator pages hold most of the longer explanations.
    await teacher2.page.locator(".tools button.primary").first().click();
    await check(teacher2.page, "builder ta");
    const admin = await visit(1280, "/admin");
    await admin.page.evaluate(() => localStorage.setItem("iris-language", "hi"));
    await admin.page.reload();
    await check(admin.page, "admin sign-in hi");
    await admin.page.locator("[name=email]").fill("admin@example.org");
    await admin.page.locator("[name=password]").fill(adminPassword);
    await admin.page.locator("button.primary").click();
    await db.execute("UPDATE two_step SET last_step=0");
    await admin.page.locator("[name=code]").fill(totp(adminSecret, Math.floor(Date.now() / 30000)));
    await admin.page.locator("button.primary").click();
    const links = admin.page.locator(".admin-sidebar nav button");
    await links.first().waitFor();
    for (let n = 0; n < await links.count(); n++) { await links.nth(n).click(); await check(admin.page, "admin hi " + n); }
    // Signed in as a student or teacher, /admin shows a message and none of the administrator's tools.
    for (const person of [ann, teacher2]) {
      await person.page.goto(url + "/admin");
      await person.page.locator(".solo-page h1").waitFor();
      assert.equal(await person.page.locator(".admin-sidebar").count(), 0);
    }
    for (const done of [ann, teacher2, admin]) await done.page.close();
    const guest = await visit(390);
    for (const [path, code, name] of [["/", "ta", "landing"], ["/admin", "te", "admin-sign-in"], ["/admin/setup", "hi", "setup"]]) {
      await guest.page.goto(url + path);
      await guest.page.locator(".language-corner select").selectOption(code);
      await guest.page.waitForFunction((c) => document.documentElement.lang === c && document.querySelector("h1"), code);
      await check(guest.page, name + " " + code);
      await guest.fits(name + "-" + code);
    }
    assert.deepEqual(left, {});
  });

  assert.deepEqual(errors, []);
});
