import { useState } from "react";

export const tongues = { en: "English", hi: "हिन्दी", ta: "தமிழ்", te: "తెలుగు" } as const;
export type Tongue = keyof typeof tongues;
type Words = Record<string, string>;

export function storedLanguage(): Tongue {
  try { const value = localStorage.getItem("iris-language") as Tongue; return value in tongues ? value : "en"; } catch { return "en"; }
}

const SKIP = "textarea, pre, code, script, style, [contenteditable], .coding";
const NAMES = ["placeholder", "aria-label", "title"];

/**
 * Puts Iris's own words in another language as they reach the page, by looking up each whole piece of text.
 * shortcut: text with a number or a name in the middle stays English, and so does anything not in the word list.
 * If translation becomes central to Iris, move the texts out of the components and into keys.
 */
export async function applyLanguage(tongue = storedLanguage()) {
  document.documentElement.lang = tongue;
  if (tongue === "en") return;
  const words: Words = (await ({ hi: () => import("./locales/hi.json"), ta: () => import("./locales/ta.json"), te: () => import("./locales/te.json") })[tongue]()).default;
  const own = (map: Words, key: string) => (Object.hasOwn(map, key) ? map[key] : undefined);
  function say(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue!, found = own(words, text.trim());
      if (found && !node.parentElement?.closest(SKIP)) node.nodeValue = text.replace(text.trim(), () => found);
    } else if (node instanceof Element) {
      for (const name of NAMES) { const found = own(words, node.getAttribute(name) ?? ""); if (found) node.setAttribute(name, found); }
      if (!node.matches("textarea, pre, code, script, style")) node.childNodes.forEach(say);
    }
  }
  say(document.body);
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "childList") change.addedNodes.forEach(say);
      else say(change.target);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: NAMES });
}

export function LanguagePicker() {
  const [tongue] = useState(storedLanguage);
  return (
    <label>Language
      <select value={tongue} onChange={(event) => {
        try { localStorage.setItem("iris-language", event.target.value); } catch { /* Storage is blocked, so the choice can't be kept. */ }
        location.reload();
      }}>{Object.entries(tongues).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}</select>
      <small>Changes Iris’s menus and buttons. What people write stays in their own language.</small>
    </label>
  );
}
