import { useEffect, useState } from "react";
import { ArrowLeft, Check, RotateCcw, X } from "lucide-react";
import type { Answer } from "./attemptDraft";
import { api, percent, because } from "./api";
import { answered, Prompt, QuestionAnswer } from "./PaperView";
import type { Question } from "./PaperView";
import { Rich } from "./Rich";
import { Workbench } from "./Code";
import type { GuidePart } from "./QuestionTools";
import { Loading, Stat } from "./ui";

type Marked = { id: string; answer: string; points: number; earned: number | null; correct: boolean | null; expected: string | null; guide?: GuidePart[] };
type Outcome = { score: number; maximum: number; answers: Marked[] };

/** A practice test on one page: no timer, marked at once, as often as you like. */
export function Practice({ id, back }: { id: string; back: () => void }) {
  const [paper, set] = useState<{ title: string; questions: Question[] }>();
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [outcome, show] = useState<Outcome>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  async function begin() {
    fail("");
    try { set(await api("exams/" + id + "/practice")); show(undefined); setAnswers({}); window.scrollTo({ top: 0 }); } catch (problem) { fail(because(problem)); }
  }
  useEffect(() => { void begin(); }, [id]);
  const leave = <button type="button" onClick={back}><ArrowLeft aria-hidden="true" />Exams</button>;
  if (!paper) return <div className="stack">{error ? <div role="alert">{error}</div> : <Loading />}<div>{leave}</div></div>;
  const answer = (key: string, value: Answer) => setAnswers((current) => ({ ...current, [key]: value }));
  const count = paper.questions.filter((q) => answered(answers[q.id])).length;
  return (
    <form className="stack practice" onSubmit={async (event) => {
      event.preventDefault();
      if (count < paper.questions.length && !confirm(`You’ve answered ${count} of ${paper.questions.length}. Check them now?`)) return;
      wait(true); fail("");
      try { show(await api("exams/" + id + "/practice", { answers, asked: paper.questions.map((q) => q.id) })); window.scrollTo({ top: 0 }); } catch (problem) { fail(because(problem)); } finally { wait(false); }
    }}>
      <div className="row">{leave}{!outcome && <small>{count} of {paper.questions.length} answered</small>}</div>
      <h2>{paper.title}</h2>
      {outcome ? (
        <div className="stats" role="status">
          <Stat label="Your score" value={outcome.maximum ? percent(outcome.score, outcome.maximum) : null} suffix="%" note={outcome.maximum ? `${outcome.score} of ${outcome.maximum} points` : "Nothing here is marked automatically."} />
          <Stat label="Right" value={outcome.answers.filter((a) => a.correct).length} note={`of ${outcome.answers.filter((a) => a.earned != null).length} marked by Iris`} />
        </div>
      ) : <p className="notice-line">This is practice. Your score isn’t part of any grade, and you can take it as often as you like.</p>}
      {paper.questions.map((q, n) => {
        const result = outcome?.answers.find((a) => a.id === q.id);
        const value = answers[q.id], picked = Array.isArray(value) ? value : [];
        return (
          <section className="panel stack" key={q.id}>
            <div className="row"><small>Question {n + 1}, {q.points} {q.points === 1 ? "point" : "points"}</small>
              {result && (result.earned == null ? <span className="pill">Check it yourself</span>
                : <span className={"pill " + (result.correct ? "good" : result.earned > 0 ? "warning" : "danger")}>{result.correct ? <Check size={15} aria-hidden="true" /> : <X size={15} aria-hidden="true" />}{result.correct ? "Right" : result.earned > 0 ? "Partly right" : "Not right"}</span>)}
            </div>
            <Prompt q={q} as="h3" className="live-question" />
            {["number", "matching", "ordering"].includes(q.type) ? <QuestionAnswer q={q} value={value} change={(next) => answer(q.id, next)} disabled={busy || Boolean(outcome)} /> : <fieldset className="stack" disabled={busy || Boolean(outcome)}>
              {q.type === "multiple" && <small>Choose all that apply.</small>}
              {q.options ? q.options.map((option, i) => (
                <label className="option" key={i}>
                  <input type={q.type === "multiple" ? "checkbox" : "radio"} name={q.id} checked={q.type === "multiple" ? picked.includes(i) : value === i}
                    onChange={(e) => answer(q.id, q.type === "mcq" ? i : e.target.checked ? [...picked, i] : picked.filter((k) => k !== i))} /><span><Rich>{option}</Rich></span>
                </label>
              )) : q.type === "coding" && q.language ? null : q.type === "exact"
                ? <label>Short answer<input maxLength={200} value={String(value ?? "")} onChange={(e) => answer(q.id, e.target.value)} /></label>
                : <label>Your answer<textarea rows={6} maxLength={12000} value={String(value ?? "")} onChange={(e) => answer(q.id, e.target.value)} /></label>}
            </fieldset>}
            {/* The editor stays usable after checking, so a program can still be corrected and run. */}
            {q.type === "coding" && q.language && <Workbench language={q.language} code={String(value ?? q.starter ?? "")} change={(code) => answer(q.id, code)} starter={q.starter} tests={q.tests} label={"Your code for question " + (n + 1)} />}
            {result?.expected != null && !result.correct && <p className="notice-line"><span>Right answer: <strong>{result.expected.split("\n").join(", ")}</strong></span></p>}
            {result?.guide && <div><strong>What earns marks</strong><ul className="problems">{result.guide.map((part, k) => <li key={k}>{part.name}, {part.points}</li>)}</ul></div>}
          </section>
        );
      })}
      {error && <div role="alert">{error}</div>}
      <div className="tools">{outcome ? <button type="button" className="primary" onClick={() => void begin()}><RotateCcw aria-hidden="true" />Try again</button> : <button className="primary" disabled={busy}>Check my answers</button>}</div>
    </form>
  );
}
