import { locale } from "./language";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { AlertTriangle, ArrowRight, CalendarDays, CalendarOff, Check, ClipboardList, Eye, FileText, GraduationCap, LayoutGrid, ListChecks, PenLine, Plus, RotateCcw, Users, Video } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, percent, useData, when, because } from "./api";
import type { User } from "./api";
import { stateOf } from "./Assessments";
import { Board } from "./Board";
import type { Widget } from "./Board";
import { place, settle } from "./grid";
import type { Cell } from "./grid";
import { Bars, Columns, Trend } from "./charts";
import type { Page } from "./pages";
import { StoredPaper } from "./PaperView";
import Scene from "./Scene";
import { useFeatures } from "./features";
import { Chips, Loading, Stat, until, useNow } from "./ui";

type Exam = Parameters<typeof stateOf>[0] & { writing?: number; handedIn?: number };
type Result = { id: string; examId?: string; title: string; status: string; score: number | null; maximum: number; submittedAt?: string; replaced?: boolean };
type Agenda = { id: string; title: string; deadline?: string; date?: string };
type Slot = { classId: string; name: string; weekday: number; starts: string; ends: string; room: string; mine?: boolean };
type Total = { classId: string; className: string; email: string; present: number; late: number; excused: number; total: number; rate: number | null };
type Class = { id: string; name: string; minimum: number; locked?: boolean; students?: unknown[] };

const starting: Record<"teacher" | "student", Cell[]> = {
  teacher: [
    { id: "now", x: 0, y: 0, w: 8, h: 3 }, { id: "marking", x: 8, y: 0, w: 2, h: 1 }, { id: "students", x: 10, y: 0, w: 2, h: 1 }, { id: "average", x: 8, y: 1, w: 2, h: 1 }, { id: "drafts", x: 10, y: 1, w: 2, h: 1 },
    { id: "attention", x: 8, y: 2, w: 4, h: 4 }, { id: "exams", x: 0, y: 3, w: 8, h: 4 }, { id: "agenda", x: 8, y: 6, w: 4, h: 4 }, { id: "scores", x: 0, y: 7, w: 8, h: 3 },
  ],
  student: [
    { id: "now", x: 0, y: 0, w: 8, h: 3 }, { id: "open", x: 8, y: 0, w: 2, h: 1 }, { id: "submitted", x: 10, y: 0, w: 2, h: 1 }, { id: "average", x: 8, y: 1, w: 2, h: 1 }, { id: "rate", x: 10, y: 1, w: 2, h: 1 },
    { id: "attention", x: 8, y: 2, w: 4, h: 4 }, { id: "upcoming", x: 0, y: 3, w: 4, h: 3 }, { id: "agenda", x: 4, y: 3, w: 4, h: 3 }, { id: "results", x: 0, y: 6, w: 12, h: 3 },
  ],
};
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (at: Date) => at.toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** One number with its icon in a round badge. */
function Tile({ Icon, ...rest }: { Icon: LucideIcon; label: string; value?: number | null; suffix?: string; note?: string }) {
  return <div className="tile"><Stat {...rest} /><i aria-hidden="true"><Icon /></i></div>;
}

type Moment = { key: string; at: number; end: number; title: string; about: string; page: Page };
/** Today in one line: lessons, exams, interviews and deadlines, with a mark on what is happening now. */
function Today({ items, now, go }: { items: Moment[]; now: number; go: (page: Page) => void }) {
  return (
    <section className="today" aria-label="Today">
      <strong>Today</strong>
      <span className="today-date"><CalendarDays aria-hidden="true" />{new Date(now).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" })}</span>
      {!items.length ? <p>Nothing scheduled.</p> : (
        <ul tabIndex={0} aria-label="Schedule for today">{items.map((item) => (
          <li key={item.key} className={item.end <= now ? "is-over" : item.at <= now ? "is-now" : ""}>
            <button onClick={() => go(item.page)}><strong>{item.title}</strong><span>{clock(new Date(item.at))}{item.about && ", " + item.about}</span>{item.at <= now && item.end > now && <em>Now</em>}</button>
          </li>
        ))}</ul>
      )}
    </section>
  );
}

export default function Dashboard({ user, go }: { user: User; go: (page: Page) => void }) {
  const now = useNow();
  const teacher = user.role === "teacher", role = teacher ? "teacher" : "student", upgraded = useFeatures();
  const stored = useData<{ cells: Cell[] | null }>(upgraded ? "dashboard" : "");
  const exams = useData<Exam[]>("exams"), results = useData<Result[]>("submissions"), tasks = useData<(Agenda & { locked?: boolean; allowLate?: boolean })[]>("tasks"), events = useData<Agenda[]>("academic-events");
  const attendance = useData<Total[]>("attendance/summary"), classes = useData<Class[]>("classes"), work = useData<{ taskId: string; score: number | null }[]>("task-submissions");
  const interviews = useData<{ id: string; title: string; startsAt: string; minutes: number; state: string }[]>(upgraded ? "live" : "");
  const lessons = useData<Slot[]>(upgraded ? "timetable" : ""), leave = useData<{ state: string }[]>(upgraded && teacher ? "leave" : "");
  const [cells, setCells] = useState<Cell[]>();
  const [arranging, arrange] = useState(false);
  const [viewing, view] = useState("");
  const [filter, choose] = useState("All");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);

  const list = exams.data ?? [];
  // An attempt that was taken again no longer counts.
  const finished = (results.data ?? []).filter((r) => !r.replaced);
  const live = list
    .filter((e) => !e.finished && !e.practice && e.publicationState === "published" && !(e.closesAt && e.closesAt <= now))
    .sort((a, b) => (a.deadline ? 0 : 1) - (b.deadline ? 0 : 1) || (Date.parse(a.startTime ?? "") || 0) - (Date.parse(b.startTime ?? "") || 0));
  const open = live.filter((e) => !e.startTime || Date.parse(e.startTime) <= now);
  const agenda = [
    ...(tasks.data ?? []).map((item) => ({ ...item, page: "Assignments" as const })),
    ...(events.data ?? []).map((item) => ({ ...item, page: "Calendar" as const })),
    ...(interviews.data ?? []).filter((item) => item.state === "scheduled").map((item) => ({ ...item, date: item.startsAt, page: "Interviews" as const })),
  ].map((item: Agenda & { page: Page }) => ({ ...item, at: Date.parse(item.deadline ?? item.date ?? "") })).filter((item) => item.at > now).sort((a, b) => a.at - b.at);
  const graded = finished.filter((r) => r.status === "Graded" && r.maximum > 0);
  const scores = graded.map((r) => percent(r.score!, r.maximum));
  const mean = (values: number[]) => (values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null);
  const pending = finished.filter((r) => r.status === "Pending review").length;
  const own = (classes.data ?? []).filter((c) => !c.locked), least = new Map((classes.data ?? []).map((c) => [c.id, c.minimum ?? 75]));
  const marks = (attendance.data ?? []).filter((row) => !teacher || own.some((c) => c.id === row.classId));
  const counted = marks.reduce((sum, row) => sum + row.total - row.excused, 0), attended = marks.reduce((sum, row) => sum + row.present + row.late, 0);
  const low = marks.filter((row) => row.rate != null && row.rate < least.get(row.classId)!);
  const running = live.find((e) => e.deadline), writing = teacher ? live.find((e) => e.writing) : undefined;
  const meeting = interviews.data?.find((item) => item.state === "live");
  const handed = new Set((work.data ?? []).map((s) => s.taskId));

  const start = new Date(now).setHours(0, 0, 0, 0), end = start + 86400000, weekday = (new Date(now).getDay() + 6) % 7;
  const today: Moment[] = [
    ...(lessons.data ?? []).filter((s) => s.weekday === weekday && s.mine !== false).map((s) => ({ key: "l" + s.classId + s.starts, at: start + minutes(s.starts) * 60000, end: start + minutes(s.ends) * 60000, title: s.name, about: s.room, page: "Timetable" as Page })),
    ...live.filter((e) => e.startTime).map((e) => ({ key: "e" + e.id, at: Date.parse(e.startTime), end: Date.parse(e.startTime) + e.durationMinutes * 60000, title: e.title, about: e.kind === "exam" ? "exam opens" : "interview opens", page: (e.kind === "exam" ? "Exams" : "Interviews") as Page })),
    ...(interviews.data ?? []).filter((i) => i.state !== "ended").map((i) => ({ key: "i" + i.id, at: Date.parse(i.startsAt), end: Date.parse(i.startsAt) + i.minutes * 60000, title: i.title, about: "live interview", page: "Interviews" as Page })),
    ...(tasks.data ?? []).map((t) => ({ key: "t" + t.id, at: Date.parse(t.deadline!), end: Date.parse(t.deadline!), title: t.title, about: "due", page: "Assignments" as Page })),
    ...(events.data ?? []).map((e) => ({ key: "v" + e.id, at: Date.parse(e.date!), end: Date.parse(e.date!) + 3600000, title: e.title, about: "event", page: "Calendar" as Page })),
  ].filter((item) => item.at >= start && item.at < end).sort((a, b) => a.at - b.at);

  let headline = teacher ? "No exam answers need marking." : "Nothing is due right now.";
  let action: { text: string; page: Page } = teacher ? { text: "Manage exams", page: "Exams" } : { text: "Browse exams", page: "Exams" };
  if (meeting) {
    headline = `${meeting.title} is happening now.`;
    action = { text: "Join the interview", page: "Interviews" };
  } else if (writing) {
    headline = `${writing.title} is being written.`;
    action = { text: "Follow it live", page: writing.kind === "exam" ? "Exams" : "Interviews" };
  } else if (running) {
    headline = `${running.title} is still running.`;
    action = { text: "Go back to it", page: running.kind === "exam" ? "Exams" : "Interviews" };
  } else if (teacher && pending) {
    headline = pending === 1 ? "1 response needs your marks." : pending + " responses need your marks.";
    action = { text: "Mark responses", page: "Results" };
  } else if (!teacher && open.length) {
    headline = open.length === 1 ? `${open[0].title} is open.` : open.length + " assessments are open.";
    action = { text: "Browse exams", page: open.every((e) => e.kind === "interview") ? "Interviews" : "Exams" };
  } else if (!teacher && agenda.length) {
    headline = `Coming up in ${until(agenda[0].at, now)}: ${agenda[0].title}`;
    action = { text: agenda[0].page === "Calendar" ? "Open the calendar" : agenda[0].page === "Interviews" ? "See interviews" : "See assignments", page: agenda[0].page };
  }
  const recent = scores.slice(0, 5).reverse();

  // Everything here comes from plain rules, so each line can say exactly why it is shown.
  const attention: { key: string; Icon: LucideIcon; title: string; about: string; page: Page }[] = [];
  const need = (count: number, key: string, Icon: LucideIcon, one: string, many: string, about: string, page: Page) => { if (count) attention.push({ key, Icon, title: count === 1 ? one : `${count} ${many}`, about, page }); };
  if (teacher) {
    const mine = new Set((tasks.data ?? []).filter((t) => !t.locked).map((t) => t.id));
    need(pending, "marks", PenLine, "1 exam answer to mark", "exam answers to mark", "Students are waiting for their score.", "Results");
    need((work.data ?? []).filter((s) => s.score == null && mine.has(s.taskId)).length, "work", ClipboardList, "1 assignment to grade", "assignments to grade", "Handed in and not graded yet.", "Assignments");
    need((leave.data ?? []).filter((r) => r.state === "pending").length, "leave", CalendarOff, "1 leave request", "leave requests", "Waiting for your answer.", "Attendance");
    need(new Set(low.map((row) => row.email)).size, "low", AlertTriangle, "1 student below the attendance minimum", "students below the attendance minimum", "In the classes you manage.", "Attendance");
  } else {
    need(open.length, "open", FileText, "1 assessment is open", "assessments are open", running ? "One is still running." : "Start when you’re ready.", open.every((e) => e.kind === "interview") && open.length ? "Interviews" : "Exams");
    need((tasks.data ?? []).filter((t) => !handed.has(t.id) && Date.parse(t.deadline!) > now && Date.parse(t.deadline!) < now + 3 * 86400000).length, "due", ClipboardList, "1 assignment is due soon", "assignments are due soon", "In the next three days.", "Assignments");
    need(low.length, "low", AlertTriangle, `Attendance is low in ${low[0]?.className}`, "classes with low attendance", "Below what your teacher asks for.", "Attendance");
  }

  const averages = new Map<string, number[]>();
  for (const r of graded) if (r.examId) averages.set(r.examId, [...(averages.get(r.examId) ?? []), percent(r.score!, r.maximum)]);
  const kinds = ["All", "Open", "Draft", "Closed"];
  const papers = list.filter((e) => filter === "All" || stateOf(e, now) === filter);
  const spread = Array.from({ length: 10 }, (_, n) => ({ name: String(n * 10), detail: `${n * 10} to ${n === 9 ? 100 : n * 10 + 9}%`, value: scores.filter((score) => Math.min(9, Math.floor(score / 10)) === n).length }));
  const rates = own.map((c) => { const rows = marks.filter((row) => row.classId === c.id), base = rows.reduce((sum, row) => sum + row.total - row.excused, 0); return { name: c.name, value: base ? Math.round((rows.reduce((sum, row) => sum + row.present + row.late, 0) * 100) / base) : null, detail: `${c.students?.length ?? 0} students` }; });

  const head = (title: string, link?: ReactNode) => <div className="row"><h2>{title}</h2>{link}</div>;
  const to = (text: string, page: Page) => <button className="link" onClick={() => go(page)}>{text}</button>;
  const all: Record<string, Widget> = {
    now: { title: "What needs you now", size: [8, 3], least: [5, 3], render: () => (
      <div className="welcome">
        <div>
          <p>{greeting()}, {user.name.split(/\s+/)[0]}</p>
          <h2>{headline}</h2>
          {writing && <div className="writing"><progress aria-label="Handed in so far" max={writing.writing! + writing.handedIn!} value={writing.handedIn} /><small>{writing.writing} writing, {writing.handedIn} handed in</small></div>}
          <button className="primary" onClick={() => go(action.page)}>{action.text}<ArrowRight aria-hidden="true" /></button>
        </div>
        <figure className="welcome-object">
          <Scene key={recent.join()} section="Overview" values={recent} />
          {recent.length > 1 && <figcaption>{teacher ? "The last" : "Your last"} {recent.length} marked scores: {recent.map((score) => score + "%").join(", ")}</figcaption>}
        </figure>
      </div>
    ) },
    average: { title: "Average score", size: [2, 1], render: () => <Tile Icon={ListChecks} label="Average score" value={mean(scores)} suffix="%" /> },
    attention: { title: "Needs attention", size: [4, 4], least: [3, 2], tone: "filled", render: () => <>
      {head("Needs attention", attention.length > 0 && <span className="pill">{attention.length}</span>)}
      {!attention.length ? <div className="all-clear"><Check aria-hidden="true" /><p>You’re all caught up.</p></div> : <ul className="attention">{attention.map(({ key, Icon, title, about, page }) => (
        <li key={key}><button onClick={() => go(page)}><Icon aria-hidden="true" /><span><strong>{title}</strong><small>{about}</small></span><ArrowRight aria-hidden="true" /></button></li>
      ))}</ul>}
    </> },
    agenda: { title: "Coming up", size: [4, 3], least: [3, 2], render: () => <>
      {head("Coming up", to("Open calendar", "Calendar"))}
      {tasks.error || events.error ? <p role="alert">{tasks.error || events.error}</p> : !tasks.data || !events.data ? <Loading /> : !agenda.length ? <p>No upcoming deadlines or events.</p> : (
        <ul className="plain-list">{agenda.slice(0, 8).map((e) => (
          <li key={e.page + e.id}><button onClick={() => go(e.page)}>
            {e.page === "Calendar" ? <CalendarDays aria-hidden="true" /> : e.page === "Interviews" ? <Video aria-hidden="true" /> : <ClipboardList aria-hidden="true" />}
            <span><strong>{e.title}</strong><small>{when(new Date(e.at).toISOString())}, in {until(e.at, now)}</small></span>
          </button></li>
        ))}</ul>
      )}
    </> },
    ...(teacher ? {
      marking: { title: "Waiting for marks", size: [2, 1], render: () => <Tile Icon={PenLine} label="To mark" value={results.data ? pending : null} /> },
      students: { title: "Students", size: [2, 1], render: () => <Tile Icon={Users} label="Students" value={classes.data ? new Set(own.flatMap((c) => (c.students as { email: string }[]).map((s) => s.email))).size : null} /> },
      drafts: { title: "Draft assessments", size: [2, 1], render: () => <Tile Icon={FileText} label="Drafts" value={exams.data ? list.filter((e) => e.publicationState === "draft").length : null} /> },
      exams: { title: "Your tests", size: [8, 4], least: [6, 3], render: () => <>
        {head("Your tests", to("All exams", "Exams"))}
        {exams.error ? <p role="alert">{exams.error}</p> : !exams.data ? <Loading /> : !list.length ? <p>Tests you create appear here.</p> : <>
          <Chips label="Filter tests" value={filter} choose={choose} options={kinds.map((name) => ({ value: name, name }))} />
          {!papers.length && <p>No tests here.</p>}
          {papers.length > 0 && <div className="table-wrap"><table>
            <thead><tr><th scope="col">Test</th><th scope="col">Status</th><th scope="col">Handed in</th><th scope="col">Average</th><th scope="col"><span className="sr-only">View</span></th></tr></thead>
            <tbody>{papers.slice(0, 12).map((e) => { const state = stateOf(e, now), average = mean(averages.get(e.id) ?? []); return (
              <tr key={e.id}>
                <td data-label="Test"><strong>{e.title}</strong><small>{e.subject}</small></td>
                <td data-label="Status"><span className={"pill" + (e.writing ? " good" : state === "Draft" ? " warning" : "")}>{e.writing ? "Being written" : state}</span></td>
                <td data-label="Handed in" className="number">{e.handedIn ?? 0}</td>
                <td data-label="Average" className="number">{average == null ? "—" : average + "%"}</td>
                <td><button className="icon-button" aria-label={"View test: " + e.title} title="View as a student" onClick={() => view(e.id)}><Eye aria-hidden="true" /></button></td>
              </tr>
            ); })}</tbody>
          </table></div>}
        </>}
      </> },
      scores: { title: "How your students scored", size: [6, 3], least: [5, 3], render: () => scores.length ? <Columns title="How your students scored" note={`${scores.length} marked ${scores.length === 1 ? "result" : "results"}, average ${mean(scores)}%.`} label="Score" unit="Results" data={spread} /> : <>{head("How your students scored")}<p>A chart appears after you mark the first results.</p></> },
      classes: { title: "Attendance by class", size: [4, 3], least: [4, 2], render: () => rates.some((row) => row.value != null) ? <Bars title="Attendance by class" note="Present or late, leaving out excused." label="Class" data={rates} /> : <>{head("Attendance by class")}<p>Take a roll to see how your classes attend.</p></> },
    } satisfies Record<string, Widget> : {
      open: { title: "Open assessments", size: [2, 1], render: () => <Tile Icon={FileText} label="Open now" value={exams.data ? open.length : null} /> },
      submitted: { title: "Submitted", size: [2, 1], render: () => <Tile Icon={Check} label="Submitted" value={results.data ? finished.length : null} /> },
      rate: { title: "Attendance rate", size: [2, 1], render: () => <Tile Icon={GraduationCap} label="Attendance" value={counted ? Math.round((attended * 100) / counted) : null} suffix="%" /> },
      upcoming: { title: "Active and upcoming", size: [4, 3], least: [3, 2], render: () => <>
        {head("Active and upcoming", to("All exams", "Exams"))}
        {exams.error ? <p role="alert">{exams.error}</p> : !exams.data ? <Loading /> : !live.length ? <p>No upcoming assessments.</p> : (
          <ul className="plain-list">{live.slice(0, 8).map((e) => (
            <li key={e.id}><button onClick={() => go(e.kind === "interview" ? "Interviews" : "Exams")}>
              <FileText aria-hidden="true" /><span><strong>{e.title}</strong><small>{e.subject}, {e.durationMinutes} min</small></span>
              <span className="pill">{e.deadline ? "In progress" : e.startTime && Date.parse(e.startTime) > now ? "Scheduled" : "Open"}</span>
            </button></li>
          ))}</ul>
        )}
      </> },
      results: { title: "Recent results", size: [6, 3], least: [4, 2], render: () => <>
        {head("Recent results", to("All results", "Results"))}
        {results.error ? <p role="alert">{results.error}</p> : !results.data ? <Loading /> : !finished.length ? <p>No submitted assessments yet.</p> : (
          <ul className="plain-list">{finished.slice(0, 8).map((r) => (
            <li key={r.id}><ListChecks aria-hidden="true" /><span><strong>{r.title}</strong></span><span className="pill">{r.status === "Graded" ? r.score + " / " + r.maximum : r.status}</span></li>
          ))}</ul>
        )}
      </> },
      trend: { title: "Your scores over time", size: [6, 3], least: [5, 3], render: () => graded.length > 1 ? <Trend title="Your scores over time" data={[...graded].reverse().slice(-12).map((r) => ({ name: r.title, when: r.submittedAt ? when(r.submittedAt) : "", value: percent(r.score!, r.maximum) }))} /> : <>{head("Your scores over time")}<p>A line appears after two marked results.</p></> },
    } satisfies Record<string, Widget>),
  };
  // A layout saved by another version may name a card this one does not have.
  const known = (saved: Cell[]) => settle(saved.filter((cell) => cell.id in all));
  useEffect(() => { if (stored.data && !arranging) setCells(known(stored.data.cells ?? starting[role])); }, [stored.data]);
  const shown = cells ?? starting[role];
  const spare = Object.keys(all).filter((id) => !shown.some((cell) => cell.id === id));
  async function save() {
    wait(true); fail("");
    try { await api("dashboard", { cells: shown }, "PUT"); arrange(false); } catch (problem) { fail(because(problem)); } finally { wait(false); }
  }
  if (viewing) return <StoredPaper id={viewing} leave="Overview" back={() => view("")} />;
  return (
    <div className="dashboard">
      <div className="dash-top">
        <Today items={today} now={now} go={go} />
        {upgraded && !arranging && <button onClick={() => arrange(true)}><LayoutGrid aria-hidden="true" />Arrange</button>}
        {arranging && <>
          <button disabled={busy} onClick={() => setCells(starting[role])}><RotateCcw aria-hidden="true" />Reset</button>
          <button disabled={busy} onClick={() => { setCells(known(stored.data?.cells ?? starting[role])); arrange(false); fail(""); }}>Cancel</button>
          <button className="primary" disabled={busy} onClick={() => void save().then(stored.reload)}><Check aria-hidden="true" />Save layout</button>
        </>}
      </div>
      {error && <div role="alert">{error}</div>}
      {arranging && <div className="tray" role="group" aria-label="Cards you can add">
        <small>{spare.length ? "Add a card:" : "Every card is on your overview."}</small>
        {spare.map((id) => <button key={id} onClick={() => setCells(place(shown, id, ...all[id].size))}><Plus aria-hidden="true" />{all[id].title}</button>)}
      </div>}
      <Board cells={shown} widgets={all} arranging={arranging} change={setCells} remove={(id) => setCells(settle(shown.filter((cell) => cell.id !== id)))} />
    </div>
  );
}
