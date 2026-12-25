import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowDown, ArrowDownUp, ArrowLeft, ArrowUp, BookmarkPlus, Check, CheckSquare, CircleDot, Code2, Copy, Eye, Hash, ImagePlus, Library, Link2, PenLine, Plus, Send, Sheet, TextCursorInput, Trash2, TriangleAlert, WandSparkles } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, useData, because } from "./api";
import { CodeEditor, Workbench } from "./Code";
import { useFeatures } from "./features";
import { BankPicker, GuideEditor, Importer } from "./QuestionTools";
import type { GuidePart } from "./QuestionTools";
import { languages, useLanguages, useRunner } from "./run";
import type { CodeTest, Language } from "./run";
import { PaperView, isAutomatic, letter } from "./PaperView";
import { shrink } from "./photos";
import { hasFormula, Rich } from "./Rich";
import { Hold, Section, Switch } from "./ui";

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

type QuestionKind = "mcq" | "exact" | "multiple" | "number" | "matching" | "ordering" | "written" | "coding";
export const questionTypes: Record<QuestionKind, string> = {
  mcq: "Multiple choice, one correct",
  exact: "Short answer, exact match",
  multiple: "Multiple answer, select all that apply",
  number: "Number, with a margin",
  matching: "Matching pairs",
  ordering: "Put in order",
  written: "Written, marked by you",
  coding: "Code, run against your tests",
};
const quick: { type: QuestionKind; name: string; Icon: LucideIcon }[] = [
  { type: "mcq", name: "Multiple choice", Icon: CircleDot },
  { type: "multiple", name: "Select all", Icon: CheckSquare },
  { type: "exact", name: "Short answer", Icon: TextCursorInput },
  { type: "number", name: "Number", Icon: Hash },
  { type: "matching", name: "Matching", Icon: Link2 },
  { type: "ordering", name: "Ordering", Icon: ArrowDownUp },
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
  numberAnswer: string;
  tolerance: string;
  pairs: { left: string; right: string }[];
  items: string[];
  image: string | null;
  category: string;
  difficulty: string;
  scoring: string;
  penalty: number;
  language: Language | "";
  starter: string;
  tests: CodeTest[];
  guide: GuidePart[];
};
const makeQuestion = (id: number, type: QuestionKind): DraftQuestion => ({
  id, type, questionText: "", points: 5, options: ["", "", "", ""], selected: [], exactAnswer: "", category: "",
  difficulty: "foundation", scoring: "exact", penalty: 0, language: "python", starter: "", tests: [], guide: [],
  numberAnswer: "", tolerance: "", pairs: [{ left: "", right: "" }, { left: "", right: "" }, { left: "", right: "" }], items: ["", "", ""], image: null,
});
/** A stored question in the form the builder edits. */
const editable = (q: any, id: number): DraftQuestion => ({
  ...makeQuestion(id, q.type),
  ...q,
  id,
  language: q.language ?? "",
  numberAnswer: String(q.numberAnswer ?? ""),
  tolerance: q.tolerance ? String(q.tolerance) : "",
  selected: q.correctOptionIndexes ?? (q.correctOptionIndex === undefined ? [] : [q.correctOptionIndex]),
});
const marksByHand = (type: QuestionKind) => type === "written" || type === "coding";
/** The form Iris stores, with only the fields this kind of question has. */
const storable = (q: DraftQuestion) => ({
  type: q.type,
  questionText: q.questionText,
  points: q.points,
  category: q.category,
  difficulty: q.difficulty,
  penalty: marksByHand(q.type) ? 0 : q.penalty,
  ...(q.type === "mcq" ? { options: q.options, correctOptionIndex: q.selected[0] } : {}),
  ...(q.type === "multiple" ? { options: q.options, correctOptionIndexes: q.selected, scoring: q.scoring } : {}),
  ...(q.type === "exact" ? { exactAnswer: q.exactAnswer } : {}),
  ...(q.type === "number" ? { numberAnswer: Number(q.numberAnswer), tolerance: Number(q.tolerance || 0) } : {}),
  ...(q.type === "matching" ? { pairs: q.pairs, scoring: q.scoring } : {}),
  ...(q.type === "ordering" ? { items: q.items, scoring: q.scoring } : {}),
  ...(q.image ? { image: q.image } : {}),
  ...(q.type === "coding" && q.language ? { language: q.language, starter: q.starter, tests: q.tests.map(({ input, output, hidden }) => ({ input, output, hidden: Boolean(hidden) })) } : {}),
  ...(marksByHand(q.type) && q.guide.length ? { guide: q.guide.map(({ name, points }) => ({ name, points })) } : {}),
});
/** What still has to be filled in, or nothing when the question is ready. */
function missing(q: DraftQuestion) {
  if (!q.questionText.trim()) return "a prompt";
  if (["mcq", "multiple"].includes(q.type) && q.options.some((option) => !option.trim())) return "the options";
  if (q.type === "multiple" ? q.selected.length < 2 : q.type === "mcq" && q.selected.length !== 1) return "the correct options";
  if (q.type === "exact" && !q.exactAnswer.trim()) return "the accepted answer";
  if (q.type === "number" && (!q.numberAnswer.trim() || !Number.isFinite(Number(q.numberAnswer)))) return "the right number";
  const texts = q.type === "matching" ? [q.pairs.map((pair) => pair.left), q.pairs.map((pair) => pair.right)] : q.type === "ordering" ? [q.items] : [];
  if (texts.flat().some((text) => !text.trim())) return q.type === "matching" ? "both sides of every pair" : "every item";
  if (texts.some((list) => new Set(list.map((text) => text.trim())).size < list.length)) return "different text for each one";
  if (marksByHand(q.type) && q.guide.length && (q.guide.some((part) => !part.name.trim()) || q.guide.reduce((sum, part) => sum + part.points, 0) !== q.points)) return `a marking guide that adds up to ${q.points}`;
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
  const [solution, solve] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const language = q.language || "python";
  const run = useRunner(language);
  const setTest = (index: number, changes: Partial<CodeTest>) => patch({ tests: q.tests.map((test, n) => (n === index ? { ...test, ...changes } : test)) });
  /** Printing the expected output from a working solution avoids typing it wrong. */
  async function fill() {
    wait(true); fail("");
    try {
      const tests: CodeTest[] = [];
      for (const test of q.tests) {
        const result = await run(solution, test.input);
        if (result.error) throw Error(`Your solution stopped on test ${tests.length + 1}: ${result.error.trim().split("\n").at(-1)}`);
        tests.push({ ...test, output: result.output });
      }
      patch({ tests });
    } catch (problem) { fail(because(problem)); } finally { wait(false); }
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
      <div className="tiles">
      {q.options.map((value, n) => (
        <div className={"option tile-option" + (q.selected.includes(n) ? " is-right" : "")} key={n}>
          <b className="letter" aria-hidden="true">{letter(n)}</b>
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
      </div>
      <div><button type="button" disabled={q.options.length >= 6} onClick={() => patch({ options: [...q.options, ""] })}><Plus aria-hidden="true" />Add option</button></div>
    </div>
  );
}

/** The pairs to match, or the items to put in order. Students get them mixed. */
function Lists({ q, patch }: { q: DraftQuestion; patch: (changes: Partial<DraftQuestion>) => void }) {
  const matching = q.type === "matching", size = matching ? q.pairs.length : q.items.length;
  const remove = (n: number) => patch(matching ? { pairs: q.pairs.filter((_, k) => k !== n) } : { items: q.items.filter((_, k) => k !== n) });
  return (
    <div className="stack">
      <small>{matching ? "Write each pair side by side. Students see the right-hand side mixed." : "Write them in the right order. Students see them mixed."}</small>
      {Array.from({ length: size }, (_, n) => (
        <div className="pair-row" key={n}>
          <b className="letter" aria-hidden="true">{n + 1}</b>
          {matching ? <>
            <input aria-label={"Left side " + (n + 1)} placeholder="Force" maxLength={200} required value={q.pairs[n].left} onChange={(e) => patch({ pairs: q.pairs.map((pair, k) => (k === n ? { ...pair, left: e.target.value } : pair)) })} />
            <input aria-label={"Right side " + (n + 1)} placeholder="newton" maxLength={200} required value={q.pairs[n].right} onChange={(e) => patch({ pairs: q.pairs.map((pair, k) => (k === n ? { ...pair, right: e.target.value } : pair)) })} />
          </> : <input aria-label={"Item " + (n + 1)} maxLength={200} required value={q.items[n]} onChange={(e) => patch({ items: q.items.map((item, k) => (k === n ? e.target.value : item)) })} />}
          <button type="button" className="icon-button" aria-label={(matching ? "Remove pair " : "Remove item ") + (n + 1)} disabled={size <= 2} onClick={() => remove(n)}><Trash2 aria-hidden="true" /></button>
        </div>
      ))}
      <div><button type="button" disabled={size >= 8} onClick={() => patch(matching ? { pairs: [...q.pairs, { left: "", right: "" }] } : { items: [...q.items, ""] })}><Plus aria-hidden="true" />{matching ? "Add pair" : "Add item"}</button></div>
    </div>
  );
}

function PictureField({ q, patch }: { q: DraftQuestion; patch: (changes: Partial<DraftQuestion>) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, fail] = useState("");
  return (
    <div className="stack">
      {q.image && <img className="question-image small" src={q.image} alt="The picture students see" />}
      <div className="tools">
        <input ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label="Question picture" onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          try { fail(""); patch({ image: await shrink(file, 1100, 160_000) }); } catch (problem) { fail(because(problem)); }
        }} />
        <button type="button" onClick={() => input.current?.click()}><ImagePlus aria-hidden="true" />{q.image ? "Change picture" : "Add picture"}</button>
        {q.image && <button type="button" onClick={() => patch({ image: null })}><Trash2 aria-hidden="true" />Remove picture</button>}
      </div>
      {error && <div role="alert">{error}</div>}
    </div>
  );
}

const levels = { foundation: "Foundation", intermediate: "Intermediate", advanced: "Advanced" } as const;
/** A rough guide to how long a question takes, in minutes. */
const pace = (q: DraftQuestion) => (q.type === "coding" ? 10 : q.type === "written" ? Math.max(3, q.points * 1.5) : ["multiple", "matching", "ordering", "number"].includes(q.type) ? 1.5 : 1);

/** The paper at a glance, and the mistakes that are easy to miss in a long one. */
function PaperSummary({ questions, minutes, practice }: { questions: DraftQuestion[]; minutes: number; practice: boolean }) {
  const points = questions.reduce((sum, q) => sum + q.points, 0), work = Math.round(questions.reduce((sum, q) => sum + pace(q), 0));
  const unready = questions.filter(missing).length;
  const texts = questions.map((q) => q.questionText.trim().toLowerCase()).filter(Boolean), repeated = texts.length - new Set(texts).size;
  const same = questions.filter((q) => { const options = q.options.map((option) => option.trim()).filter(Boolean); return ["mcq", "multiple"].includes(q.type) && new Set(options).size < options.length; }).length;
  const single = questions.filter((q) => q.type === "mcq" && q.selected.length), always = single.length >= 4 && single.every((q) => q.selected[0] === single[0].selected[0]);
  const heavy = questions.length > 2 ? questions.findIndex((q) => q.points * 2 > points) : -1;
  const checks: [boolean, string, string][] = [
    [!unready, "Every question is complete", unready === 1 ? "1 question still needs something" : unready + " questions still need something"],
    [!repeated, "No question is repeated", repeated === 1 ? "1 question appears twice" : repeated + " questions are repeated"],
    [!same, "All options are different", same === 1 ? "1 question has two equal options" : same + " questions have equal options"],
    [!always, "Right answers are spread out", always ? `Every right answer is ${letter(single[0].selected[0])}` : ""],
    [heavy < 0, "Marks are balanced", `Question ${heavy + 1} is worth more than half the marks`],
    ...(practice ? [] : [[work <= minutes, `About ${work} minutes of work`, `About ${work} minutes of work, but only ${minutes} allowed`] as [boolean, string, string]]),
  ];
  return (
    <aside className="paper-summary" aria-label="Paper summary">
      <section className="so-far">
        <h2>Paper so far</h2>
        <dl><div><dd>{questions.length}</dd><dt>{questions.length === 1 ? "question" : "questions"}</dt></div><div><dd>{points}</dd><dt>points</dt></div><div><dd>{practice ? "∞" : minutes}</dd><dt>{practice ? "no limit" : "minutes"}</dt></div></dl>
        <div className="mix" aria-hidden="true">{Object.keys(levels).map((level) => { const count = questions.filter((q) => q.difficulty === level).length; return count > 0 && <i key={level} className={"level-" + level} style={{ flexGrow: count }} />; })}</div>
        <ul>{Object.entries(levels).map(([level, name]) => <li key={level}><i className={"level-" + level} aria-hidden="true" />{name}<b>{questions.filter((q) => q.difficulty === level).length}</b></li>)}</ul>
      </section>
      <section className="panel stack quality">
        <h2>Quality check</h2>
        <ul>{checks.map(([fine, good, bad]) => <li key={good} className={fine ? "fine" : "look"}>{fine ? <Check aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}<span>{fine ? good : bad}</span></li>)}</ul>
        <small>These are suggestions. Only incomplete questions stop you from publishing.</small>
      </section>
    </aside>
  );
}

export function Composer({ kind, close, id, initial, first }: {
  kind: string;
  close: (saved?: { id: string; title: string; draft: boolean }) => void;
  id?: string;
  initial?: any;
  first?: QuestionKind;
}) {
  const exam = kind === "exam";
  const [questions, set] = useState<DraftQuestion[]>(() =>
    initial
      ? initial.questions.map(editable)
      : [makeQuestion(0, first ?? (exam ? "mcq" : "written"))],
  );
  const [nextId, setNextId] = useState(questions.length);
  const [busy, wait] = useState(false);
  const upgraded = useFeatures();
  const [removeCode, setRemoveCode] = useState(false);
  const [practice, setPractice] = useState(Boolean(initial?.practice));
  const [tool, openTool] = useState<"bank" | "import">();
  const [kept, setKept] = useState<Record<number, string>>({});
  const form = useRef<HTMLFormElement>(null);
  const [minutes, setMinutes] = useState<number>(initial?.durationMinutes ?? 30);
  const [detailed, setDetailed] = useState(Boolean(initial));
  const [draw, setDraw] = useState<string>(initial?.drawCount ? String(initial.drawCount) : "");
  const [looking, look] = useState(false);
  /** The steps along the top follow the fields as they are filled in. */
  function follow() {
    const f = new FormData(form.current!);
    setMinutes(Number(f.get("duration")) || 0);
    setDetailed(["title", "subject", "classId"].every((name) => String(f.get(name) ?? "").trim()));
  }
  // A new paper starts with one empty question, which the first added questions replace.
  const standing = questions.length === 1 && !questions[0].questionText.trim() ? [] : questions;
  const room = 50 - standing.length;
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
  function addAll(found: DraftQuestion[]) {
    set([...standing, ...found.slice(0, room).map((q, n) => ({ ...q, id: nextId + n }))]);
    setNextId(nextId + found.length);
    openTool(undefined); fail("");
    setTimeout(() => jump("question-" + nextId));
  }
  async function keep(q: DraftQuestion) {
    const say = (text: string) => setKept((current) => ({ ...current, [q.id]: text }));
    const gap = missing(q), subject = String(new FormData(form.current!).get("subject") ?? "").trim();
    if (gap) return say(`Add ${gap} first.`);
    if (!subject) return say(`Fill in the ${exam ? "subject" : "target role"} under Details first.`);
    try { await api("question-bank", { subject, questions: [storable(q)] }); say("Saved to your bank."); } catch (problem) { say(because(problem)); }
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
    if (draw && new Set(questions.map((q) => q.points)).size > 1) return fail("To give each student a random set, make every question worth the same points.");
    wait(true); fail("");
    const draft = submitter?.value === "draft";
    try {
      const saved = await api<{ id: string }>(id ? "exams/" + id : "exams", {
        title: f.get("title"),
        kind,
        subject: f.get("subject"),
        description: f.get("description"),
        durationMinutes: Number(f.get("duration")),
        startTime: instant(f.get("start")),
        classId: f.get("classId") === "all" ? null : f.get("classId"),
        publicationState: draft ? "draft" : "published",
        passPercent: Number(f.get("pass")),
        shuffleQuestions: f.has("shuffle"),
        closesAt: instant(f.get("closes")),
        practice,
        drawCount: Number(draw) || null,
        holdResults: f.has("hold"),
        trackFocus: f.has("focus"),
        accessCode: removeCode || practice ? "" : String(f.get("code") || "").trim() || null,
        questions: questions.map(storable),
      }, id ? "PUT" : "POST");
      close({ id: saved.id, title: String(f.get("title")), draft });
    } catch (problem) { fail(because(problem)); } finally { wait(false); }
  }
  const ready = questions.filter((q) => !missing(q)).length;
  const steps: [string, string, string, boolean][] = [
    ["part-details", "Details", detailed ? "Filled in" : "Title and audience", detailed],
    ["part-time", "Time and marks", practice ? "No time limit" : minutes + " minutes", minutes > 0],
    ...(upgraded ? [["part-rules", "Conditions", practice ? "Practice test" : "Optional", true] as [string, string, string, boolean]] : []),
    ["question-" + questions[0].id, "Questions", `${ready} of ${questions.length} ready`, ready === questions.length],
  ];
  const now = steps.findIndex(([, , , done]) => !done);
  const field = (name: string) => String(new FormData(form.current!).get(name) ?? "");
  // The form stays on the page, only hidden, so nothing typed is lost while looking at the paper.
  return (<>
    {looking && <PaperView leave="Back to editing" back={() => look(false)} paper={{ title: field("title"), subject: field("subject"), description: field("description"), durationMinutes: minutes, practice, shuffleQuestions: new FormData(form.current!).has("shuffle"), drawCount: Number(draw) || null, questions: questions.map((q) => ({ ...storable(q), id: String(q.id) })) }} />}
    <form className="composer exam-composer" ref={form} onSubmit={save} onInput={follow} hidden={looking}>
      <div className="row composer-head">
        <button type="button" onClick={() => { if (confirm("Discard unsaved changes?")) close(); }}><ArrowLeft aria-hidden="true" />Cancel</button>
        <h2>{id ? "Edit" : "New"} {kind}</h2>
        <button type="button" className="look" onClick={() => look(true)}><Eye aria-hidden="true" />View as a student</button>
      </div>
      <ol className="steps" aria-label="Progress">
        {steps.map(([target, name, about, done], n) => (
          <li key={name} className={done ? "done" : n === now ? "here" : ""}>
            <button type="button" onClick={() => jump(target)}><i aria-hidden="true">{done ? <Check /> : n + 1}</i><span><strong>{name}</strong><small>{about}</small></span></button>
          </li>
        ))}
        <li className={now < 0 ? "here" : ""}><span className="step"><i aria-hidden="true"><Send /></i><span><strong>Publish</strong><small>{now < 0 ? "Ready when you are" : "After the steps before it"}</small></span></span></li>
      </ol>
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
            {exam && <Switch title="Make this a practice test" checked={practice} onChange={(event) => setPractice(event.target.checked)}>Students take it as often as they like, with no timer, and see the right answers at once. It never counts towards a grade.</Switch>}
            {!practice && <label>Access code (optional)<input name="code" autoComplete="off" spellCheck={false} maxLength={40} disabled={removeCode} placeholder={initial?.hasAccessCode ? "Leave empty to keep the current code" : ""} /><small>Students type this to start. Read it out when everyone is ready.</small></label>}
            {!practice && initial?.hasAccessCode && <Switch title="Remove the access code" checked={removeCode} onChange={(event) => setRemoveCode(event.target.checked)} />}
            <label>Questions for each student (optional)<input type="number" min="1" max={Math.max(1, questions.length - 1)} disabled={questions.length < 2} value={draw} placeholder={"All " + questions.length} onChange={(event) => setDraw(event.target.value)} /><small>Give each student a random set of this many. Add more questions than that, for example from your question bank, all worth the same points.</small></label>
            <Switch name="shuffle" title="Shuffle question order" defaultChecked={initial?.shuffleQuestions}>Each student gets the questions in a different order.</Switch>
            {!practice && <Switch name="hold" title="Hide scores until I release them" defaultChecked={initial?.holdResults}>Nobody sees a score until you have marked everyone.</Switch>}
            {!practice && <Switch name="focus" title="Record when students leave the page" defaultChecked={initial?.trackFocus}>You see how often and for how long. It never changes a score.</Switch>}
          </Section>
        ) : <input type="checkbox" name="shuffle" hidden defaultChecked={initial?.shuffleQuestions} />}
        {questions.map((q, i) => (
          <section className="panel stack author-question" key={q.id} id={"question-" + q.id}>
            <div className="row">
              <div className="question-tags">
                <h2>Question {i + 1}</h2>
                <span className={"pill level-pill level-" + q.difficulty}>{levels[q.difficulty as keyof typeof levels]}</span>
                {q.category && <span className="pill">{q.category}</span>}
                {!missing(q) && <span className="pill good"><Check size={14} aria-hidden="true" />Ready</span>}
              </div>
              <div className="editor-tools">
                <button type="button" className="icon-button" aria-label="Duplicate question" title="Duplicate" disabled={questions.length >= 50} onClick={() => add(q, i)}><Copy aria-hidden="true" /></button>
                <button type="button" className="icon-button" aria-label="Move question up" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp aria-hidden="true" /></button>
                <button type="button" className="icon-button" aria-label="Move question down" title="Move down" disabled={i === questions.length - 1} onClick={() => move(i, 1)}><ArrowDown aria-hidden="true" /></button>
                <Hold className="icon-button" aria-label="Remove question" disabled={questions.length === 1} ask="Remove this question from the paper?" act={() => set(questions.filter((item) => item.id !== q.id))}><Trash2 aria-hidden="true" /></Hold>
              </div>
            </div>
            <div className="split thirds">
              <label>Response type<select value={q.type} onChange={(e) => patch(q.id, { type: e.target.value as QuestionKind, selected: [] })}>{Object.entries(questionTypes).map(([key, name]) => <option value={key} key={key}>{name}</option>)}</select></label>
              <label>Points<input name={"points" + q.id} type="number" min="1" max="100" required value={q.points} onChange={(e) => patch(q.id, { points: Number(e.target.value) })} /></label>
              <label>Difficulty<select value={q.difficulty} onChange={(e) => patch(q.id, { difficulty: e.target.value })}><option value="foundation">Foundation</option><option value="intermediate">Intermediate</option><option value="advanced">Advanced</option></select></label>
            </div>
            <label>Prompt<textarea name={"prompt" + q.id} maxLength={5000} required value={q.questionText} onChange={(e) => patch(q.id, { questionText: e.target.value })} /><small>Write formulas between dollar signs, such as $x^2 + 1$ or $\frac{"{a}{b}"}$.</small></label>
            {hasFormula(q.questionText) && <p className="question-preview"><span><Rich>{q.questionText}</Rich></span></p>}
            {upgraded && <PictureField q={q} patch={(changes) => patch(q.id, changes)} />}
            {(q.type === "mcq" || q.type === "multiple") && <Choices q={q} patch={(changes) => patch(q.id, changes)} />}
            {q.type === "exact" && <label>Accepted answer<input required maxLength={200} value={q.exactAnswer} onChange={(e) => patch(q.id, { exactAnswer: e.target.value })} /><small>Ignores letter case and surrounding spaces.</small></label>}
            {q.type === "number" && <div className="split">
              <label>Right answer<input type="number" step="any" required value={q.numberAnswer} onChange={(e) => patch(q.id, { numberAnswer: e.target.value })} /></label>
              <label>Allowed margin (optional)<input type="number" step="any" min="0" value={q.tolerance} onChange={(e) => patch(q.id, { tolerance: e.target.value })} /><small>With 9.81 and a margin of 0.05, anything from 9.76 to 9.86 is right.</small></label>
            </div>}
            {(q.type === "matching" || q.type === "ordering") && <Lists q={q} patch={(changes) => patch(q.id, changes)} />}
            {q.type === "coding" && <CodeQuestion q={q} patch={(changes) => patch(q.id, changes)} />}
            <div className="split">
              <label>Category (optional)<input maxLength={120} value={q.category} onChange={(e) => patch(q.id, { category: e.target.value })} /></label>
              {isAutomatic(q.type) && <label>Wrong-answer penalty<input type="number" min="0" max={q.points} required value={q.penalty} onChange={(e) => patch(q.id, { penalty: Number(e.target.value) })} /></label>}
            </div>
            {(q.type === "matching" || q.type === "ordering") && <label>Scoring<select value={q.scoring} onChange={(e) => patch(q.id, { scoring: e.target.value })}><option value="exact">Everything must be right</option><option value="partial">Marks for each one in the right place</option></select></label>}
            {q.type === "multiple" && <label>Scoring<select value={q.scoring} onChange={(e) => patch(q.id, { scoring: e.target.value })}><option value="exact">All correct options required</option><option value="partial">Partial credit for correct selections only</option></select></label>}
            {upgraded && marksByHand(q.type) && <GuideEditor parts={q.guide} points={q.points} change={(guide) => patch(q.id, { guide })} />}
            <div className="tools">
              <button type="button" aria-expanded={preview === q.id} onClick={() => showPreview(preview === q.id ? null : q.id)}><Eye aria-hidden="true" />Student preview</button>
              {upgraded && <button type="button" onClick={() => void keep(q)}><BookmarkPlus aria-hidden="true" />Save to my bank</button>}
              {kept[q.id] && <small role="status">{kept[q.id]}</small>}
            </div>
            {preview === q.id && (
              <div className="question-preview" aria-label="Student preview">
                <strong>{q.questionText || "Your prompt will appear here"}</strong>
                {["multiple", "mcq"].includes(q.type) ? <ul>{q.options.map((value, index) => <li key={index}>{value || "Option " + (index + 1)}</li>)}</ul>
                  : q.type === "coding" && q.language ? <><pre>{q.starter || "An empty editor"}</pre><small>{languages[q.language]}, {q.tests.filter((test) => !test.hidden).length} sample tests, {q.tests.filter((test) => test.hidden).length} hidden</small></>
                    : <small>{quick.find((item) => item.type === q.type)!.name}</small>}
              </div>
            )}
          </section>
        ))}
        <div className="panel add-question">
          <strong>Add another question</strong>
          <div className="tools">
            {quick.map(({ type, name, Icon }) => <button type="button" key={type} disabled={questions.length >= 50} onClick={() => add(makeQuestion(0, type))}><Icon aria-hidden="true" />{name}</button>)}
          </div>
          {upgraded && <div className="tools">
            <button type="button" disabled={!room} onClick={() => openTool("bank")}><Library aria-hidden="true" />From my question bank</button>
            <button type="button" disabled={!room} onClick={() => openTool("import")}><Sheet aria-hidden="true" />Import from a spreadsheet</button>
          </div>}
        </div>
        {tool === "bank" && <BankPicker room={room} add={(found) => addAll(found.map((q) => editable(q, 0)))} close={() => openTool(undefined)} />}
        {tool === "import" && <Importer room={room} add={(found) => addAll(found.map((q) => ({ ...makeQuestion(0, q.type), ...q })))} close={() => openTool(undefined)} />}
        {error && <div role="alert">{error}</div>}
        <div className="row composer-footer">
          <button type="button" disabled={questions.length >= 50} onClick={() => add(makeQuestion(0, questions.at(-1)!.type))}><Plus aria-hidden="true" />Add question</button>
          <small>{questions.length} {questions.length === 1 ? "question" : "questions"}, {points} points</small>
          <button type="submit" disabled={busy} value="draft">Save draft</button>
          <button type="submit" disabled={busy} value="published" className="primary">Publish {kind}</button>
        </div>
      </div>
      <PaperSummary questions={questions} minutes={minutes} practice={practice} />
    </form>
  </>);
}
