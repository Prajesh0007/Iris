import { Fragment, useEffect, useState } from "react";

type Katex = typeof import("katex").default;
let loaded: Katex | undefined;
let loading: Promise<Katex> | undefined;
/** Loaded only when a page really shows a formula. */
const load = () => (loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([module]) => (loaded = module.default)));

// $x^2$ inside a line, $$x^2$$ on its own line. "$5 and $10" is money: a formula never starts or ends with a space, or has a digit right after it.
const FORMULA = /\$\$([\s\S]+?)\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g;
export const hasFormula = (text: string) => new RegExp(FORMULA).test(text);

/** Plain text in which formulas are drawn properly. */
export function Rich({ children }: { children: string }) {
  const formula = hasFormula(children);
  const [katex, set] = useState(() => loaded);
  useEffect(() => { if (formula && !katex) load().then((found) => set(() => found), () => {}); }, [formula, katex]);
  if (!formula || !katex) return <>{children}</>;
  const parts = [];
  let from = 0;
  for (const match of children.matchAll(FORMULA)) {
    const [all, block, inline] = match;
    parts.push(<Fragment key={from}>{children.slice(from, match.index)}</Fragment>);
    // KaTeX escapes everything it is given, and its links and pictures stay off by default.
    parts.push(<span key={"f" + match.index} className="formula" dangerouslySetInnerHTML={{ __html: katex.renderToString(block ?? inline, { displayMode: Boolean(block), throwOnError: false }) }} />);
    from = match.index + all.length;
  }
  return <>{parts}{children.slice(from)}</>;
}
