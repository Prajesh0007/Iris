export type Words = Record<string, string>;
type Pattern = { test: RegExp; value: string; numeric: boolean; literal: number; piece: string };

/** How many real words a text has besides its {} slots. */
const wordCount = (key: string) => key.replace(/\{\}|\(s\)/g, "").match(/[A-Za-z’']{2,}/g)?.length ?? 0;
/** Splits a text into the sentences that are translated one by one. */
export const sentences = (text: string) => text.split(/(?<=[.!?…”])\s+(?=\S)/);

/**
 * Turns a word list into a function that translates Iris's own texts.
 * In a list, {} stands for a number, name or date, and (s) for a plural ending. {1}, {2} in a translation change their order.
 */
export function translator(words: Words) {
  const exact = new Map<string, string>(), patterns: Pattern[] = [], known = new Map<string, string>();
  for (const [key, value] of Object.entries(words)) {
    if (!/\{\}|\(s\)/.test(key)) { exact.set(key, value); continue; }
    const source = key.replace(/[.*+?^$|[\]\\]/g, "\\$&").replace(/\(s\)|\(|\)/g, (part) => (part === "(s)" ? "s?" : "\\" + part)).replace(/\{\}/g, "(.+?)");
    patterns.push({ test: new RegExp("^" + source + "$", "s"), value, numeric: wordCount(key) < 2, literal: key.replace(/\{\}/g, "").length, piece: key.split(/\{\}|\(s\)/).sort((a, b) => b.length - a.length)[0] });
  }
  const stop = Object.values(words).some((value) => value.endsWith("।")) ? "।" : ".";
  // The most specific pattern wins.
  patterns.sort((a, b) => b.literal - a.literal);
  function whole(text: string, loose: boolean): string | undefined {
    const found = exact.get(text);
    if (found) return found;
    for (const { test, value, numeric, piece } of patterns) {
      // Cheap first look: most patterns never need their expression built or run.
      if (!text.includes(piece)) continue;
      const match = test.exec(text);
      // "{} to {}" would also fit ordinary writing, so short patterns only take numbers, dates and Iris's own words ("exam").
      if (!match || (numeric && !loose && match.slice(1).some((slot) => (!/\d/.test(slot) && !exact.has(slot)) || /, [A-Za-z]/.test(slot)))) continue;
      // A slot holds a name or a number, never the end of one sentence and the start of the next.
      if (match.slice(1).some((slot) => /[.!?]\s+\S/.test(slot))) continue;
      let next = 0;
      return value.replace(/\{(\d?)\}/g, (_, place) => { const slot = match[place ? Number(place) : ++next] ?? ""; return parts(slot, loose) ?? whole(slot[0]?.toUpperCase() + slot.slice(1), loose) ?? slot; });
    }
  }
  /** A list such as "30 minutes, 3 questions". */
  function parts(text: string, loose: boolean): string | undefined {
    const direct = whole(text, loose);
    if (direct !== undefined) return direct;
    // "New exam: Forces" is Iris's words and then somebody's title.
    const colon = text.indexOf(": "), lead = colon > 0 ? whole(text.slice(0, colon + 1), loose) ?? whole(text.slice(0, colon), loose)?.concat(":") : undefined;
    if (lead) return lead + " " + (parts(text.slice(colon + 2), loose) ?? text.slice(colon + 2));
    for (const [list, glue] of [[sentences(text), " "], [text.split(", "), ", "]] as const) {
      if (list.length < 2) continue;
      const said = list.map((part) => (glue === " " ? parts(part, loose) : whole(part, loose) ?? (part.endsWith(".") ? whole(part.slice(0, -1), loose)?.concat(stop) : undefined)));
      // One part may be somebody's own words, such as a subject. More than that, and it isn't Iris speaking.
      const own = list.filter((part, n) => said[n] === undefined && /[A-Za-z]{2}/.test(part) && !/[\d@]/.test(part)).length;
      if (said.some((part) => part !== undefined) && own < 2) return list.map((part, n) => said[n] ?? part).join(glue);
    }
  }
  return (text: string, loose = false): string => {
    const core = text.trim();
    if (core.length > 600 || !/[A-Za-z]{2}/.test(core)) return text;
    const id = (loose ? "1" : "0") + core;
    let said = known.get(id);
    if (said === undefined) {
      said = parts(core.replace(/\s+/g, " "), loose) ?? core;
      if (known.size > 4000) known.clear();
      known.set(id, said);
    }
    return said === core ? text : text.replace(core, () => said);
  };
}
