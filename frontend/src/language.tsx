import { useState } from "react";
import { Languages } from "lucide-react";
import { translator } from "./translate";

export const tongues = { en: "English", hi: "हिन्दी", ta: "தமிழ்", te: "తెలుగు" } as const;
export type Tongue = keyof typeof tongues;

export function storedLanguage(): Tongue {
  try { const value = localStorage.getItem("iris-language") as Tongue; return value in tongues ? value : "en"; } catch { return "en"; }
}

let speak: ((text: string, loose?: boolean) => string) | undefined;
/** Puts one of Iris's own texts in the chosen language. Page elements do this by themselves, see jsx/. */
export const t = (text: string, loose?: boolean) => (speak ? speak(text, loose) : text);
export const translating = () => Boolean(speak);
/** For dates. English follows the device, as before. */
export const locale = () => (speak ? document.documentElement.lang : undefined);

/** Finishes before the first page is drawn, so nothing changes language in front of anyone. */
export async function loadLanguage() {
  const tongue = storedLanguage();
  document.documentElement.lang = tongue;
  if (tongue === "en") return;
  const load = { hi: () => import("./locales/hi.json"), ta: () => import("./locales/ta.json"), te: () => import("./locales/te.json") }[tongue];
  // One more try, because a dropped connection would leave the whole visit in English.
  speak = translator((await load().catch(load)).default);
  const { confirm, prompt } = window;
  window.confirm = (text) => confirm.call(window, t(text ?? "", true));
  window.prompt = (text, value) => prompt.call(window, t(text ?? "", true), value);
}

/** In the corner of every page shown before signing in, or as a field in the account settings. */
export function LanguagePicker({ corner = false }: { corner?: boolean }) {
  const [tongue] = useState(storedLanguage);
  return (
    <label className={corner ? "language-corner" : undefined}>{corner ? <Languages aria-hidden="true" /> : "Language"}
      <select aria-label="Language" value={tongue} onChange={(event) => {
        try { localStorage.setItem("iris-language", event.target.value); } catch { /* Storage is blocked, so the choice can't be kept. */ }
        location.reload();
      }}>{Object.entries(tongues).map(([code, name]) => <option key={code} value={code} lang={code}>{name}</option>)}</select>
      {!corner && <small>Changes Iris’s menus and buttons. What people write stays in their own language.</small>}
    </label>
  );
}
