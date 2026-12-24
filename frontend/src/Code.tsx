import { because } from "./api";
import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Check, CircleDashed, ListChecks, Play, RotateCcw, X } from "lucide-react";
import { languages, passes, useLanguages, useRunner } from "./run";
import type { CodeTest, Language, Outcome } from "./run";

/** A plain text area with line numbers, indentation and no surprises for screen readers. */
export function CodeEditor({ value, change, label, disabled, readOnly, rows = 14 }: {
  value: string;
  change?: (value: string) => void;
  label: string;
  disabled?: boolean;
  readOnly?: boolean;
  rows?: number;
}) {
  const gutter = useRef<HTMLPreElement>(null);
  const released = useRef(false);
  function key(event: KeyboardEvent<HTMLTextAreaElement>) {
    const area = event.currentTarget;
    // Escape lets the next Tab leave the editor, so keyboard users are never stuck in it.
    if (event.key === "Escape") { released.current = true; return; }
    const leave = released.current;
    released.current = false;
    if (readOnly || (event.key !== "Tab" && event.key !== "Enter") || event.ctrlKey || event.metaKey || (event.key === "Tab" && leave)) return;
    const start = area.selectionStart, line = value.slice(value.lastIndexOf("\n", start - 1) + 1, start);
    event.preventDefault();
    if (event.key === "Tab" && event.shiftKey) {
      const from = start - line.length, spaces = value.slice(from).match(/^ {1,4}/)?.[0].length ?? 0;
      area.setRangeText("", from, from + spaces, "preserve");
    } else {
      const indent = line.match(/^\s*/)![0] + (/[:{([]\s*$/.test(line) ? "    " : "");
      area.setRangeText(event.key === "Tab" ? "    " : "\n" + indent, start, area.selectionEnd, "end");
    }
    change?.(area.value);
  }
  return (
    <div className="code-editor">
      <pre ref={gutter} aria-hidden="true">{value.split("\n").map((_, n) => n + 1).join("\n")}</pre>
      <textarea
        className="coding" aria-label={label} rows={rows} maxLength={12000} spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off"
        value={value} disabled={disabled} readOnly={readOnly} onKeyDown={key}
        onChange={(event) => change?.(event.target.value)}
        onScroll={(event) => { if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop; }}
      />
    </div>
  );
}

function Output({ result }: { result: Outcome }) {
  return (
    <div className="code-output" role="status">
      <strong>{result.error ? "Your program stopped with an error" : "Output"}</strong>
      {(result.output || !result.error) && <pre>{result.output || "Nothing was printed."}</pre>}
      {result.error && <pre className="code-error">{result.error}</pre>}
      <small>Ran for {result.seconds.toFixed(2)} seconds</small>
    </div>
  );
}

export type Verdict = { test: CodeTest; result: Outcome; passed: boolean };
export function Verdicts({ list }: { list: Verdict[] }) {
  const passed = list.filter((item) => item.passed).length;
  return (
    <div className="stack" role="status">
      <strong className={"pill " + (passed === list.length ? "good" : "danger")}>{passed} of {list.length} tests passed</strong>
      <ol className="verdicts">
        {list.map(({ test, result, passed }, n) => (
          <li key={n}>
            <details open={!passed && list.findIndex((item) => !item.passed) === n}>
              <summary>{passed ? <Check aria-hidden="true" className="yes" /> : <X aria-hidden="true" className="no" />}Test {n + 1}{test.hidden ? ", hidden" : ""}: {passed ? "passed" : "failed"}</summary>
              <dl>
                <div><dt>Input</dt><dd><pre>{test.input || "None"}</pre></dd></div>
                <div><dt>Expected</dt><dd><pre>{test.output || "Nothing"}</pre></dd></div>
                <div><dt>Printed</dt><dd><pre>{result.error ? result.error.trim().split("\n").at(-1) : result.output || "Nothing"}</pre></dd></div>
              </dl>
            </details>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Runs a program against tests, one after another. */
export function useTests(language: Language, owner?: string) {
  const run = useRunner(language, owner);
  const [state, set] = useState<{ busy: boolean; error?: string; list?: Verdict[] }>({ busy: false });
  async function check(code: string, tests: CodeTest[]) {
    set({ busy: true });
    const list: Verdict[] = [];
    try {
      for (const test of tests) {
        const result = await run(code, test.input);
        list.push({ test, result, passed: passes(test, result) });
      }
      set({ busy: false, list });
      return list;
    } catch (problem) { set({ busy: false, error: because(problem) }); }
  }
  return { ...state, check, run, clear: () => set({ busy: false }) };
}

/** Write, run and test a program. Used in exams, interviews and the teacher's own trial of a question. */
export function Workbench({ language, code, change, label = "Your code", tests = [], hiddenTests = 0, starter, disabled, readOnly, rows, owner }: {
  language: Language;
  /** Whose code this is, when it belongs to someone else. */
  owner?: string;
  code: string;
  change?: (code: string) => void;
  label?: string;
  tests?: CodeTest[];
  hiddenTests?: number;
  starter?: string;
  disabled?: boolean;
  readOnly?: boolean;
  rows?: number;
}) {
  const available = useLanguages().includes(language);
  const checks = useTests(language, owner);
  const [input, setInput] = useState(tests[0]?.input ?? "");
  const [running, setRunning] = useState("");
  const [result, setResult] = useState<Outcome>();
  const [error, fail] = useState("");
  const busy = Boolean(running) || checks.busy;
  async function run() {
    checks.clear(); setResult(undefined); fail("");
    setRunning(language === "python" ? "Loading Python…" : language === "javascript" ? "Running…" : language === "java" ? "Compiling…" : "Getting the compiler…");
    try { setResult(await checks.run(code, input, () => setRunning("Running…"))); }
    catch (problem) { fail(because(problem)); }
    finally { setRunning(""); }
  }
  return (
    <div className="workbench stack">
      <div className="row">
        <span className="pill">{languages[language]}</span>
        {starter !== undefined && !readOnly && <button type="button" className="link" disabled={disabled || code === starter} onClick={() => { if (confirm("Replace your code with the starting code?")) change?.(starter); }}><RotateCcw aria-hidden="true" />Start again</button>}
      </div>
      {language === "java" && !readOnly && <small>Name your class Main.</small>}
      <CodeEditor label={label} value={code} change={change} disabled={disabled} readOnly={readOnly} rows={rows} />
      {!available ? <p className="notice-line">Running {languages[language]} isn’t set up on this Iris yet. You can still write and hand in your code.</p> : <>
        <label>Input for your program (optional)<textarea className="coding" rows={2} maxLength={4000} spellCheck={false} value={input} onChange={(event) => setInput(event.target.value)} /></label>
        <div className="tools">
          <button type="button" className="primary" disabled={busy || !code.trim()} onClick={() => void run()}>{running ? <CircleDashed className="turning" aria-hidden="true" /> : <Play aria-hidden="true" />}{running || "Run"}</button>
          {tests.length > 0 && <button type="button" disabled={busy || !code.trim()} onClick={() => { setResult(undefined); fail(""); void checks.check(code, tests); }}><ListChecks aria-hidden="true" />{checks.busy ? "Testing…" : `Check ${tests.length} sample ${tests.length === 1 ? "test" : "tests"}`}</button>}
        </div>
      </>}
      {hiddenTests > 0 && <small>{hiddenTests} more {hiddenTests === 1 ? "test is" : "tests are"} run when your teacher marks this.</small>}
      {(error || checks.error) && <div role="alert">{error || checks.error}</div>}
      {result && <Output result={result} />}
      {checks.list && <Verdicts list={checks.list} />}
    </div>
  );
}
