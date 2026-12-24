import { useState } from "react";
import { api, useData, when, because } from "./api";
import { CodeEditor } from "./Code";
import { Avatar } from "./photos";
import { Loading, Modal } from "./ui";

type Person = { email: string; name: string | null };
type Allowance = Person & { extraMinutes: number; openUntil: number | null };

/** One student's exception: more time, a later start or another attempt. */
export function Allowances({ id, classes, people, changed }: { id: string; classes: string[]; people: { email: string; name: string; finished: number }[]; changed: () => void }) {
  const { data, error, reload } = useData<Allowance[]>("exams/" + id + "/allowances");
  const groups = useData<{ id: string; students: Person[] }[]>("classes");
  const [email, choose] = useState("");
  const [failure, fail] = useState("");
  const [said, say] = useState("");
  const [busy, wait] = useState(false);
  const students = new Map<string, Person>(people.map((p) => [p.email.toLowerCase(), p]));
  for (const group of groups.data ?? []) if (!classes.length || classes.includes(group.id)) for (const s of group.students) if (s.name) students.set(s.email.toLowerCase(), s);
  const known = data?.find((a) => a.email.toLowerCase() === email);
  const finished = Boolean(people.find((p) => p.email.toLowerCase() === email)?.finished);
  return (
    <details>
      <summary>Extra time and second attempts{data && data.length > 0 && ` (${data.length})`}</summary>
      <form className="stack allowance" onSubmit={async (event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget), until = String(f.get("until"));
        if (finished && !confirm("Let this student take it again? Their first result stays in Results, but the new one counts.")) return;
        wait(true); fail(""); say("");
        try {
          await api("exams/" + id + "/allowances", { email, extraMinutes: Number(f.get("extra")), openUntil: until ? new Date(until).toISOString() : null, retake: finished });
          say("Saved. The student has been told."); choose(""); reload(); changed();
        } catch (problem) { fail(because(problem)); } finally { wait(false); }
      }}>
        {(error || groups.error) && <div role="alert">{error || groups.error}</div>}
        <label>Student<select required value={email} onChange={(e) => { choose(e.target.value); say(""); fail(""); }}><option value="">Choose a student</option>{[...students].sort(([, a], [, b]) => (a.name ?? a.email).localeCompare(b.name ?? b.email)).map(([key, s]) => <option key={key} value={key}>{s.name} ({s.email})</option>)}</select></label>
        <div className="split" key={email}>
          <label>Extra minutes<input name="extra" type="number" min="0" max="360" required defaultValue={known?.extraMinutes ?? 0} /><small>Added to an attempt that’s already running too.</small></label>
          <label>Can start until (optional)<input name="until" type="datetime-local" /><small>Needed only if this paper has closed.</small></label>
        </div>
        {finished && <p className="notice-line">This student has already submitted. Saving lets them take it again.</p>}
        {failure && <div role="alert">{failure}</div>}
        {said && <p role="status">{said}</p>}
        <div><button disabled={busy || !email}>{finished ? "Allow another attempt" : "Save"}</button></div>
        {data && data.length > 0 && <ul className="plain-list">{data.map((a) => (
          <li key={a.email}><Avatar email={a.email} name={a.name} /><span><strong>{a.name}</strong><small>{[a.extraMinutes ? a.extraMinutes + " extra minutes" : "", a.openUntil ? "can start until " + when(new Date(a.openUntil).toISOString()) : ""].filter(Boolean).join(", ") || "No extra time now"}</small></span></li>
        ))}</ul>}
      </form>
    </details>
  );
}

export function Practised({ id }: { id: string }) {
  const { data, error } = useData<{ name: string; email: string; tries: number; best: number; latest: string }[]>("exams/" + id + "/practised");
  if (error) return <div role="alert">{error}</div>;
  if (!data) return <Loading />;
  if (!data.length) return <small>Nobody has practised with this yet.</small>;
  return <ul className="plain-list">{data.map((r) => <li key={r.email}><Avatar email={r.email} name={r.name} /><span><strong>{r.name}</strong><small>{r.tries} {r.tries === 1 ? "try" : "tries"}, last on {when(r.latest)}</small></span><strong>Best {r.best}%</strong></li>)}</ul>;
}

type Pair = { likeness: number; people: { name: string; email: string; code: string }[] };
export function Similar({ id }: { id: string }) {
  const [open, show] = useState(false);
  const { data, error } = useData<{ question: string; language: string; pairs: Pair[] }[]>(open ? "exams/" + id + "/similar" : "");
  const [pair, compare] = useState<Pair>();
  return (
    <section className="panel stack">
      <h3>Programs that look alike</h3>
      <p>Iris compares the structure of the code, so renaming variables or changing comments doesn’t hide a match. Short tasks often have one natural solution, so a match is a reason to look, not proof of copying.</p>
      {!open && <div><button onClick={() => show(true)}>Compare the programs</button></div>}
      {open && !data && !error && <Loading>Comparing…</Loading>}
      {error && <div role="alert">{error}</div>}
      {data?.map((q, n) => (
        <div className="stack" key={n}>
          <strong>{q.question}</strong>
          {!q.pairs.length ? <small>No two programs look alike.</small> : <ul className="plain-list">{q.pairs.map((p, k) => (
            <li key={k}><span><strong>{p.people.map((x) => x.name).join(" and ")}</strong><small>{p.likeness}% of the same structure</small></span><button onClick={() => compare(p)}>Compare</button></li>
          ))}</ul>}
        </div>
      ))}
      {pair && (
        <Modal title="Compare two programs" className="wide-modal" close={() => compare(undefined)}>
          <h2>{pair.likeness}% of the same structure</h2>
          <div className="split">{pair.people.map((p) => <div className="stack" key={p.email}><strong>{p.name}</strong><CodeEditor label={p.name + "’s code"} value={p.code} readOnly rows={18} /></div>)}</div>
          <div><button onClick={() => compare(undefined)}>Close</button></div>
        </Modal>
      )}
    </section>
  );
}
