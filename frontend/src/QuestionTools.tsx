import { useState } from "react";
import { Download, Plus, Search, Trash2 } from "lucide-react";
import { api, useData, because } from "./api";
import { readQuestions, template } from "./importQuestions";
import type { Imported } from "./importQuestions";
import { Empty, Loading, Modal } from "./ui";

export type GuidePart = { name: string; points: number; earned?: number };
type Saved = { id: string; subject: string; type: string; questionText: string; points: number; category: string; difficulty: string; hasImage?: boolean };
const kinds: Record<string, string> = { mcq: "Multiple choice", multiple: "Select all", exact: "Short answer", number: "Number", matching: "Matching", ordering: "Ordering", written: "Written", coding: "Code" };
const levels: Record<string, string> = { foundation: "Foundation", intermediate: "Intermediate", advanced: "Advanced" };

/** Splits a question's marks into named parts, so every answer is marked the same way. */
export function GuideEditor({ parts, points, change }: { parts: GuidePart[]; points: number; change: (parts: GuidePart[]) => void }) {
  const total = parts.reduce((sum, part) => sum + part.points, 0);
  const set = (index: number, next: Partial<GuidePart>) => change(parts.map((part, n) => (n === index ? { ...part, ...next } : part)));
  return (
    <details open={parts.length > 0}>
      <summary>Marking guide (optional)</summary>
      <div className="stack guide">
        <small>Say what the marks are for, such as “Method, 3 marks”. You mark each part, and students see the parts with their result.</small>
        {parts.map((part, n) => (
          <div className="guide-part" key={n}>
            <label>What earns the marks<input required maxLength={200} value={part.name} onChange={(e) => set(n, { name: e.target.value })} /></label>
            <label>Marks<input type="number" min="1" max="100" required value={part.points} onChange={(e) => set(n, { points: Number(e.target.value) })} /></label>
            <button type="button" className="icon-button" aria-label={"Remove part " + (n + 1)} onClick={() => change(parts.filter((_, k) => k !== n))}><Trash2 aria-hidden="true" /></button>
          </div>
        ))}
        <div className="tools">
          <button type="button" disabled={parts.length >= 10} onClick={() => change([...parts, { name: "", points: Math.max(1, points - total) }])}><Plus aria-hidden="true" />Add part</button>
          {parts.length > 0 && <small role="status">{total === points ? `Adds up to ${points}.` : `The parts add up to ${total}, but the question is worth ${points}.`}</small>}
        </div>
      </div>
    </details>
  );
}

export function BankPicker({ room, add, close }: { room: number; add: (questions: Saved[]) => void; close: () => void }) {
  const { data, error, reload } = useData<Saved[]>("question-bank");
  const [query, search] = useState("");
  const [subject, setSubject] = useState("");
  const [level, setLevel] = useState("");
  const [chosen, choose] = useState<string[]>([]);
  const [failure, fail] = useState("");
  const subjects = [...new Set<string>((data ?? []).map((q) => q.subject))].sort();
  const term = query.trim().toLowerCase();
  const found = (data ?? []).filter((q) => (!subject || q.subject === subject) && (!level || q.difficulty === level) && [q.questionText, q.category, q.subject].join(" ").toLowerCase().includes(term));
  return (
    <Modal title="Question bank" close={close}>
      <h2>Question bank</h2>
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {!data ? !error && <Loading /> : !data.length ? <Empty title="No saved questions yet">Use “Save to my bank” on any question, and it will be here for your next paper.</Empty> : <>
        <label className="search"><Search aria-hidden="true" /><input type="search" aria-label="Search saved questions" placeholder="Search by words or category" value={query} onChange={(e) => search(e.target.value)} /></label>
        <div className="split">
          <label>Subject<select value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">All subjects</option>{subjects.map((name) => <option key={name}>{name}</option>)}</select></label>
          <label>Difficulty<select value={level} onChange={(e) => setLevel(e.target.value)}><option value="">Any difficulty</option>{Object.entries(levels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        </div>
        {!found.length && <p>No saved question matches.</p>}
        <ul className="plain-list bank">{found.slice(0, 100).map((q) => (
          <li key={q.id}>
            <label className="option">
              <input type="checkbox" checked={chosen.includes(q.id)} disabled={!chosen.includes(q.id) && chosen.length >= room} onChange={(e) => choose(e.target.checked ? [...chosen, q.id] : chosen.filter((id) => id !== q.id))} />
              <span><strong>{q.questionText}</strong><small>{[q.subject, q.category, kinds[q.type], levels[q.difficulty], q.points + (q.points === 1 ? " point" : " points")].filter(Boolean).join(", ")}</small></span>
            </label>
            <button type="button" className="icon-button" aria-label={"Delete from bank: " + q.questionText.slice(0, 60)} onClick={async () => {
              if (!confirm("Delete this question from your bank? Papers that already use it don’t change.")) return;
              try { fail(""); await api("question-bank/" + q.id, {}, "DELETE"); choose(chosen.filter((id) => id !== q.id)); reload(); } catch (problem) { fail(because(problem)); }
            }}><Trash2 aria-hidden="true" /></button>
          </li>
        ))}</ul>
        {found.length > 100 && <small>Showing the newest 100 of {found.length}. Search to narrow them down.</small>}
      </>}
      <div className="row"><button type="button" onClick={close}>Close</button><button type="button" className="primary" disabled={!chosen.length} onClick={async () => {
        try {
          fail("");
          // Pictures stay on the server until a question is really used.
          add(await Promise.all(data!.filter((q) => chosen.includes(q.id)).map((q) => (q.hasImage ? api<Saved>("question-bank/" + q.id) : q))));
        } catch (problem) { fail(because(problem)); }
      }}>Add {chosen.length || ""} to this paper</button></div>
    </Modal>
  );
}

export function Importer({ room, add, close }: { room: number; add: (questions: Imported[]) => void; close: () => void }) {
  const [text, setText] = useState("");
  const { questions, problems } = text.trim() ? readQuestions(text) : { questions: [], problems: [] };
  return (
    <Modal title="Import questions" close={close}>
      <h2>Import questions</h2>
      <p>In Excel or Google Sheets, select the cells with their headings, copy them and paste them here. You can also choose a CSV file.</p>
      <div className="tools">
        <a className="button" href={"data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + template)} download="Iris questions.csv"><Download aria-hidden="true" />Example spreadsheet</a>
        <label className="button file-button">Choose a CSV file<input type="file" accept=".csv,.tsv,.txt,text/csv" className="sr-only" onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) setText(await file.text());
        }} /></label>
      </div>
      <label>Pasted cells<textarea className="coding" rows={7} wrap="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Question\tType\tPoints\tCorrect\tOption A\tOption B"} /></label>
      {text.trim() && <p role="status"><strong>{questions.length} {questions.length === 1 ? "question" : "questions"} ready.</strong>{problems.length > 0 && ` ${problems.length} ${problems.length === 1 ? "row needs" : "rows need"} a change.`}</p>}
      {problems.length > 0 && <ul className="problems">{problems.slice(0, 8).map((problem) => <li key={problem}>{problem}</li>)}</ul>}
      {questions.length > room && <p className="notice-line warn">A paper holds 50 questions, so only the first {room} are added.</p>}
      <div className="row"><button type="button" onClick={close}>Close</button><button type="button" className="primary" disabled={!questions.length || !room} onClick={() => add(questions.slice(0, room))}>Add to this paper</button></div>
    </Modal>
  );
}
