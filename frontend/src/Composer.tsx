import { useState } from "react";
import type { FormEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Check, CheckSquare, CircleDot, Code2, Copy, Eye, PenLine, Plus, TextCursorInput, Trash2, WandSparkles } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, useData } from "./api";
import { CodeEditor, Workbench } from "./Code";
import { useFeatures } from "./features";
import { languages, useLanguages, useRunner } from "./run";
import type { CodeTest, Language } from "./run";
import { Section, Switch } from "./ui";

export function Audience({ value = "" }: { value?: string }) {
  const { data, error } = useData("classes");
  return (
    <label>
      Audience
      <select key={data ? "loaded" : "pending"} name="classId" required defaultValue={value}>
        <option disabled value="">Select audience</option>
        <option value="all">All students</option>
        {data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      {error && <span role="alert">{error}</span>}
    </label>
  );
}

type QuestionKind = "mcq" | "exact" | "multiple" | "written" | "coding";
export const questionTypes: Record<QuestionKind, string> = {
  mcq: "Multiple choice, one correct",
  exact: "Short answer, exact match",
  multiple: "Multiple answer, select all that apply",
  written: "Written, marked by you",
  coding: "Code, run against your tests",
};
const quick: { type: QuestionKind; name: string; Icon: LucideIcon }[] = [
  { type: "mcq", name: "Multiple choice", Icon: CircleDot },
  { type: "multiple", name: "Select all", Icon: CheckSquare },
  { type: "exact", name: "Short answer", Icon: TextCursorInput },
  { type: "written", name: "Written", Icon: PenLine },
  { type: "coding", name: "Code", Icon: Code2 },
];
type DraftQuestion = {
  id: number;
  type: QuestionKind;
  questionText: string;
  points: number;
  options: string[];
  selected: number[];
  exactAnswer: string;
  category: string;
  difficulty: string;
  scoring: string;
  penalty: number;
  language: Language | "";
  starter: string;
  tests: CodeTest[];
};
const makeQuestion = (id: number, type: QuestionKind): DraftQuestion => ({
  id, type, questionText: "", points: 5, options: ["", "", "", ""], selected: [], exactAnswer: "", category: "",
  difficulty: "foundation", scoring: "exact", penalty: 0, language: "python", starter: "", tests: [],
});
/** What still has to be filled in, or nothing when the question is ready. */
function missing(q: DraftQuestion) {
  if (!q.questionText.trim()) return "a prompt";
  if (["mcq", "multiple"].includes(q.type) && q.options.some((option) => !option.trim())) return "the options";
  if (q.type === "multiple" ? q.selected.length < 2 : q.type === "mcq" && q.selected.length !== 1) return "the correct options";
  if (q.type === "exact" && !q.exactAnswer.trim()) return "the accepted answer";
  return "";
}
export function localDate(value?: string | number | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
const instant = (value: FormDataEntryValue | null) => (value ? new Date(String(value)).toISOString() : null);
const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

function CodeQuestion({ q, patch }: { q: DraftQuestion; patch: (changes: Partial<DraftQuestion>) => void }) {
  const available = useLanguages();
  const run = useRunner();
  const [solution, solve] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const language = q.language || "python";
  const setTest = (index: number, changes: Partial<CodeTest>) => patch({ tests: q.tests.map((test, n) => (n === index ? { ...test, ...changes } : test)) });
  /** Printing the expected output from a working solution avoids typing it wrong. */
  async function fill() {
    wait(true); fail("");
    try {
      const tests: CodeTest[] = [];
      for (const test of q.tests) {
        const result = await run(language, solution, test.input);
        if (result.error) throw Error(`Your solution stopped on test ${tests.length + 1}: ${result.error.trim().split("\n").at(-1)}`);
        tests.push({ ...test, output: result.output });
      }
      patch({ tests });
    } catch (problem) { fail(problem.message); } finally { wait(false); }
  }
  return (
    <>
      <label>
        Programming language
        <select value={q.language} onChange={(e) => patch({ language: e.target.value as Language | "" })}>
          {Object.entries(languages).map(([key, name]) => <option key={key} value={key}>{name}{available.includes(key as Language) ? "" : " (students can write it, but not run it yet)"}</option>)}
          <option value="">Any language, no compiler</option>
        </select>
      </label>
      {q.language && <>
        <div className="stack">
          <strong>Starting code (optional)</strong>
          <CodeEditor label="Starting code" rows={6} value={q.starter} change={(starter) => patch({ starter })} />
        </div>
        <div className="stack">
          <div className="row"><strong>Tests</strong><small>{q.tests.length} of 20</small></div>
          <small>Each test runs the program once with an input and compares what it prints. Students can see and run the sample tests. Hidden ones stay with you and run when you mark.</small>
          {q.tests.map((test, n) => (
            <div className="code-test" key={n}>
              <label>Input {n + 1}<textarea className="coding" rows={2} maxLength={4000} spellCheck={false} value={test.input} onChange={(e) => setTest(n, { input: e.target.value })} /></label>
              <label>Expected output {n + 1}<textarea className="coding" rows={2} maxLength={4000} spellCheck={false} value={test.output} onChange={(e) => setTest(n, { output: e.target.value })} /></label>
              <label className="option"><input type="checkbox" checked={Boolean(test.hidden)} onChange={(e) => setTest(n, { hidden: e.target.checked })} />Hidden</label>
              <button type="button" className="icon-button" aria-label={"Remove test " + (n + 1)} onClick={() => patch({ tests: q.tests.filter((_, k) => k !== n) })}><Trash2 aria-hidden="true" /></button>
            </div>
          ))}
          <div><button type="button" disabled={q.tests.length >= 20} onClick={() => patch({ tests: [...q.tests, { input: "", output: "", hidden: q.tests.length > 0 }] })}><Plus aria-hidden="true" />Add test</button></div>
        </div>
        <details>
          <summary>Try it with your own solution</summary>
          <div className="stack trial">
            <small>Only for checking. Your solution isn’t saved or shown to students.</small>
            <Workbench key={q.language} language={language} code={solution} change={solve} label="Your solution" tests={q.tests} rows={8} />
            {q.tests.length > 0 && <div><button type="button" disabled={busy || !solution.trim() || !available.includes(language)} onClick={() => void fill()}><WandSparkles aria-hidden="true" />{busy ? "Running…" : "Fill in expected outputs from my solution"}</button></div>}
            {error && <div role="alert">{error}</div>}
          </div>
        </details>
      </>}
    </>
  );
}

function Choices({ q, patch }: { q: DraftQuestion; patch: (changes: Partial<DraftQuestion>) => void }) {
  const single = q.type === "mcq";
  return (
    <div className="stack">
      <small>{single ? "Select one correct option." : "Select at least two correct options."}</small>
      {q.options.map((value, n) => (
        <div className="option" key={n}>
          <input
            type={single ? "radio" : "checkbox"} name={"correct" + q.id} aria-label={"Correct option " + (n + 1)} checked={q.selected.includes(n)}
            onChange={(e) => patch({ selected: single ? [n] : e.target.checked ? [...q.selected, n] : q.selected.filter((k) => k !== n) })}
          />
          <input
            name={"option" + q.id} aria-label={"Option " + (n + 1)} placeholder={"Option " + (n + 1)} maxLength={200} required value={value}
            onChange={(e) => patch({ options: q.options.map((o, k) => (k === n ? e.target.value : o)) })}
          />
          <button
            type="button" className="icon-button" aria-label={"Remove option " + (n + 1)} disabled={q.options.length <= 2}
            onClick={() => patch({
              options: q.options.filter((_, k) => k !== n),
              selected: q.selected.filter((k) => k !== n).map((k) => (k > n ? k - 1 : k)),
            })}
          ><Trash2 aria-hidden="true" /></button>
        </div>
      ))}
      <div><button type="button" disabled={q.options.length >= 6} onClick={() => patch({ options: [...q.options, ""] })}><Plus aria-hidden="true" />Add option</button></div>
    </div>
  );
}

export function Composer({ kind, close, id, initial, first }: {
  kind: string;
  close: () => void;
  id?: string;
  initial?: any;
  first?: QuestionKind;
}) {
  const exam = kind === "exam";
  const [questions, set] = useState<DraftQuestion[]>(() =>
    initial
      ? initial.questions.map((q: any, i: number) => ({
          ...makeQuestion(i, q.type),
          ...q,
          id: i,
          language: q.language ?? "",
          selected: q.correctOptionIndexes ?? (q.correctOptionIndex === undefined ? [] : [q.correctOptionIndex]),
        }))
      : [makeQuestion(0, first ?? (exam ? "mcq" : "written"))],
  );
  const [nextId, setNextId] = useState(questions.length);
  const [busy, wait] = useState(false);
  const upgraded = useFeatures();
  const [removeCode, setRemoveCode] = useState(false);
  const [error, fail] = useState("");
  const [preview, showPreview] = useState<number | null>(null);
  const patch = (key: number, changes: Partial<DraftQuestion>) => set((current) => current.map((q) => (q.id === key ? { ...q, ...changes } : q)));
  const points = questions.reduce((sum, q) => sum + q.points, 0);
  function move(index: number, direction: number) {
    const target = index + direction, items = [...questions];
    [items[index], items[target]] = [items[target], items[index]];
    set(items);
  }
  function add(question: DraftQuestion, after = questions.length - 1) {
    set([...questions.slice(0, after + 1), { ...question, id: nextId }, ...questions.slice(after + 1)]);
    setNextId(nextId + 1);
    setTimeout(() => jump("question-" + nextId));
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const incomplete = questions.find(missing);
    if (incomplete) {
      fail(`Question ${questions.indexOf(incomplete) + 1} still needs ${missing(incomplete)}.`);
      jump("question-" + incomplete.id);
      return;
    }
    wait(true); fail("");
    try {
      await api(id ? "exams/" + id : "exams", {
        title: f.get("title"),
        kind,
        subject: f.get("subject"),
        description: f.get("description"),
        durationMinutes: Number(f.get("duration")),
        startTime: instant(f.get("start")),
        classId: f.get("classId") === "all" ? null : f.get("classId"),
        publicationState: submitter?.value === "draft" ? "draft" : "published",
        passPercent: Number(f.get("pass")),
        shuffleQuestions: f.has("shuffle"),
        closesAt: instant(f.get("closes")),
        holdResults: f.has("hold"),
        trackFocus: f.has("focus"),
        accessCode: removeCode ? "" : String(f.get("code") || "").trim() || null,
        questions: questions.map((q) => ({
          type: q.type,
          questionText: q.questionText,
          points: q.points,
          category: q.category,
          difficulty: q.difficulty,
          penalty: ["written", "coding"].includes(q.type) ? 0 : q.penalty,
          ...(q.type === "mcq" ? { options: q.options, correctOptionIndex: q.selected[0] } : {}),
          ...(q.type === "multiple" ? { options: q.options, correctOptionIndexes: q.selected, scoring: q.scoring } : {}),
          ...(q.type === "exact" ? { exactAnswer: q.exactAnswer } : {}),
          ...(q.type === "coding" && q.language ? { language: q.language, starter: q.starter, tests: q.tests.map(({ input, output, hidden }) => ({ input, output, hidden: Boolean(hidden) })) } : {}),
        })),
      }, id ? "PUT" : "POST");
      close();
    } catch (problem) { fail(problem.message); } finally { wait(false); }
  }
  return (
    <form className="composer exam-composer" onSubmit={save}>
      <div className="row composer-head">
        <button type="button" onClick={() => { if (confirm("Discard unsaved changes?")) close(); }}><ArrowLeft aria-hidden="true" />Cancel</button>
        <h2>{id ? "Edit" : "New"} {kind}</h2>
      </div>
      <nav className="outline" aria-label={"Parts of this " + kind}>
        <button type="button" onClick={() => jump("part-details")}>Details</button>
        <button type="button" onClick={() => jump("part-time")}>Time and marks</button>
        {upgraded && <button type="button" onClick={() => jump("part-rules")}>{exam ? "Exam conditions" : "Conditions"}</button>}
        <span>Questions</span>
        {questions.map((q, n) => (
          <button type="button" key={q.id} onClick={() => jump("question-" + q.id)}>
            {missing(q) ? <i aria-hidden="true" /> : <Check aria-hidden="true" />}
            <span>{n + 1}. {q.questionText.trim() || quick.find((item) => item.type === q.type)!.name}</span>
            <small>{q.points}</small>
          </button>
        ))}
      </nav>
      <div className="stack">
        <Section id="part-details" title="Details" about={exam ? "What the paper is called, who sits it and what they should know before they start." : "What the interview is for and who takes it."}>
          <label>Title<input name="title" maxLength={200} required defaultValue={initial?.title} /></label>
          <div className="split">
            <label>{exam ? "Subject" : "Target role"}<input name="subject" maxLength={200} required defaultValue={initial?.subject} /></label>
            <Audience value={initial ? (initial.classes?.[0] ?? "all") : ""} />
          </div>
          <label>Instructions<textarea name="description" maxLength={8000} defaultValue={initial?.description} /><small>Students read this before they start.</small></label>
        </Section>
        <Section id="part-time" title="Time and marks" about="Each student’s timer starts when they do and stops at the time you allow.">
          <div className="split">
            <label>Duration in minutes<input name="duration" type="number" min="1" max="360" required defaultValue={initial?.durationMinutes ?? 30} /></label>
            <label>Pass mark (%)<input name="pass" type="number" min="0" max="100" required defaultValue={initial?.passPercent ?? 60} /></label>
          </div>
          <div className="split">
            <label>Opens at (optional)<input name="start" type="datetime-local" defaultValue={localDate(initial?.startTime)} /><small>Leave empty to open as soon as you publish.</small></label>
            {upgraded && <label>Closes at (optional)<input name="closes" type="datetime-local" defaultValue={localDate(initial?.closesAt)} /><small>Nobody can start after this, and running attempts end.</small></label>}
          </div>
        </Section>
        {upgraded ? (
          <Section id="part-rules" title={exam ? "Exam conditions" : "Conditions"} about="Optional rules. Students are told about each one before they start.">
            <label>Access code (optional)<input name="code" autoComplete="off" spellCheck={false} maxLength={40} disabled={removeCode} placeholder={initial?.hasAccessCode ? "Leave empty to keep the current code" : ""} /><small>Students type this to start. Read it out when everyone is ready.</small></label>
            {initial?.hasAccessCode && <Switch title="Remove the access code" checked={removeCode} onChange={(event) => setRemoveCode(event.target.checked)} />}
            <Switch name="shuffle" title="Shuffle question order" defaultChecked={initial?.shuffleQuestions}>Each student gets the questions in a different order.</Switch>
            <Switch name="hold" title="Hide scores until I release them" defaultChecked={initial?.holdResults}>Nobody sees a score until you have marked everyone.</Switch>
            <Switch name="focus" title="Record when students leave the page" defaultChecked={initial?.trackFocus}>You see how often and for how long. It never changes a score.</Switch>
          </Section>
        ) : <input type="checkbox" name="shuffle" hidden defaultChecked={initial?.shuffleQuestions} />}
        {questions.map((q, i) => (
          <section className="panel stack author-question" key={q.id} id={"question-" + q.id}>
            <div className="row">
              <h2>Question {i + 1}</h2>
              <div className="editor-tools">
                <button type="button" className="icon-button" aria-label="Duplicate question" title="Duplicate" disabled={questions.length >= 50} onClick={() => add(q, i)}><Copy aria-hidden="true" /></button>
                <button type="button" className="icon-button" aria-label="Move question up" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp aria-hidden="true" /></button>
                <button type="button" className="icon-button" aria-label="Move question down" title="Move down" disabled={i === questions.length - 1} onClick={() => move(i, 1)}><ArrowDown aria-hidden="true" /></button>
                <button type="button" className="icon-button" aria-label="Remove question" title="Remove" disabled={questions.length === 1} onClick={() => set(questions.filter((item) => item.id !== q.id))}><Trash2 aria-hidden="true" /></button>
              </div>
            </div>
            <div className="split thirds">
              <label>Response type<select value={q.type} onChange={(e) => patch(q.id, { type: e.target.value as QuestionKind, selected: [] })}>{Object.entries(questionTypes).map(([key, name]) => <option value={key} key={key}>{name}</option>)}</select></label>
              <label>Points<input name={"points" + q.id} type="number" min="1" max="100" required value={q.points} onChange={(e) => patch(q.id, { points: Number(e.target.value) })} /></label>
              <label>Difficulty<select value={q.difficulty} onChange={(e) => patch(q.id, { difficulty: e.target.value })}><option value="foundation">Foundation</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option></select></label>
            </div>
            <label>Prompt<textarea name={"prompt" + q.id} maxLength={5000} required value={q.questionText} onChange={(e) => patch(q.id, { questionText: e.target.value })} /></label>
            {(q.type === "mcq" || q.type === "multiple") && <Choices q={q} patch={(changes) => patch(q.id, changes)} />}
            {q.type === "exact" && <label>Accepted answer<input required maxLength={200} value={q.exactAnswer} onChange={(e) => patch(q.id, { exactAnswer: e.target.value })} /><small>Ignores letter case and surrounding spaces.</small></label>}
            {q.type === "coding" && <CodeQuestion q={q} patch={(changes) => patch(q.id, changes)} />}
            <div className="split">
              <label>Category (optional)<input maxLength={120} value={q.category} onChange={(e) => patch(q.id, { category: e.target.value })} /></label>
              {["mcq", "multiple", "exact"].includes(q.type) && <label>Wrong-answer penalty<input type="number" min="0" max={q.points} required value={q.penalty} onChange={(e) => patch(q.id, { penalty: Number(e.target.value) })} /></label>}
            </div>
            {q.type === "multiple" && <label>Scoring<select value={q.scoring} onChange={(e) => patch(q.id, { scoring: e.target.value })}><option value="exact">All correct options required</option><option value="partial">Partial credit for correct selections only</option></select></label>}
            <div><button type="button" aria-expanded={preview === q.id} onClick={() => showPreview(preview === q.id ? null : q.id)}><Eye aria-hidden="true" />Student preview</button></div>
            {preview === q.id && (
              <div className="question-preview" aria-label="Student preview">
                <strong>{q.questionText || "Your prompt will appear here"}</strong>
                {["multiple", "mcq"].includes(q.type) ? <ul>{q.options.map((value, index) => <li key={index}>{value || "Option " + (index + 1)}</li>)}</ul>
                  : q.type === "coding" && q.language ? <><pre>{q.starter || "An empty editor"}</pre><small>{languages[q.language]}, {q.tests.filter((test) => !test.hidden).length} sample tests, {q.tests.filter((test) => test.hidden).length} hidden</small></>
                    : <small>{q.type === "exact" ? "Short answer" : "Written response"}</small>}
              </div>
            )}
          </section>
        ))}
        <div className="panel add-question">
          <strong>Add another question</strong>
          <div className="tools">
            {quick.map(({ type, name, Icon }) => <button type="button" key={type} disabled={questions.length >= 50} onClick={() => add(makeQuestion(0, type))}><Icon aria-hidden="true" />{name}</button>)}
          </div>
        </div>
        {error && <div role="alert">{error}</div>}
        <div className="row composer-footer">
          <button type="button" disabled={questions.length >= 50} onClick={() => add(makeQuestion(0, questions.at(-1)!.type))}><Plus aria-hidden="true" />Add question</button>
          <small>{questions.length} {questions.length === 1 ? "question" : "questions"}, {points} points</small>
          <button type="submit" disabled={busy} value="draft">Save draft</button>
          <button type="submit" disabled={busy} value="published" className="primary">Publish {kind}</button>
        </div>
      </div>
    </form>
  );
}
