import { lazy, Suspense } from "react";
import {
  ArrowRight,
  CalendarDays,
  ClipboardList,
  Clock3,
  FileText,
  ListChecks,
} from "lucide-react";
import { useData, when } from "./api";
import type { User } from "./api";

const IrisScene = lazy(() => import("./IrisScene"));
type ExamSummary = {
  id: string;
  title: string;
  kind: string;
  subject: string;
  durationMinutes: number;
  startTime?: string;
  finished?: boolean;
  deadline?: number;
  publicationState: string;
};
type ResultSummary = {
  id: string;
  title: string;
  status: string;
  score: number;
  maximum: number;
};
type AgendaItem = {
  id: string;
  title: string;
  deadline?: string;
  date?: string;
};
type Destination =
  "Exams" | "Interviews" | "Results" | "Assignments" | "Calendar";

export default function Dashboard({
  user,
  go,
}: {
  user: User;
  go: (page: Destination) => void;
}) {
  const exams = useData<ExamSummary[]>("exams");
  const results = useData<ResultSummary[]>("submissions");
  const tasks = useData<AgendaItem[]>("tasks");
  const events = useData<AgendaItem[]>("academic-events");
  const examsList = exams.data ?? [];
  const resultList = results.data ?? [];
  const teacher = user.role === "teacher";
  const upcoming = examsList
    .filter((e) => !e.finished && e.publicationState === "published")
    .sort(
      (a, b) =>
        (a.deadline ? 0 : 1) - (b.deadline ? 0 : 1) ||
        (Date.parse(a.startTime ?? "") || 0) -
          (Date.parse(b.startTime ?? "") || 0),
    );
  const datedAgenda = [
    ...(tasks.data ?? []).map((item) => ({
      ...item,
      category: "Assignments" as const,
    })),
    ...(events.data ?? []).map((item) => ({
      ...item,
      category: "Calendar" as const,
    })),
  ]
    .map((item) => ({ ...item, at: item.deadline ?? item.date }))
    .filter((item) => item.at && Date.parse(item.at) > Date.now())
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const scores = resultList.filter(
    (r) => r.status === "Graded" && r.maximum > 0,
  );
  const average = scores.length
    ? Math.round(
        (scores.reduce((sum, r) => sum + r.score / r.maximum, 0) * 100) /
          scores.length,
      ) + "%"
    : "—";
  return (
    <div className="dash-stack">
      <section className="dash-hero" aria-label="Your Iris workspace">
        <div>
          <h2>Welcome, {user.name.split(/\s+/)[0]}</h2>
          <p>
            {teacher
              ? "Manage assessments and see what needs grading."
              : "Pick up an assessment or review your recent results."}
          </p>
          <button className="primary" onClick={() => go("Exams")}>
            {teacher ? "Manage exams" : "Browse exams"}
            <ArrowRight />
          </button>
        </div>
        <div className="dash-art">
          <Suspense fallback={null}>
            <IrisScene section="Overview" />
          </Suspense>
        </div>
      </section>
      <section className="dash-stats" aria-label="Assessment summary">
        {[
          {
            Icon: FileText,
            label: teacher ? "Draft assessments" : "Open assessments",
            value: exams.data
              ? teacher
                ? examsList.filter((e) => e.publicationState === "draft").length
                : upcoming.filter(
                    (e) =>
                      !e.startTime || Date.parse(e.startTime) <= Date.now(),
                  ).length
              : "—",
          },
          {
            Icon: ListChecks,
            label: teacher ? "Awaiting review" : "Submitted attempts",
            value: results.data
              ? teacher
                ? resultList.filter((r) => r.status === "Pending review").length
                : resultList.length
              : "—",
          },
          { Icon: Clock3, label: "Average graded score", value: average },
        ].map(({ Icon, label, value }) => (
          <div className="dash-card dash-stat" key={label} data-scroll-card>
            <Icon aria-hidden="true" />
            <div>
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          </div>
        ))}
      </section>
      <div className="dash-columns">
        <section className="dash-card stack" data-scroll-card>
          <div className="row">
            <h2>Active & upcoming</h2>
            <button onClick={() => go("Exams")}>
              All exams
              <ArrowRight />
            </button>
          </div>
          {exams.error ? (
            <p role="alert">{exams.error}</p>
          ) : !exams.data ? (
            <p>Loading assessments…</p>
          ) : upcoming.length === 0 ? (
            <p>No upcoming assessments.</p>
          ) : (
            upcoming.slice(0, 4).map((e) => (
              <button
                className="dash-list-row"
                key={e.id}
                onClick={() =>
                  go(e.kind === "interview" ? "Interviews" : "Exams")
                }
              >
                <FileText aria-hidden="true" />
                <div>
                  <strong>{e.title}</strong>
                  <small>
                    {e.subject} · {e.durationMinutes} min
                  </small>
                </div>
                <span className="pill">
                  {e.deadline
                    ? "In progress"
                    : e.startTime && Date.parse(e.startTime) > Date.now()
                      ? "Scheduled"
                      : "Open"}
                </span>
              </button>
            ))
          )}
        </section>
        <section className="dash-card stack" data-scroll-card>
          <div className="row">
            <h2>Agenda</h2>
            <button onClick={() => go("Calendar")} aria-label="Open calendar">
              <CalendarDays />
            </button>
          </div>
          {tasks.error || events.error ? (
            <p role="alert">{tasks.error || events.error}</p>
          ) : !tasks.data || !events.data ? (
            <p>Loading agenda…</p>
          ) : datedAgenda.length === 0 ? (
            <p>No upcoming deadlines or events.</p>
          ) : (
            datedAgenda.slice(0, 4).map((e) => (
              <button
                className="dash-list-row"
                key={e.category + e.id}
                onClick={() => go(e.category)}
              >
                <ClipboardList aria-hidden="true" />
                <div>
                  <strong>{e.title}</strong>
                  <small>{when(e.at)}</small>
                </div>
              </button>
            ))
          )}
        </section>
        <section className="dash-card stack dash-results" data-scroll-card>
          <div className="row">
            <h2>Recent results</h2>
            <button onClick={() => go("Results")}>
              All results
              <ArrowRight />
            </button>
          </div>
          {results.error ? (
            <p role="alert">{results.error}</p>
          ) : !results.data ? (
            <p>Loading results…</p>
          ) : resultList.length === 0 ? (
            <p>No submitted assessments yet.</p>
          ) : (
            resultList.slice(0, 4).map((r) => (
              <div className="dash-list-row" key={r.id}>
                <ListChecks aria-hidden="true" />
                <strong>{r.title}</strong>
                <span className="pill">
                  {r.status === "Graded"
                    ? r.score + " / " + r.maximum
                    : r.status}
                </span>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}
