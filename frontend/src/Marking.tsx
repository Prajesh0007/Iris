import { useState } from "react";
import { MessageCircleQuestion, PencilLine, Reply } from "lucide-react";
import { api, because } from "./api";
import { Arrange, isAutomatic, keyText, letter } from "./PaperView";
import type { Question } from "./PaperView";
import { Rich } from "./Rich";
import { Modal } from "./ui";

/** Changes the right answer of one question after students have sat the paper. */
export function KeyFix({ exam, q, saved }: { exam: string; q: Question; saved: () => void }) {
  const [open, show] = useState(false);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [done, say] = useState("");
  const [picked, pick] = useState<number[]>(q.correctOptionIndexes ?? (q.correctOptionIndex === undefined ? [] : [q.correctOptionIndex]));
  const [rights, setRights] = useState(() => q.pairs?.map((pair) => pair.right) ?? []);
  const [items, setItems] = useState(q.items ?? []);
  if (!isAutomatic(q.type)) return null;
  const many = q.type === "multiple";
  return (
    <>
      <button type="button" onClick={() => { show(true); fail(""); }}><PencilLine aria-hidden="true" />Correct this answer</button>
      {done && <small role="status">{done}</small>}
      {open && (
        <Modal title="Correct the answer" busy={busy} close={() => show(false)}>
          <form className="stack" onSubmit={async (event) => {
            event.preventDefault();
            event.stopPropagation();
            const f = new FormData(event.currentTarget);
            const change = q.type === "mcq" ? { correctOptionIndex: picked[0] } : many ? { correctOptionIndexes: [...picked].sort() }
              : q.type === "exact" ? { exactAnswer: f.get("answer") } : q.type === "number" ? { numberAnswer: Number(f.get("answer")), tolerance: Number(f.get("margin") || 0) }
                : q.type === "matching" ? { pairs: q.pairs!.map((pair, n) => ({ left: pair.left, right: rights[n] })) } : { items };
            wait(true); fail("");
            try {
              const result = await api<{ checked: number; changed: number }>(`exams/${exam}/key`, { questionId: q.id, ...change });
              say(`${result.checked} ${result.checked === 1 ? "paper" : "papers"} marked again, ${result.changed} ${result.changed === 1 ? "score" : "scores"} changed.`);
              show(false); saved();
            } catch (problem) { fail(because(problem)); } finally { wait(false); }
          }}>
            <h2>Correct the answer</h2>
            <p><Rich>{q.questionText}</Rich></p>
            <small>Now: {keyText(q)}</small>
            {q.options && <fieldset className="stack"><legend>Right answer</legend>{q.options.map((option, n) => (
              <label className="option" key={n}><input type={many ? "checkbox" : "radio"} name="right" checked={picked.includes(n)} onChange={(e) => pick(!many ? [n] : e.target.checked ? [...picked, n] : picked.filter((k) => k !== n))} /><b className="letter" aria-hidden="true">{letter(n)}</b>{option}</label>
            ))}</fieldset>}
            {q.type === "exact" && <label>Accepted answer<input name="answer" required maxLength={200} defaultValue={q.exactAnswer} /></label>}
            {q.type === "number" && <div className="split"><label>Right answer<input name="answer" type="number" step="any" required defaultValue={q.numberAnswer} /></label><label>Allowed margin<input name="margin" type="number" step="any" min="0" defaultValue={q.tolerance} /></label></div>}
            {q.type === "matching" && q.pairs!.map((pair, n) => (
              <label key={n}>{pair.left}<select value={rights[n]} onChange={(e) => {
                // Choosing a text that is in use swaps the two, so each is used once.
                const next = [...rights], other = next.indexOf(e.target.value);
                [next[n], next[other]] = [next[other], next[n]];
                setRights(next);
              }}>{q.pairs!.map((p) => <option key={p.right}>{p.right}</option>)}</select></label>
            ))}
            {q.type === "ordering" && <Arrange items={items} change={setItems} />}
            <p className="notice-line">Every submitted paper is marked again for this question. Marks you gave yourself stay. Students whose score changes are told.</p>
            {error && <div role="alert">{error}</div>}
            <div className="row"><button type="button" disabled={busy} onClick={() => show(false)}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Marking again…" : "Save and mark again"}</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

export type Recheck = { message: string; reply: string; answered: boolean } | null;

/** A student's question about a mark, and the teacher's answer. */
export function RecheckPanel({ id, recheck, teacher, open }: { id: string; recheck: Recheck; teacher: boolean; open: boolean }) {
  const [current, set] = useState(recheck);
  const [text, write] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const mayWrite = teacher ? Boolean(current) : !current && open;
  if (!current && !mayWrite) return null;
  async function send() {
    wait(true); fail("");
    try {
      await api(`submissions/${id}/recheck${teacher ? "/reply" : ""}`, { message: text });
      set(teacher ? { ...current!, reply: text, answered: true } : { message: text, reply: "", answered: false });
      write("");
    } catch (problem) { fail(because(problem)); } finally { wait(false); }
  }
  return (
    <section className="panel stack recheck" aria-label="Re-check">
      <h3><MessageCircleQuestion aria-hidden="true" />{teacher ? "The student asked for a re-check" : "Re-check"}</h3>
      {current && <blockquote>{current.message}</blockquote>}
      {current?.reply && <blockquote className="reply"><Reply size={16} aria-hidden="true" />{current.reply}</blockquote>}
      {current && !current.answered && !teacher && <p role="status">Your teacher has your question. You will be told when there is an answer.</p>}
      {mayWrite && <>
        <label>{teacher ? (current!.answered ? "Change your reply" : "Your reply") : "Do you think a mark is wrong?"}
          <textarea rows={3} maxLength={1000} value={text} onChange={(e) => write(e.target.value)} />
          <small>{teacher ? "To change marks, edit the points above and publish the feedback again." : "Say which question and why. You can ask once for each result."}</small>
        </label>
        <div><button type="button" disabled={busy || !text.trim()} onClick={() => void send()}>{teacher ? "Send reply" : "Ask for a re-check"}</button></div>
      </>}
      {error && <div role="alert">{error}</div>}
    </section>
  );
}
