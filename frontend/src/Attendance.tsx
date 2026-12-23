import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Download, GraduationCap, Plus } from "lucide-react";
import { api, download, useData } from "./api";
import { StatusBar } from "./charts";
import { Empty, Loading, Stat, Tilt } from "./ui";

const statuses = ["Present", "Late", "Absent", "Excused"] as const;
type Status = (typeof statuses)[number];
type Member = { email: string; name?: string | null };
type Class = { id: string; name: string; students: Member[] };
type Total = { classId: string; className: string; email: string; name?: string | null; present: number; late: number; absent: number; excused: number; total: number; rate: number | null };
type Entry = { id: string; email: string; date: string; period: number; status: Status; classId?: string; title?: string; name?: string };

const parts = (row: Total) => [
  { name: "Present", value: row.present, tone: "good" },
  { name: "Late", value: row.late, tone: "late" },
  { name: "Absent", value: row.absent, tone: "bad" },
  { name: "Excused", value: row.excused, tone: "neutral" },
];
const day = (value: string) => new Date(value + "T00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function Legend() {
  return <ul className="legend" aria-hidden="true">{[["good", "Present"], ["late", "Late"], ["bad", "Absent"], ["neutral", "Excused"]].map(([tone, name]) => <li key={tone}><i className={"tone-" + tone} />{name}</li>)}</ul>;
}

function Roll({ classes, initial, close, saved }: { classes: Class[]; initial: string; close: () => void; saved: () => void }) {
  const [classId, choose] = useState(initial);
  const [date, setDate] = useState(today);
  const [period, setPeriod] = useState("1");
  const [marks, mark] = useState<Record<string, Status>>({});
  const [recorded, setRecorded] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const members = classes.find((c) => c.id === classId)?.students ?? [];
  const slot = Number(period);
  useEffect(() => {
    // Load what is already saved, so a correction never starts from a blank roll.
    let active = true;
    mark({}); setRecorded(false); setReady(false);
    if (!classId || !date || !Number.isInteger(slot) || slot < 1 || slot > 24) return;
    api<{ recorded: boolean; statuses: Record<string, Status> }>(`attendance/roll?classId=${encodeURIComponent(classId)}&date=${date}&period=${slot}`).then((roll) => {
      if (!active) return;
      mark(roll.statuses); setRecorded(roll.recorded); setReady(true); fail("");
    }, (problem) => { if (active) fail(problem.message); });
    return () => { active = false; };
  }, [classId, date, slot]);
  const missing = members.filter((member) => !marks[member.email]).length;
  async function save(event: FormEvent) {
    event.preventDefault();
    const having = (status: Status) => members.filter((m) => marks[m.email] === status).map((m) => m.email);
    wait(true); fail("");
    try {
      await api("attendance", { classId, date, period: slot, present: having("Present"), late: having("Late"), excused: having("Excused") });
      saved();
    } catch (problem) { fail(problem.message); wait(false); }
  }
  return (
    <form className="panel stack" onSubmit={save}>
      <h2>Take attendance</h2>
      <div className="split thirds">
        <label>Class<select name="classId" required value={classId} onChange={(e) => choose(e.target.value)}><option value="">Select class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Date<input type="date" name="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Period<input name="period" type="number" required min="1" max="24" value={period} onChange={(e) => setPeriod(e.target.value)} /></label>
      </div>
      {recorded && <p role="status" className="notice-line">This period already has a roll. Saving replaces it.</p>}
      {classId && ready && (members.length ? <>
        <div className="row">
          <small>{missing ? missing + " still to mark" : "Everyone is marked"}</small>
          <button type="button" onClick={() => mark(Object.fromEntries(members.map((m) => [m.email, marks[m.email] ?? "Present"])))}>Mark the rest present</button>
        </div>
        <ul className="roll">
          {members.map((member) => (
            <li key={member.email}>
              <span><strong>{member.name ?? member.email}</strong>{member.name && <small>{member.email}</small>}</span>
              <fieldset className="segmented" aria-label={"Attendance for " + (member.name ?? member.email)}>
                {statuses.map((status) => (
                  <label key={status}><input type="radio" name={"status-" + member.email} value={status} required checked={marks[member.email] === status} onChange={() => mark({ ...marks, [member.email]: status })} />{status}</label>
                ))}
              </fieldset>
            </li>
          ))}
        </ul>
      </> : <p>This class has no students yet. Add them on the Classes page.</p>)}
      {error && <div role="alert">{error}</div>}
      <div className="row"><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={busy || !ready || !members.length}>Save</button></div>
    </form>
  );
}

function TeacherAttendance() {
  const classes = useData<Class[]>("classes");
  const [chosen, choose] = useState("");
  const [taking, take] = useState(false);
  const classId = chosen || classes.data?.[0]?.id || "";
  const totals = useData<Total[]>(classId ? "attendance/summary?classId=" + encodeURIComponent(classId) : "");
  const rows = totals.data ?? [];
  const counted = rows.reduce((sum, row) => sum + row.total - row.excused, 0);
  const attended = rows.reduce((sum, row) => sum + row.present + row.late, 0);
  if (classes.error) return <div role="alert">{classes.error}</div>;
  if (!classes.data) return <Loading />;
  if (!classes.data.length) return <Empty Icon={GraduationCap} title="Create a class first">Attendance is taken class by class. Add one on the Classes page.</Empty>;
  return (
    <div className="stack">
      <div className="tools">
        <label className="inline">Class<select aria-label="Show class" value={classId} onChange={(e) => choose(e.target.value)}>{classes.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <button disabled={!rows.length} onClick={() => download("attendance/export?classId=" + encodeURIComponent(classId))}><Download />Download (CSV)</button>
        {!taking && <button className="primary" onClick={() => take(true)}><Plus />Take attendance</button>}
      </div>
      {taking && <Roll classes={classes.data} initial={classId} close={() => take(false)} saved={() => { take(false); totals.reload(); }} />}
      {totals.error && <div role="alert">{totals.error}</div>}
      {!totals.data && !totals.error && <Loading />}
      {totals.data && !rows.length && !taking && <Empty Icon={GraduationCap} title="No attendance yet">Take the first roll to start following this class.</Empty>}
      {rows.length > 0 && <>
        <div className="stats">
          <Stat label="Class attendance" value={counted ? Math.round((attended * 100) / counted) : null} suffix="%" note="Present or late, leaving out excused" />
          <Stat label="Students below 75%" value={rows.filter((row) => row.rate != null && row.rate < 75).length} />
          <Stat label="Sessions recorded" value={Math.max(...rows.map((row) => row.total))} />
        </div>
        <section className="panel stack">
          <div className="row"><h2>Students</h2><Legend /></div>
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Student</th><th scope="col">Sessions</th><th scope="col">Late</th><th scope="col">Absent</th><th scope="col">Attendance</th></tr></thead>
            <tbody>{rows.map((row) => (
              <tr key={row.email}>
                <td data-label="Student"><strong>{row.name ?? row.email}</strong></td>
                <td data-label="Sessions"><StatusBar parts={parts(row)} /></td>
                <td data-label="Late" className="number">{row.late}</td><td data-label="Absent" className="number">{row.absent}</td>
                <td data-label="Attendance" className="number"><strong>{row.rate == null ? "—" : Math.round(row.rate) + "%"}</strong>{row.rate != null && row.rate < 75 && <span className="pill warning">Low</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </section>
      </>}
    </div>
  );
}

function StudentAttendance() {
  const totals = useData<Total[]>("attendance/summary");
  const records = useData<Entry[]>("attendance");
  const error = totals.error || records.error;
  if (error) return <div role="alert">{error}</div>;
  if (!totals.data || !records.data) return <Loading />;
  if (!totals.data.length) return <Empty Icon={GraduationCap} title="No attendance yet">Your record appears after your teacher takes the first roll.</Empty>;
  return (
    <div className="stack">
      <div className="cards">
        {totals.data.map((row) => (
          <Tilt key={row.classId} className="attendance-card">
            <h2>{row.className}</h2>
            <strong className="figure">{row.rate == null ? "—" : Math.round(row.rate) + "%"}</strong>
            <StatusBar parts={parts(row)} />
            <small>{parts(row).filter((part) => part.value).map((part) => part.value + " " + part.name.toLowerCase()).join(", ")}</small>
            {row.rate != null && row.rate < 75 && <span className="pill warning">Below 75%</span>}
          </Tilt>
        ))}
      </div>
      <Legend />
      <section className="panel stack">
        <h2>Every session</h2>
        <div className="table-wrap"><table>
          <thead><tr><th scope="col">Date</th><th scope="col">Class</th><th scope="col">Period</th><th scope="col">Status</th></tr></thead>
          <tbody>{records.data.map((row) => <tr key={row.id}><td data-label="Date">{day(row.date)}</td><td data-label="Class">{row.title ?? row.name}</td><td data-label="Period" className="number">{row.period}</td><td data-label="Status"><span className={"pill status-" + row.status.toLowerCase()}>{row.status}</span></td></tr>)}</tbody>
        </table></div>
      </section>
    </div>
  );
}

export default function Attendance({ teacher }: { teacher: boolean }) {
  return teacher ? <TeacherAttendance /> : <StudentAttendance />;
}
