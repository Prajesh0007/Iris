import { locale } from "./language";
import { useEffect, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { Download, Flame, GraduationCap, Plus, QrCode } from "lucide-react";
import { CheckInScreen } from "./Activities";
import { api, download, useData, because } from "./api";
import { StatusBar } from "./charts";
import { useFeatures } from "./features";
import { LeaveRequests, MyLeave } from "./Leave";
import { Avatar } from "./photos";
import { Chips, Empty, Loading, Modal, Section, Stat, Tilt } from "./ui";

const statuses = ["Present", "Late", "Absent", "Excused"] as const;
type Status = (typeof statuses)[number];
type Counts = { present: number; late: number; absent: number; excused: number };
type Member = { email: string; name?: string | null };
type Class = { id: string; name: string; students?: Member[]; term: string; startsOn: string | null; endsOn: string | null; minimum: number };
type Total = Counts & { classId: string; className: string; email: string; name?: string | null; total: number; rate: number | null };
type Entry = { id: string; email: string; date: string; period: number; status: Status; classId: string; name: string; topic?: string | null };

const none = (): Counts => ({ present: 0, late: 0, absent: 0, excused: 0 });
const tones = { present: "present", late: "late", absent: "absent", excused: "excused" } as const;
const keys = Object.keys(tones) as (keyof Counts)[];
const parts = (row: Counts) => keys.map((key) => ({ name: key[0].toUpperCase() + key.slice(1), value: row[key], tone: tones[key] }));
const say = (row: Counts) => keys.filter((key) => row[key]).map((key) => row[key] + " " + key).join(", ");
/** Late counts as attended. Excused sessions count neither way. */
const counted = (row: Counts) => row.present + row.late + row.absent;
const rateOf = (row: Counts) => (counted(row) ? ((row.present + row.late) * 100) / counted(row) : null);
function tally(entries: Entry[]) {
  const sum = none();
  for (const entry of entries) sum[entry.status.toLowerCase() as keyof Counts]++;
  return sum;
}
const day = (value: string, weekday: "short" | "long" = "short") => new Date(value + "T00:00").toLocaleDateString(locale(), { weekday, day: "numeric", month: weekday === "long" ? "long" : "short", year: "numeric" });
const iso = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const today = () => iso(new Date());

/** How many sessions can still be missed, or must be attended, to stay at the minimum. */
function advice(row: Counts, minimum: number) {
  const total = counted(row), attended = row.present + row.late;
  if (!total || !minimum) return "";
  if (attended * 100 >= minimum * total) {
    const spare = Math.floor((attended * 100) / minimum - total);
    return spare ? `You can miss ${spare} more ${spare === 1 ? "session" : "sessions"} and stay at ${minimum}%.` : `Missing the next session would take you below ${minimum}%.`;
  }
  if (minimum === 100) return "You can no longer reach 100%.";
  const needed = Math.ceil((minimum * total - 100 * attended) / (100 - minimum));
  return `Attend the next ${needed} ${needed === 1 ? "session" : "sessions"} to reach ${minimum}%.`;
}

function Legend() {
  return <ul className="legend" aria-hidden="true">{keys.map((key) => <li key={key}><i className={"tone-" + tones[key]} />{key[0].toUpperCase() + key.slice(1)}</li>)}<li><i className="tone-none" />No class</li></ul>;
}

/** One square per day. A day with mixed marks is striped in proportion, so nothing is hidden by an average. */
export function HeatCalendar({ days, from, to, selected, select, label }: {
  days: Map<string, Counts>;
  from: string;
  to: string;
  selected?: string;
  select: (date: string) => void;
  label: string;
}) {
  const months: Date[] = [];
  const last = new Date(to + "T00:00");
  for (let month = new Date(from.slice(0, 7) + "-01T00:00"); month <= last && months.length < 24; month = new Date(month.getFullYear(), month.getMonth() + 1, 1))
    // Holidays between semesters would only add empty months to scroll past.
    if ([...days.keys()].some((date) => date.startsWith(iso(month).slice(0, 7)))) months.push(month);
  const now = today();
  function fill(row: Counts) {
    const total = keys.reduce((sum, key) => sum + row[key], 0);
    let at = 0;
    const stops = keys.filter((key) => row[key]).map((key) => {
      const start = at;
      at += (row[key] * 100) / total;
      return `var(--${tones[key]}) ${start}% ${at}%`;
    });
    return `linear-gradient(135deg, ${stops.join(", ")})`;
  }
  return (
    <div className="heat" role="group" aria-label={label}>
      {months.map((month) => {
        const lead = (month.getDay() + 6) % 7, length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
        return (
          <div className="heat-month" key={month.getTime()}>
            <strong>{month.toLocaleDateString(locale(), { month: "short", year: "numeric" })}</strong>
            <div>
              {Array.from({ length: lead }, (_, n) => <span key={"gap" + n} />)}
              {Array.from({ length }, (_, n) => {
                const date = iso(new Date(month.getFullYear(), month.getMonth(), n + 1));
                const row = days.get(date);
                return row
                  ? <button type="button" key={date} style={{ background: fill(row) }} aria-pressed={selected === date} aria-label={`${day(date, "long")}: ${say(row)}`} title={`${day(date)}: ${say(row)}`} onClick={() => select(date)}>{n + 1}</button>
                  : <span key={date} className={date === now ? "heat-today" : ""}>{n + 1}</span>;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The period to draw: the class dates if they are set, stretched to include every record. */
function range(dates: string[], groups: Class[]) {
  const starts = groups.map((g) => g.startsOn).filter(Boolean) as string[], ends = groups.map((g) => g.endsOn).filter(Boolean) as string[];
  const all = [...dates, ...starts].sort(), until = [...dates, ...ends.map((end) => (end > today() ? today() : end))].sort();
  return { from: all[0] ?? today(), to: until.at(-1) && until.at(-1)! >= (all[0] ?? "") ? until.at(-1)! : today() };
}
function byDate(entries: Entry[]) {
  const days = new Map<string, Counts>();
  for (const entry of entries) {
    const row = days.get(entry.date) ?? none();
    row[entry.status.toLowerCase() as keyof Counts]++;
    days.set(entry.date, row);
  }
  return days;
}

/** Every session on one day, coloured by its mark. */
function DaySessions({ date, entries }: { date: string; entries: Entry[] }) {
  const rows = entries.filter((entry) => entry.date === date).sort((a, b) => a.period - b.period);
  return (
    <section className="panel stack" aria-live="polite">
      <div className="row"><h2>{day(date, "long")}</h2><small>{say(tally(rows))}</small></div>
      <ul className="periods">
        {rows.map((entry) => (
          <li key={entry.id} className={"mark-" + entry.status.toLowerCase()}>
            <small>Period {entry.period}</small><strong>{entry.name}</strong><span>{entry.status}</span>{entry.topic && <small>{entry.topic}</small>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Ring({ value, minimum }: { value: number | null; minimum: number }) {
  const low = value != null && value < minimum;
  return (
    <div className={"ring" + (low ? " low" : "")} style={{ "--part": (value ?? 0) + "%" } as CSSProperties} role="img" aria-label={value == null ? "No attendance yet" : `Overall attendance ${Math.round(value)}%`}>
      <strong aria-hidden="true">{value == null ? "—" : Math.round(value) + "%"}</strong>
    </div>
  );
}

function StudentAttendance() {
  const records = useData<Entry[]>("attendance");
  const classes = useData<Class[]>("classes");
  const [term, chooseTerm] = useState("all");
  const [classId, choose] = useState("");
  const [picked, pick] = useState<string>();
  const error = records.error || classes.error;
  if (error) return <div role="alert">{error}</div>;
  if (!records.data || !classes.data) return <Loading />;
  if (!records.data.length) return <Empty Icon={GraduationCap} title="No attendance yet">Your record appears after your teacher takes the first roll.</Empty>;
  const known = new Map<string, Class>(classes.data.map((c) => [c.id, c]));
  const over = (id: string) => Boolean(known.get(id)?.endsOn && known.get(id)!.endsOn! < today());
  const termOf = (entry: Entry) => known.get(entry.classId)?.term || "No semester set";
  const terms = [...new Set<string>(records.data.map(termOf))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const inTerm = records.data.filter((entry) => term === "all" || termOf(entry) === term);
  const shown = inTerm.filter((entry) => !classId || entry.classId === classId);
  const groups = [...new Map<string, string>(inTerm.map((entry) => [entry.classId, entry.name])).entries()];
  const total = tally(shown), rate = rateOf(total);
  const strictest = Math.max(...groups.map(([id]) => known.get(id)?.minimum ?? 75));
  const minimum = classId ? known.get(classId)?.minimum ?? 75 : strictest;
  const only = classId || (groups.length === 1 ? groups[0][0] : "");
  const hint = only && !over(only) ? advice(total, minimum) : "";
  const dates = [...new Set<string>(shown.map((entry) => entry.date))].sort();
  const span = range(dates, classes.data.filter((c) => shown.some((entry) => entry.classId === c.id)));
  // Days in a row without an absence, counting back from the latest one.
  const days = byDate(shown);
  let streak = 0;
  for (const date of [...dates].reverse()) { if (days.get(date)!.absent) break; streak++; }
  const selected = picked && days.has(picked) ? picked : dates.at(-1);
  return (
    <div className="stack">
      <Chips label="Semester" value={term} choose={(value) => { chooseTerm(value); choose(""); pick(undefined); }} options={[{ value: "all", name: "All semesters" }, ...terms.map((name) => ({ value: name, name }))]} />
      <section className="panel attendance-top">
        <Ring value={rate} minimum={minimum} />
        <div className="stack">
          <h2>{term === "all" ? "Overall attendance" : term}{classId && ", " + known.get(classId)?.name}</h2>
          <StatusBar parts={parts(total)} />
          <p>{say(total)}, across {dates.length} {dates.length === 1 ? "day" : "days"}.</p>
          {hint && <p className={rate != null && rate < minimum ? "notice-line warn" : "notice-line"}>{hint}</p>}
          {streak > 1 && <small className="timing"><Flame aria-hidden="true" />{streak} days in a row without an absence</small>}
        </div>
      </section>
      {term === "all" && terms.length > 1 && (
        <section className="panel stack">
          <h2>Semester by semester</h2>
          <ul className="bars">{terms.map((name) => {
            const row = tally(records.data!.filter((entry) => termOf(entry) === name)), value = rateOf(row);
            return <li key={name} title={say(row)}><span>{name}</span><div><b style={{ width: (value ?? 0) + "%" }} /></div><strong>{value == null ? "—" : Math.round(value) + "%"}</strong></li>;
          })}</ul>
        </section>
      )}
      <section className="panel stack">
        <div className="row">
          <h2>Day by day</h2>
          {groups.length > 1 && <label className="inline">Class<select aria-label="Show class" value={classId} onChange={(e) => { choose(e.target.value); pick(undefined); }}><option value="">All classes</option>{groups.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>}
        </div>
        <small>Choose a day to see each class.</small>
        <HeatCalendar label="Your attendance by day" days={days} {...span} selected={selected} select={pick} />
        <Legend />
      </section>
      {selected && <DaySessions date={selected} entries={shown} />}
      <section className="shelf">
        <h2>By class</h2>
        <div className="cards">
          {groups.map(([id, name]) => {
            const row = tally(inTerm.filter((entry) => entry.classId === id)), value = rateOf(row), needed = known.get(id)?.minimum ?? 75;
            return (
              <Tilt key={id} className="attendance-card">
                <h3>{name}</h3>
                <strong className="figure">{value == null ? "—" : Math.round(value) + "%"}</strong>
                <StatusBar parts={parts(row)} />
                <small>{say(row)}</small>
                {value != null && value < needed && <span className="pill warning">Below {needed}%</span>}
                {!over(id) && <small>{advice(row, needed)}</small>}
              </Tilt>
            );
          })}
        </div>
      </section>
      <details className="panel">
        <summary>Every session as a list</summary>
        <div className="table-wrap"><table>
          <thead><tr><th scope="col">Date</th><th scope="col">Class</th><th scope="col">Period</th><th scope="col">Topic</th><th scope="col">Status</th></tr></thead>
          <tbody>{shown.map((row) => <tr key={row.id}><td data-label="Date">{day(row.date)}</td><td data-label="Class">{row.name}</td><td data-label="Period" className="number">{row.period}</td><td data-label="Topic">{row.topic || "—"}</td><td data-label="Status"><span className={"pill status-" + row.status.toLowerCase()}>{row.status}</span></td></tr>)}</tbody>
        </table></div>
      </details>
    </div>
  );
}

function Roll({ classes, initial, close, saved }: { classes: Class[]; initial: string; close: () => void; saved: (classId: string, date: string) => void }) {
  const upgraded = useFeatures();
  const [classId, choose] = useState(initial);
  const [date, setDate] = useState(today);
  const [period, setPeriod] = useState("1");
  const [topic, setTopic] = useState("");
  const [marks, mark] = useState<Record<string, Status>>({});
  const [recorded, setRecorded] = useState(false);
  const [ready, setReady] = useState(false);
  const [away, setAway] = useState<string[]>([]);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [scanning, scan] = useState(false);
  const members = classes.find((c) => c.id === classId)?.students ?? [];
  const slot = Number(period);
  useEffect(() => {
    // Load what is already saved, so a correction never starts from a blank roll.
    let active = true;
    mark({}); setRecorded(false); setReady(false); setTopic("");
    if (!classId || !date || !Number.isInteger(slot) || slot < 1 || slot > 24) return;
    api<{ recorded: boolean; statuses: Record<string, Status>; topic: string; leave: string[]; checkedIn: string[] }>(`attendance/roll?classId=${encodeURIComponent(classId)}&date=${date}&period=${slot}`).then((roll) => {
      if (!active) return;
      setAway(roll.leave);
      mark({ ...Object.fromEntries(roll.leave.map((email) => [email, "Excused" as Status])), ...Object.fromEntries(roll.checkedIn.map((email) => [email, "Present" as Status])), ...roll.statuses }); setTopic(roll.topic); setRecorded(roll.recorded); setReady(true); fail("");
    }, (problem) => { if (active) fail(problem.message); });
    return () => { active = false; };
  }, [classId, date, slot]);
  const having = (status: Status) => members.filter((m) => marks[m.email] === status).map((m) => m.email);
  const missing = members.filter((member) => !marks[member.email]).length;
  async function save(event: FormEvent) {
    event.preventDefault();
    wait(true); fail("");
    try {
      await api("attendance", { classId, date, period: slot, present: having("Present"), late: having("Late"), excused: having("Excused"), topic });
      saved(classId, date);
    } catch (problem) { fail(because(problem)); wait(false); }
  }
  return (
    <form className="stack record-form" onSubmit={save}>
      <Section title="Session" about="One roll for each class period.">
        <div className="split thirds">
          <label>Class<select name="classId" required value={classId} onChange={(e) => choose(e.target.value)}><option value="">Select class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>Date<input type="date" name="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label>Period<input name="period" type="number" required min="1" max="24" value={period} onChange={(e) => setPeriod(e.target.value)} /></label>
        </div>
        {upgraded && <label>What you taught (optional)<input name="topic" maxLength={200} value={topic} onChange={(e) => setTopic(e.target.value)} /><small>Students who missed it can see what to catch up on.</small></label>}
        {recorded && <p role="status" className="notice-line">This period already has a roll. Saving replaces it.</p>}
      </Section>
      {classId && ready && (members.length ? (
        <section className="panel stack">
          <div className="row">
            <div><h2>Roll</h2><small aria-live="polite">{missing ? missing + " still to mark" : "Everyone is marked"}</small></div>
            <ul className="legend">{statuses.map((status) => <li key={status}><i className={"tone-" + status.toLowerCase()} />{having(status).length} {status.toLowerCase()}</li>)}</ul>
            {upgraded && <button type="button" onClick={() => scan(true)}><QrCode aria-hidden="true" />Students scan a code</button>}
            {having("Present").length > 0 && missing > 0 && <button type="button" onClick={() => mark(Object.fromEntries(members.map((m) => [m.email, marks[m.email] ?? "Absent"])))}>Mark the rest absent</button>}
            <button type="button" onClick={() => mark(Object.fromEntries(members.map((m) => [m.email, marks[m.email] ?? "Present"])))}>Mark the rest present</button>
          </div>
          <ul className="roll">
            {members.map((member) => (
              <li key={member.email}>
                <span className="person"><Avatar email={member.email} name={member.name} size={42} /><span><strong>{member.name ?? member.email}</strong>{member.name && <small>{member.email}</small>}{away.includes(member.email.toLowerCase()) && <small>On approved leave</small>}</span></span>
                <fieldset className="segmented" aria-label={"Attendance for " + (member.name ?? member.email)}>
                  {statuses.map((status) => (
                    <label key={status} className={"mark-" + status.toLowerCase()}><input type="radio" name={"status-" + member.email} value={status} required checked={marks[member.email] === status} onChange={() => mark({ ...marks, [member.email]: status })} />{status}</label>
                  ))}
                </fieldset>
              </li>
            ))}
          </ul>
        </section>
      ) : <p>This class has no students yet. Add them on the Classes page.</p>)}
      {scanning && <CheckInScreen classId={classId} name={classes.find((c) => c.id === classId)!.name} date={date} period={slot} close={(emails) => {
        scan(false);
        // Anyone already marked by hand keeps that mark, unless it was absent.
        mark((current) => ({ ...current, ...Object.fromEntries(members.filter((m) => emails.includes(m.email.toLowerCase()) && (!current[m.email] || current[m.email] === "Absent")).map((m) => [m.email, "Present" as Status])) }));
      }} />}
      {error && <div role="alert">{error}</div>}
      <div className="row composer-footer"><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={busy || !ready || !members.length}>Save</button></div>
    </form>
  );
}

/** The whole class on one day: a row for each student and a square for each period. */
function DaySheet({ classId, date }: { classId: string; date: string }) {
  const { data, error } = useData<{ marks: { email: string; name: string | null; period: number; status: Status }[]; topics: Record<string, string> }>(`attendance/day?classId=${encodeURIComponent(classId)}&date=${date}`);
  if (error) return <div role="alert">{error}</div>;
  if (!data) return <Loading />;
  const periods = [...new Set<number>(data.marks.map((m) => m.period))].sort((a, b) => a - b);
  const people = [...new Map<string, Member>(data.marks.map((m) => [m.email, m])).values()].sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email));
  return (
    <section className="panel stack" aria-live="polite">
      <h2>{day(date, "long")}</h2>
      <div className="table-wrap"><table className="sheet">
        <thead><tr><th scope="col">Student</th>{periods.map((period) => <th scope="col" key={period} title={data.topics[period]}>Period {period}{data.topics[period] && <small>{data.topics[period]}</small>}</th>)}</tr></thead>
        <tbody>{people.map((person) => (
          <tr key={person.email}>
            <th scope="row"><span className="person"><Avatar email={person.email} name={person.name} size={28} /><span>{person.name ?? person.email}</span></span></th>
            {periods.map((period) => {
              const mark = data.marks.find((m) => m.email === person.email && m.period === period);
              return <td key={period}>{mark ? <span className={"square mark-" + mark.status.toLowerCase()}>{mark.status}</span> : "—"}</td>;
            })}
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  );
}

function StudentRecord({ row, group, close }: { row: Total; group: Class; close: () => void }) {
  const { data, error } = useData<Entry[]>(`attendance?classId=${encodeURIComponent(group.id)}&email=${encodeURIComponent(row.email)}`);
  const [picked, pick] = useState<string>();
  const days = byDate(data ?? []), dates = [...days.keys()].sort(), selected = picked ?? dates.at(-1);
  return (
    <Modal title={"Attendance for " + (row.name ?? row.email)} close={close}>
      <div className="person"><Avatar email={row.email} name={row.name} size={52} /><span><strong>{row.name ?? row.email}</strong><small>{say(row)}{row.rate != null && `, ${Math.round(row.rate)}%`}</small></span></div>
      {error && <div role="alert">{error}</div>}
      {!data ? !error && <Loading /> : <><HeatCalendar label={"Attendance by day for " + (row.name ?? row.email)} days={days} {...range(dates, [group])} selected={selected} select={pick} /><Legend />{selected && <DaySessions date={selected} entries={data} />}</>}
      <div><button onClick={close}>Close</button></div>
    </Modal>
  );
}

function TeacherAttendance() {
  const classes = useData<Class[]>("classes");
  const [chosen, choose] = useState("");
  const [taking, take] = useState(false);
  const [picked, pick] = useState<string>();
  const [student, open] = useState<Total>();
  const [show, setShow] = useState("all");
  const group = classes.data?.find((c) => c.id === chosen) ?? classes.data?.[0];
  const classId = group?.id ?? "";
  const totals = useData<Total[]>(classId ? "attendance/summary?classId=" + encodeURIComponent(classId) : "");
  const history = useData<(Counts & { date: string })[]>(classId ? "attendance/days?classId=" + encodeURIComponent(classId) : "");
  const rows = totals.data ?? [];
  const minimum = group?.minimum ?? 75;
  const low = rows.filter((row) => row.rate != null && row.rate < minimum);
  const all = rows.reduce((sum, row) => { for (const key of keys) sum[key] += row[key]; return sum; }, none());
  if (classes.error) return <div role="alert">{classes.error}</div>;
  if (!classes.data) return <Loading />;
  if (!group) return <Empty Icon={GraduationCap} title="Create a class first">Attendance is taken class by class. Add one on the Classes page.</Empty>;
  if (taking) return <Roll classes={classes.data} initial={classId} close={() => take(false)} saved={(id, date) => { choose(id); pick(date); take(false); totals.reload(); history.reload(); }} />;
  const days = new Map<string, Counts>((history.data ?? []).map((row) => [row.date, row]));
  const dates = [...days.keys()], selected = picked && days.has(picked) ? picked : dates.at(-1);
  const visible = show === "low" ? low : rows;
  return (
    <div className="stack">
      <div className="tools">
        <label className="inline">Class<select aria-label="Show class" value={classId} onChange={(e) => { choose(e.target.value); pick(undefined); }}>{classes.data.map((c) => <option key={c.id} value={c.id}>{c.name}{c.term && ", " + c.term}</option>)}</select></label>
        <button disabled={!rows.length} onClick={() => download("attendance/export?classId=" + encodeURIComponent(classId))}><Download aria-hidden="true" />Download (CSV)</button>
        <button className="primary" onClick={() => take(true)}><Plus aria-hidden="true" />Take attendance</button>
      </div>
      {(totals.error || history.error) && <div role="alert">{totals.error || history.error}</div>}
      {!totals.data && !totals.error && <Loading />}
      {totals.data && !rows.length && <Empty Icon={GraduationCap} title="No attendance yet">Take the first roll to start following this class.</Empty>}
      {rows.length > 0 && <>
        <div className="stats">
          <Stat label="Class attendance" value={rateOf(all) == null ? null : Math.round(rateOf(all)!)} suffix="%" note="Present or late, leaving out excused" />
          <Stat label={`Students below ${minimum}%`} value={low.length} />
          <Stat label="Days recorded" value={dates.length} />
          <Stat label="Sessions recorded" value={Math.max(...rows.map((row) => row.total))} />
        </div>
        {dates.length > 0 && <section className="panel stack">
          <h2>Day by day</h2>
          <small>Each square shows how the class was split. Choose a day to see every student.</small>
          <HeatCalendar label={"Attendance by day for " + group.name} days={days} {...range(dates, [group])} selected={selected} select={pick} />
          <Legend />
        </section>}
        {selected && <DaySheet key={classId + selected} classId={classId} date={selected} />}
        <section className="panel stack">
          <div className="row"><h2>Students</h2><Chips label="Show students" value={show} choose={setShow} options={[{ value: "all", name: "Everyone", count: rows.length }, { value: "low", name: `Below ${minimum}%`, count: low.length }]} /></div>
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Student</th><th scope="col">Sessions</th><th scope="col">Late</th><th scope="col">Absent</th><th scope="col">Attendance</th></tr></thead>
            <tbody>{visible.map((row) => (
              <tr key={row.email}>
                <td data-label="Student"><button className="link person" onClick={() => open(row)}><Avatar email={row.email} name={row.name} size={30} />{row.name ?? row.email}</button></td>
                <td data-label="Sessions"><StatusBar parts={parts(row)} /></td>
                <td data-label="Late" className="number">{row.late}</td><td data-label="Absent" className="number">{row.absent}</td>
                <td data-label="Attendance" className="number"><strong>{row.rate == null ? "—" : Math.round(row.rate) + "%"}</strong>{row.rate != null && row.rate < minimum && <span className="pill warning">Low</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </section>
      </>}
      {student && <StudentRecord row={student} group={group} close={() => open(undefined)} />}
    </div>
  );
}

export default function Attendance({ teacher }: { teacher: boolean }) {
  const upgraded = useFeatures();
  const [tab, choose] = useState<"roll" | "leave">("roll");
  const [answers, count] = useState(0);
  if (!teacher) return <div className="stack">{upgraded && <MyLeave />}<StudentAttendance /></div>;
  return (
    <div className="stack">
      {upgraded && <Chips<"roll" | "leave"> label="Attendance or leave" value={tab} choose={choose} options={[{ value: "roll", name: "Attendance" }, { value: "leave", name: "Leave requests" }]} />}
      {tab === "leave" ? <LeaveRequests answered={() => count(answers + 1)} /> : <TeacherAttendance key={answers} />}
    </div>
  );
}
