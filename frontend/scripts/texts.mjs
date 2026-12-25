/** Lists every text Iris can show, with {} where a number, name or date goes. Used by the translation test. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { sentences } from "../src/translate.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Not shown to anyone, or English on purpose: field names, code, styles, database text, names of products and spreadsheet headings. */
const IGNORE = [
  /^[a-z]+[A-Z]\w*$/, /^[A-Z_]{6,}$/, /^var\(|^linear-gradient|^textarea,|^Content-Type$|@school|ABCD 2345/, /\b(LIMIT|ORDER BY|COALESCE|NOT suspended)\b/, /%[dbYHM]/,
  /^Bearer /, /^(Iris|Python|JavaScript|Java|English|Mac OS|Main\.|Iris API|Paris|Biology|Sums|Places|Numbers)$/, /^(What is 2|Which are prime|The capital of|Explain photo|Name Email Role|Name,Email|Question Type Points|Option [A-D]$)/,
];
const SHOWN = new Set(["placeholder", "aria-label", "title", "alt", "label", "about", "note", "unit", "suffix", "empty", "text", "name", "leave", "detail", "noun", "children", "hint", "ask"]);
const tidy = (text) => text.replace(/\s+/g, " ");
const used = new Set();
const words = (text) => /[A-Za-z]{2}/.test(text.replace(/\{\}/g, ""));
/** Looks like a sentence or a label, and not a class name, address or key. */
const readable = (text) => words(text) && !/^[a-z0-9_./#?=&:{}-]*$/.test(text) && !/^(https?:|data:|M\d|\(|\.|#|--)|;\s*$|=>|^[a-z-]+: |rgb|px\b/.test(text) && !/^[\w-]+\/[\w-]/.test(text);

/** Every text an expression can turn into. */
function forms(node) {
  if (!node) return [""];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return forms(node.expression);
  if (ts.isStringLiteralLike(node)) { used.add(node); return [node.text]; }
  if (ts.isTemplateExpression(node)) used.add(node);
  if (ts.isTemplateExpression(node)) return node.templateSpans.reduce((all, span) => join(all, join(forms(span.expression), [span.literal.text])), [node.head.text]);
  if (ts.isConditionalExpression(node)) return [...forms(node.whenTrue), ...forms(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const kind = node.operatorToken.kind;
    if (kind === ts.SyntaxKind.PlusToken) return join(forms(node.left), forms(node.right));
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return ["", ...forms(node.right)];
    if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken) return [...forms(node.left), ...forms(node.right)];
  }
  if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.UndefinedKeyword) return [""];
  return ["{}"];
}
const join = (a, b) => [...new Set(a.flatMap((x) => b.map((y) => x + y)))].slice(0, 96);
/** JSX drops line breaks and the spaces around them. */
const jsxText = (text) => text.split("\n").map((line, n, all) => (n ? line.trimStart() : line)).map((line, n, all) => (n < all.length - 1 ? line.trimEnd() : line)).filter(Boolean).join(" ");

const found = new Map();
function add(text, where) {
  for (const sentence of sentences(tidy(text).trim())) {
    // "{}s" is a number followed by an ending only in server messages, where it is written that way.
    const key = sentence.replace(/([a-z])\{\}/g, "$1(s)").replace(/(\{\})+/g, "{}").trim();
    if (key && words(key) && !IGNORE.some((test) => test.test(key)) && !found.has(key)) found.set(key, where);
  }
}
const files = readdirSync(path.join(root, "src")).filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"));
for (const name of files) {
  const source = ts.createSourceFile(name, readFileSync(path.join(root, "src", name), "utf8"), ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  (function walk(node) {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      let run = [""];
      const flush = () => { for (const text of run) add(text, name); run = [""]; };
      for (const child of node.children) {
        if (ts.isJsxText(child)) run = join(run, [ts.isJsxText(child) ? jsxText(child.text) : ""]);
        else if (ts.isJsxExpression(child)) {
          const expression = child.expression;
          const holdsElements = expression && /<[A-Za-z>]/.test(expression.getText());
          if (holdsElements) flush(); else if (expression) run = join(run, forms(expression));
        } else flush();
      }
      flush();
    }
    if (ts.isJsxAttribute(node)) {
      const attribute = node.name.getText();
      if (SHOWN.has(attribute) && node.initializer) for (const text of forms(ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer)) if (readable(text) || /^[A-Z]/.test(text)) add(text, name);
      if (attribute === "className" || attribute === "style") return;
    }
    if (!used.has(node) && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && !ts.isJsxAttribute(node.parent) && !ts.isImportDeclaration(node.parent) && !ts.isTemplateSpan(node.parent)) {
      const call = ts.isCallExpression(node.parent) ? node.parent.expression.getText() : "";
      if (!/^(api|useData|usePaged|download|document|sessionStorage|localStorage|import|require|matchMedia|new URL)/.test(call) && !ts.isBinaryExpression(node.parent) || (ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.BarBarToken))
        for (const text of forms(node)) if (readable(text) && (/ /.test(text) || /^[A-Z][a-z]/.test(text))) add(text, name);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && !ts.isBinaryExpression(node.parent) && !ts.isJsxExpression(node.parent))
      for (const text of forms(node)) if (readable(text) && / /.test(text) && /[A-Za-z]{3}/.test(text)) add(text, name);
    ts.forEachChild(node, walk);
  })(source);
}
/** Server messages: what check() refuses with, what a validator says and what notifications tell people. */
const backend = path.join(root, "../backend");
for (const name of readdirSync(backend).filter((file) => file.endsWith(".py") && !/_test\.py$|demo_seed|role\.py|mail\.py|db\.py|features\.py|normalization/.test(file))) {
  // Read from the top, so a quote inside a query or a comment never starts a text.
  for (const match of readFileSync(path.join(backend, name), "utf8").matchAll(/f?"""[\s\S]*?"""|#.*|(f?)"((?:[^"\\\n]|\\.)*)"/g)) {
    if (match[2] === undefined) continue;
    const value = (match[1] ? match[2].replace(/\{[^{}]*(?:\{[^{}]*\})?[^{}]*\}/g, "{}") : match[2]).replace(/\\n/g, " ").replace(/\\"/g, '"');
    if (/ /.test(value.trim()) && readable(value) && /^[A-Z“{]/.test(value) && !/\b(SELECT|INSERT|UPDATE|DELETE|WHERE|JOIN|FROM|AND|VALUES|NULL|SET|REPLACE)\b|%s|=|\(UTC\)$/.test(value)) add(value, name);
  }
}
// The activity log shows the names of actions.
for (const name of ["administration.py", "auth.py", "family.py", "privacy.py"])
  for (const [line] of readFileSync(path.join(backend, name), "utf8").matchAll(/ audit\(db.*/g))
    for (const [, action] of line.matchAll(/"([a-z]+(?:_[a-z]+)+)"/g)) add(action.replaceAll("_", " "), name);
export const texts = [...found].map(([text, where]) => ({ text, where }));
if (process.argv[1] === fileURLToPath(import.meta.url)) for (const { text, where } of texts) console.log(where + "\t" + text);
