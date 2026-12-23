import { ArrowRight, CalendarDays, ClipboardList, FileText, GraduationCap, ListChecks, Video } from "lucide-react";
import { percent, useData, when } from "./api";
import type { User } from "./api";
import type { Page } from "./pages";
import Scene from "./Scene";
import { useFeatures } from "./features";
import { Loading, Stat, until, useNow } from "./ui";

type Exam = { id: string; title: string; kind: string; subject: string; durationMinutes: number; startTime?: string; finished?: number; deadline?: number; closesAt?: number | null; publicationState: string; practice?: number };
type Result = { id: string; title: string; status: string; score: number | null; maximum: number; replaced?: boolean };
type Agenda = { id: string; title: string; deadline?: string; date?: string };

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

export default function Dashboard({ user, go }: { user: User; go: (page: Page) => void }) {
  const now = useNow();
  const teacher = user.role === "teacher";
  const exams = useData<Exam[]>("exams");
  const results = useData<Result[]>("submissions");
  const tasks = useData<Agenda[]>("tasks");
  const events = useData<Agenda[]>("academic-events");
  const attendance = useData<{ present: number; late: number; excused: number; total: number }[]>(teacher ? "" : "attendance/summary");
  const interviews = useData<{ id: string; title: string; startsAt: string; state: string }[]>(useFeatures() ? "live" : "");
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
  const average = scores.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length) : null;
  const pending = finished.filter((r) => r.status === "Pending review").length;
  const counted = attendance.data?.reduce((sum, row) => sum + row.total - row.excused, 0) ?? 0;
  const attended = attendance.data?.reduce((sum, row) => sum + row.present + row.late, 0) ?? 0;
  const running = live.find((e) => e.deadline);
  const meeting = interviews.data?.find((item) => item.state === "live");

  let headline = teacher ? "No exam answers need marking." : "Nothing is due right now.";
  let action: { text: string; page: Page } = teacher ? { text: "Manage exams", page: "Exams" } : { text: "Browse exams", page: "Exams" };
  if (meeting) {
    headline = `${meeting.title} is happening now.`;
    action = { text: "Join the interview", page: "Interviews" };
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
    headline = `${agenda[0].title} is in ${until(agenda[0].at, now)}.`;
    action = { text: agenda[0].page === "Calendar" ? "Open the calendar" : agenda[0].page === "Interviews" ? "See interviews" : "See assignments", page: agenda[0].page };
  }
  const recent = scores.slice(0, 5).reverse();
  return (
    <div className="dashboard">
      <section className="welcome" aria-label="What needs you now">
        <div>
          <p>{greeting()}, {user.name.split(/\s+/)[0]}</p>
          <h2>{headline}</h2>
          <button className="primary" onClick={() => go(action.page)}>{action.text}<ArrowRight aria-hidden="true" /></button>
        </div>
        <figure className="welcome-object">
          <Scene key={recent.join()} section="Overview" values={recent} />
          {recent.length > 1 && <figcaption>{teacher ? "The last" : "Your last"} {recent.length} marked scores: {recent.map((score) => score + "%").join(", ")}</figcaption>}
        </figure>
      </section>
      <section className="stats" aria-label="Summary">
        <Stat Icon={FileText} label={teacher ? "Draft assessments" : "Open assessments"} value={exams.data ? (teacher ? list.filter((e) => e.publicationState === "draft").length : open.length) : null} />
        <Stat Icon={ListChecks} label={teacher ? "Waiting for marks" : "Submitted"} value={results.data ? (teacher ? pending : finished.length) : null} />
        <Stat Icon={ListChecks} label="Average score" value={average} suffix="%" />
        {!teacher && <Stat Icon={GraduationCap} label="Attendance rate" value={counted ? Math.round((attended * 100) / counted) : null} suffix="%" />}
      </section>
      <div className="dash-columns">
        <section className="panel stack">
          <div className="row"><h2>Active and upcoming</h2><button className="link" onClick={() => go("Exams")}>All exams</button></div>
          {exams.error ? <p role="alert">{exams.error}</p> : !exams.data ? <Loading /> : !live.length ? <p>No upcoming assessments.</p> : (
            <ul className="plain-list">{live.slice(0, 4).map((e) => (
              <li key={e.id}><button onClick={() => go(e.kind === "interview" ? "Interviews" : "Exams")}>
                <FileText aria-hidden="true" />
                <span><strong>{e.title}</strong><small>{e.subject}, {e.durationMinutes} min</small></span>
                <span className="pill">{e.deadline ? "In progress" : e.startTime && Date.parse(e.startTime) > now ? "Scheduled" : "Open"}</span>
              </button></li>
            ))}</ul>
          )}
        </section>
        <section className="panel stack">
          <div className="row"><h2>Coming up</h2><button className="link" onClick={() => go("Calendar")}>Open calendar</button></div>
          {tasks.error || events.error ? <p role="alert">{tasks.error || events.error}</p> : !tasks.data || !events.data ? <Loading /> : !agenda.length ? <p>No upcoming deadlines or events.</p> : (
            <ul className="plain-list">{agenda.slice(0, 4).map((e) => (
              <li key={e.page + e.id}><button onClick={() => go(e.page)}>
                {e.page === "Calendar" ? <CalendarDays aria-hidden="true" /> : e.page === "Interviews" ? <Video aria-hidden="true" /> : <ClipboardList aria-hidden="true" />}
                <span><strong>{e.title}</strong><small>{when(new Date(e.at).toISOString())}, in {until(e.at, now)}</small></span>
              </button></li>
            ))}</ul>
          )}
        </section>
        <section className="panel stack wide">
          <div className="row"><h2>Recent results</h2><button className="link" onClick={() => go("Results")}>All results</button></div>
          {results.error ? <p role="alert">{results.error}</p> : !results.data ? <Loading /> : !finished.length ? <p>No submitted assessments yet.</p> : (
            <ul className="plain-list">{finished.slice(0, 4).map((r) => (
              <li key={r.id}><ListChecks aria-hidden="true" /><span><strong>{r.title}</strong></span><span className="pill">{r.status === "Graded" ? r.score + " / " + r.maximum : r.status}</span></li>
            ))}</ul>
          )}
        </section>
      </div>
    </div>
  );
}
