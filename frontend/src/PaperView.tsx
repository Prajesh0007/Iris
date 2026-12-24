import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Clock3, Printer } from "lucide-react";
import type { Answer } from "./attemptDraft";
import { useData } from "./api";
import { Workbench } from "./Code";
import type { GuidePart } from "./QuestionTools";
import type { CodeTest, Language } from "./run";
import { Chips, Loading, Switch } from "./ui";

export type Question = {
  id: string; type: string; questionText: string; points: number; options?: string[]; language?: Language | ""; starter?: string; tests?: CodeTest[]; hiddenTests?: number;
  // Only a teacher's copy carries the answers.
  correctOptionIndex?: number; correctOptionIndexes?: number[]; exactAnswer?: string; guide?: GuidePart[]; difficulty?: string; category?: string;
};
export const letter = (n: number) => String.fromCharCode(65 + n);

/** One question with its answer field, exactly as a student sees it in an exam. */
export function QuestionAnswer({ q, value, change, disabled }: { q: Question; value?: Answer; change: (value: Answer) => void; disabled?: boolean }) {
  const picked = Array.isArray(value) ? value : [], many = q.type === "multiple";
  return (
    <fieldset disabled={disabled} className="stack">
      {many && <small>Choose all applicable options.</small>}
      {q.type === "mcq" || many ? (
        <div className="answers">{q.options?.map((option, i) => (
          <label className="option" key={i}>
            <input
              type={many ? "checkbox" : "radio"} name={q.id} checked={many ? picked.includes(i) : value === i}
              onChange={(e) => change(!many ? i : e.target.checked ? [...picked, i] : picked.filter((n) => n !== i))}
            />
            <b className="letter" aria-hidden="true">{letter(i)}</b>{option}
          </label>
        ))}</div>
      ) : q.type === "exact" ? (
        <label>Short answer<input maxLength={200} value={String(value ?? "")} onChange={(e) => change(e.target.value)} /></label>
      ) : q.type === "coding" && q.language ? (
        <Workbench language={q.language} code={String(value ?? q.starter ?? "")} change={change} starter={q.starter} tests={q.tests} hiddenTests={q.hiddenTests} disabled={disabled} />
      ) : (
        <label>{q.type === "coding" ? "Your code" : "Your response"}
          <textarea className={q.type} rows={12} maxLength={12000} spellCheck={q.type !== "coding"} value={String(value ?? "")} onChange={(e) => change(e.target.value)} />
        </label>
      )}
    </fieldset>
  );
}

function RightAnswer({ q }: { q: Question }) {
  const right = q.type === "mcq" ? [q.correctOptionIndex!] : q.correctOptionIndexes;
  return (
    <div className="right-answer">
      {right && <p><Check aria-hidden="true" /><span>Right answer: <strong>{right.map((n) => `${letter(n)}. ${q.options?.[n] ?? ""}`).join(", ")}</strong></span></p>}
      {q.type === "exact" && <p><Check aria-hidden="true" /><span>Right answer: <strong>{q.exactAnswer}</strong></span></p>}
      {q.guide && q.guide.length > 0 && <p><Check aria-hidden="true" /><span>Marks for {q.guide.map((part) => `${part.name} (${part.points})`).join(", ")}</span></p>}
      {q.type === "coding" && q.language && <p><Check aria-hidden="true" /><span>{q.tests?.length ?? 0} {q.tests?.length === 1 ? "test" : "tests"}, {q.tests?.filter((test) => test.hidden).length ?? 0} hidden from students</span></p>}
      {(q.type === "written" || (q.type === "coding" && !q.language)) && !q.guide?.length && <p><Check aria-hidden="true" /><span>You mark this one yourself.</span></p>}
    </div>
  );
}

export type Paper = { title: string; subject: string; description: string; durationMinutes: number; practice?: boolean; shuffleQuestions?: boolean; questions: Question[] };

/** A test as a student sees it. Everything can be tried, and nothing is saved. */
export function PaperView({ paper, back, leave = "Back" }: { paper: Paper; back: () => void; leave?: string }) {
  const [layout, choose] = useState<"one" | "all">("one");
  const [index, move] = useState(0);
  const [answers, answer] = useState<Record<string, Answer>>({});
  const [key, reveal] = useState(false);
  useEffect(() => { window.scrollTo({ top: 0 }); }, []);
  const points = paper.questions.reduce((sum, q) => sum + q.points, 0);
  const card = (q: Question, n: number) => {
    const sample = q.tests?.filter((test) => !test.hidden);
    return (
      <article className="panel stack question-screen" key={q.id}>
        <small>Question {n + 1} of {paper.questions.length}, {q.points} {q.points === 1 ? "point" : "points"}</small>
        <h2>{q.questionText || "This question has no text yet."}</h2>
        <QuestionAnswer q={{ ...q, tests: sample, hiddenTests: (q.tests?.length ?? 0) - (sample?.length ?? 0) }} value={answers[q.id]} change={(value) => answer((current) => ({ ...current, [q.id]: value }))} />
        {key && <RightAnswer q={q} />}
      </article>
    );
  };
  return (
    <div className="stack paper-view">
      <div className="tools">
        <button type="button" onClick={back}><ArrowLeft aria-hidden="true" />{leave}</button>
        <Chips<"one" | "all"> label="Layout" value={layout} choose={choose} options={[{ value: "one", name: "One question at a time" }, { value: "all", name: "Whole paper" }]} />
        <button type="button" onClick={() => { choose("all"); setTimeout(() => print(), 60); }}><Printer aria-hidden="true" />Print</button>
      </div>
      <p className="notice-line">This is what your students see. You can try every question, and nothing you do here is saved.</p>
      <header className="paper-head">
        <span className="subject">{paper.subject}</span>
        <h2>{paper.title || "Untitled"}</h2>
        {paper.description && <p>{paper.description}</p>}
        <small className="timing"><Clock3 aria-hidden="true" />{paper.practice ? "No time limit" : paper.durationMinutes + " minutes"}, {paper.questions.length} {paper.questions.length === 1 ? "question" : "questions"}, {points} points{paper.shuffleQuestions && ". Each student gets a different order"}</small>
      </header>
      <Switch title="Show the right answers" checked={key} onChange={(event) => reveal(event.target.checked)}>Only you can see these.</Switch>
      {layout === "all" ? paper.questions.map(card) : (
        <div className="exam">
          <div className="stack">
            {card(paper.questions[index], index)}
            <div className="row">
              <button type="button" disabled={!index} onClick={() => move(index - 1)}><ArrowLeft aria-hidden="true" />Previous</button>
              <button type="button" disabled={index === paper.questions.length - 1} onClick={() => move(index + 1)}>Next<ArrowRight aria-hidden="true" /></button>
            </div>
          </div>
          <section className="panel stack"><strong>Questions</strong><div className="numbers">{paper.questions.map((q, n) => <button type="button" key={q.id} aria-pressed={n === index} aria-label={"Question " + (n + 1)} onClick={() => move(n)}>{n + 1}</button>)}</div></section>
        </div>
      )}
    </div>
  );
}

/** Opens a stored test, whatever its state: draft, open, closed or archived. */
export function StoredPaper({ id, back, leave }: { id: string; back: () => void; leave?: string }) {
  const { data, error } = useData<Paper>("exams/" + id);
  if (error) return <div className="stack"><div role="alert">{error}</div><div><button onClick={back}><ArrowLeft aria-hidden="true" />Back</button></div></div>;
  return data ? <PaperView paper={data} back={back} leave={leave} /> : <Loading />;
}
