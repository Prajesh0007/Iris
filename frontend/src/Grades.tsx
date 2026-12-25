import { locale } from "./language";
import { useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, Download, GraduationCap, Printer, SlidersHorizontal } from "lucide-react";
import { api, download, useData, because } from "./api";
import { Avatar } from "./photos";
import { Chips, Empty, Loading, Modal, Stat, Switch } from "./ui";

type Kind = "exams" | "assignments" | "attendance";
type Averages = Record<Kind, number | null>;
type Weights = Record<Kind, number> & { missingZero: boolean };
type Cell = { state: "marked" | "waiting" | "missing" | "held" | "open"; score?: number; maximum?: number };
type Item = { id: string; kind: "exams" | "assignments"; title: string; maximum: number | null };
type Row = { email: string; name: string | null; cells: Record<string, Cell>; averages: Averages; final: number | null };
type Book = { name: string; items: Item[]; rows: Row[]; weights: Weights };
type Subject = { id: string; name: string; subject: string; section: string; term: string; weights: Weights; items: (Item & Cell)[]; averages: Averages; final: number | null; sessions: Record<"present" | "late" | "absent" | "excused", number> | null };
type Report = { name: string; email: string; classes: Subject[] };
const kinds: Record<Kind, string> = { exams: "Exams", assignments: "Assignments", attendance: "Attendance" };
const words = { waiting: "Waiting", missing: "Missing", held: "Not released", open: "—" };
const mark = (cell?: Cell) => (!cell ? "—" : cell.state === "marked" ? `${cell.score} / ${cell.maximum}` : words[cell.state]);
const rate = (value: number | null) => (value == null ? "—" : value + "%");
/** How the final grade is made up, in words. */
const recipe = (weights: Weights) => (Object.keys(kinds) as Kind[]).filter((kind) => weights[kind]).map((kind) => `${kinds[kind].toLowerCase()} ${weights[kind]}%`).join(", ");

function WeightForm({ id, weights, close, saved }: { id: string; weights: Weights; close: () => void; saved: () => void }) {
  const [parts, set] = useState({ exams: weights.exams, assignments: weights.assignments, attendance: weights.attendance });
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const total = parts.exams + parts.assignments + parts.attendance;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const missingZero = new FormData(event.currentTarget).has("missing");
    wait(true); fail("");
    try { await api(`classes/${id}/weights`, { ...parts, missingZero }, "PUT"); saved(); } catch (problem) { fail(because(problem)); wait(false); }
  }
  return (
    <Modal title="Final grade" busy={busy} close={close}>
      <form className="stack" onSubmit={save}>
        <h2>How the final grade is made</h2>
        <p>Inside each part, every exam or assignment counts by its own marks. A part with no marks yet is left out until it has some.</p>
        <div className="split thirds-even">
          {(Object.keys(kinds) as Kind[]).map((kind) => <label key={kind}>{kinds[kind]} (%)<input type="number" min="0" max="100" required value={parts[kind]} onChange={(e) => set({ ...parts, [kind]: Number(e.target.value) })} /></label>)}
        </div>
        <small role="status">{total === 100 ? "Adds up to 100%." : `This adds up to ${total}%. It must be 100%.`}</small>
        <Switch name="missing" title="Count missing work as zero" defaultChecked={weights.missingZero}>Work that’s past its deadline or closing time and was never handed in. Students who joined the class later are affected too.</Switch>
        {error && <div role="alert">{error}</div>}
        <div className="row"><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={busy || total !== 100}>Save</button></div>
      </form>
    </Modal>
  );
}

/** One class's marks on the report card, readable on a phone and on paper. */
function SubjectCard({ data }: { data: Subject }) {
  return (
    <section className="panel stack report-subject">
      <div className="row"><div><h3>{data.name}</h3><small>{[data.subject, data.section && "Section " + data.section].filter(Boolean).join(", ")}</small></div><strong className="final">{rate(data.final)}</strong></div>
      <dl className="facts">{(Object.keys(kinds) as Kind[]).map((kind) => <div key={kind}><dt>{kinds[kind]}</dt><dd>{rate(data.averages[kind])}</dd></div>)}</dl>
      {data.items.length > 0 && (
        <div className="table-wrap"><table>
          <thead><tr><th scope="col">Work</th><th scope="col">Kind</th><th scope="col">Mark</th></tr></thead>
          <tbody>{data.items.map((item) => <tr key={item.id}><td data-label="Work">{item.title}</td><td data-label="Kind">{item.kind === "exams" ? "Exam" : "Assignment"}</td><td data-label="Mark" className="number">{mark(item)}</td></tr>)}</tbody>
        </table></div>
      )}
      <small>{data.sessions ? `Sessions: ${data.sessions.present} present, ${data.sessions.late} late, ${data.sessions.absent} absent, ${data.sessions.excused} excused. ` : "No attendance yet. "}Final grade: {recipe(data.weights)}.</small>
    </section>
  );
}

export function ReportCard({ email }: { email?: string }) {
  const { data, error } = useData<Report>("report" + (email ? "?email=" + encodeURIComponent(email) : ""));
  const [term, choose] = useState("");
  if (error) return <div role="alert">{error}</div>;
  if (!data) return <Loading />;
  if (!data.classes.length) return <Empty Icon={GraduationCap} title="No report card yet">Your marks and attendance appear here once you’re in a class.</Empty>;
  const termOf = (row: Subject) => row.term || "No semester set";
  const terms = [...new Set<string>(data.classes.map(termOf))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const chosen = terms.includes(term) ? term : terms.at(-1)!;
  const shown = data.classes.filter((row) => termOf(row) === chosen), graded = shown.filter((row) => row.final != null);
  const attended = shown.map((row) => row.averages.attendance).filter((value) => value != null);
  const mean = (list: number[]) => (list.length ? Math.round(list.reduce((sum, value) => sum + value, 0) / list.length) : null);
  return (
    <div className="stack report-card">
      <div className="tools">
        {terms.length > 1 && <Chips label="Semester" value={chosen} choose={choose} options={terms.map((name) => ({ value: name, name }))} />}
        <button onClick={() => print()}><Printer aria-hidden="true" />Print or save as PDF</button>
      </div>
      <div className="person"><Avatar email={data.email} name={data.name} size={52} /><span><strong>{data.name}</strong><small>{chosen}. Report card on {new Date().toLocaleDateString(locale(), { dateStyle: "long" })}</small></span></div>
      <div className="stats"><Stat label="Average final grade" value={mean(graded.map((row) => row.final!))} suffix="%" note={graded.length ? `${graded.length} ${graded.length === 1 ? "class" : "classes"} with marks` : undefined} /><Stat label="Average attendance" value={mean(attended)} suffix="%" /></div>
      {shown.map((row) => <SubjectCard key={row.id} data={row} />)}
    </div>
  );
}

function Gradebook() {
  const classes = useData<{ id: string; name: string; term: string; locked?: boolean }[]>("classes");
  const [chosen, choose] = useState("");
  const [weighing, weigh] = useState(false);
  const [student, open] = useState<Row>();
  const own = classes.data?.filter((c) => !c.locked) ?? [];
  const id = own.find((c) => c.id === chosen)?.id ?? own[0]?.id ?? "";
  const { data, error, reload } = useData<Book>(id ? `classes/${id}/gradebook` : "");
  if (classes.error) return <div role="alert">{classes.error}</div>;
  if (!classes.data) return <Loading />;
  if (!id) return <Empty Icon={GraduationCap} title="No classes to grade">Add a class on the Classes page, or ask a colleague to share theirs with you.</Empty>;
  if (student) return (
    <div className="stack">
      <div><button onClick={() => open(undefined)}><ArrowLeft aria-hidden="true" />Gradebook</button></div>
      {student.name ? <ReportCard email={student.email} /> : <p>{student.email} hasn’t registered yet.</p>}
    </div>
  );
  const finals = data?.rows.filter((row) => row.final != null) ?? [];
  return (
    <div className="stack">
      <div className="tools">
        <select className="catalog-filter" aria-label="Class" value={id} onChange={(e) => choose(e.target.value)}>{own.map((c) => <option key={c.id} value={c.id}>{c.name}{c.term && ", " + c.term}</option>)}</select>
        <button disabled={!data} onClick={() => weigh(true)}><SlidersHorizontal aria-hidden="true" />Final grade</button>
        <button disabled={!data?.rows.length} onClick={() => download(`classes/${id}/gradebook/export`)}><Download aria-hidden="true" />Download (CSV)</button>
      </div>
      {error && <div role="alert">{error}</div>}
      {!data && !error && <Loading />}
      {data && !data.rows.length && <Empty Icon={GraduationCap} title="No students yet">Add students to this class to see their marks.</Empty>}
      {data && data.rows.length > 0 && <>
        <div className="stats">
          <Stat label="Class average" value={finals.length ? Math.round(finals.reduce((sum, row) => sum + row.final!, 0) / finals.length) : null} suffix="%" note={"Weights: " + recipe(data.weights)} />
          <Stat label="Exams and assignments" value={data.items.length} />
          <Stat label="Waiting for marks" value={data.rows.reduce((sum, row) => sum + Object.values<Cell>(row.cells).filter((cell) => cell.state === "waiting").length, 0)} />
        </div>
        {!data.items.length && <p className="notice-line">Exams and assignments you set for this class appear here as columns. Work set for all students isn’t part of one class’s grade.</p>}
        <section className="panel">
          <div className="table-wrap" tabIndex={0} role="region" aria-label={"Marks for " + data.name}><table className="gradebook">
            <thead><tr><th scope="col">Student</th><th scope="col">Final</th>{data.items.map((item) => <th scope="col" key={item.id} title={item.title}><span>{item.title}</span><small>{item.kind === "exams" ? "Exam" : "Assignment"}{item.maximum ? ", " + item.maximum : ""}</small></th>)}<th scope="col">Attendance</th></tr></thead>
            <tbody>{data.rows.map((row) => (
              <tr key={row.email}>
                <th scope="row"><button className="link person" onClick={() => open(row)}><Avatar email={row.email} name={row.name} size={30} />{row.name ?? row.email}</button></th>
                <td><strong>{rate(row.final)}</strong></td>
                {data.items.map((item) => { const cell = row.cells[item.id]; return <td key={item.id} className={cell && cell.state !== "marked" ? "cell-" + cell.state : ""}>{mark(cell)}</td>; })}
                <td>{rate(row.averages.attendance)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </section>
      </>}
      {weighing && data && <WeightForm id={id} weights={data.weights} close={() => weigh(false)} saved={() => { weigh(false); reload(); }} />}
    </div>
  );
}

export default function Grades({ teacher }: { teacher: boolean }) {
  return teacher ? <Gradebook /> : <ReportCard />;
}
