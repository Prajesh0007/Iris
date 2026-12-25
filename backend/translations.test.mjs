import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { texts } from "../frontend/scripts/texts.mjs";
import { translator } from "../frontend/src/translate.ts";

const words = (code) => JSON.parse(readFileSync(new URL(`../frontend/src/locales/${code}.json`, import.meta.url), "utf8"));
// Names of products, file types and spreadsheet headings stay as they are.
const SAME = /\b(Iris|Google|Authenticator|Microsoft|2FAS|CSV|PDF|JPEG|PNG|MB|UTC|HTTPS|API|Excel|Sheets|Meet|Zoom|Teams|Python|Java|Brave|Chrome|Edge|Safari|Use Google services for push messaging|settings\/privacy|brave|Share|Install|Add to Home [Ss]creen|Ctrl K|Main|class|Name|Email|Role|Question|Correct|student|teacher|admin|frac)\b|\b[A-D]\b/g;

for (const code of ["hi", "ta", "te"])
  test("Every text is translated: " + code, () => {
    const say = translator(words(code));
    const left = texts.map(({ text, where }) => {
      const shown = text.replace(/\{\}/g, "7").replace(/\(s\)/g, "s");
      const english = say(shown, true).replace(SAME, "").match(/[A-Za-z]{2,}/g);
      return english && `${where}: ${text}  (still has ${english.join(" ")})`;
    }).filter(Boolean);
    assert.deepEqual(left, [], `Add these to frontend/src/locales/${code}.json`);
  });

test("Slots change order, plurals and lists work, and people's own words are left alone", () => {
  const say = translator({ "{} of {} answered": "{2} में से {1} के उत्तर दिए", "{} question(s)": "{} प्रश्न", "{} to {}": "{} से {}", "Due {}, in {}.": "{1} तक, {2} बाकी।", "{} days": "{} दिन", "Submitted.": "जमा।", "Edit {}": "{} बदलें", exam: "परीक्षा", "{} late": "{} देर से", "exams {}%": "परीक्षाएँ {}%", "work {}%": "काम {}%", "{} by {}": "{2} का {1}", "Seen by {}": "{} ने देखा" });
  assert.equal(say("3 of 10 answered"), "10 में से 3 के उत्तर दिए");
  assert.equal(say("1 question"), "1 प्रश्न");
  assert.equal(say(" 4 questions "), " 4 प्रश्न ");
  assert.equal(say("Due 5 May, in 3 days."), "5 May तक, 3 दिन बाकी।");
  assert.equal(say("Ann, ann@example.org. Submitted."), "Ann, ann@example.org. जमा।");
  assert.equal(say("09:00 to 10:00"), "09:00 से 10:00");
  for (const own of ["Welcome to school", "Edit the poem", "A poem about rain. It has two parts.", "x".repeat(700)]) assert.equal(say(own), own);
  assert.equal(say("Seen by 7", true), "7 ने देखा");
  assert.equal(say("exams 60%, work 40%, 2 late."), "परीक्षाएँ 60%, काम 40%, 2 देर से।");
  assert.equal(say("Edit exam"), "परीक्षा बदलें");
  assert.equal(say("Edit Physics", true), "Physics बदलें");
});
