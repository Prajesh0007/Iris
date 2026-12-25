import { Fragment } from "react";
import type { ElementType } from "react";
import { t, translating } from "../language";

const NAMES = ["placeholder", "aria-label", "title", "alt"];
// What people type or code is never touched.
const SKIP = new Set(["textarea", "pre", "code", "script", "style"]);

/** Translates the text a page element was given. "3", " of ", "10" are joined first, because word order differs between languages. */
export function translated(type: ElementType, props: any) {
  if (!translating() || (typeof type !== "string" && type !== Fragment) || props?.translate === "no") return props;
  const next = { ...props };
  for (const name of NAMES) if (typeof props[name] === "string") next[name] = t(props[name], true);
  if (SKIP.has(type as string)) return next;
  const { children } = props;
  if (typeof children === "string") next.children = t(children);
  if (!Array.isArray(children)) return next;
  const list = [...children];
  const plain = (child: unknown) => typeof child === "string" || typeof child === "number";
  const nothing = (child: unknown) => child == null || typeof child === "boolean";
  for (let from = 0; from < list.length; from++) {
    if (!plain(list[from])) continue;
    let to = from;
    while (to + 1 < list.length && (plain(list[to + 1]) || nothing(list[to + 1]))) to++;
    const text = list.slice(from, to + 1).filter(plain).join(""), said = t(text);
    // Every child keeps its place, or React would rebuild the fields after it.
    if (said !== text) for (let n = from; n <= to; n++) list[n] = n === from ? said : null;
    from = to;
  }
  next.children = list;
  return next;
}
