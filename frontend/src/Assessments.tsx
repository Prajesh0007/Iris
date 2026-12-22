import { persistAttemptDraft, recoverAttemptDraft } from "./attemptDraft";
import type { Answer, AttemptWork } from "./attemptDraft";
import { useEffect, useState, useRef } from "react";
import {
  BarChart3,
  Lock,
  ArrowLeft,
  ArrowRight,
  Clock3,
  FileText,
  Plus,
  Search,
  RefreshCw,
  MessagesSquare,
  Printer,
  Check,
  Flag,
} from "lucide-react";
import { api, percent, useData, when } from "./api";
import Analytics from "./Analytics";
import { Trend } from "./charts";
import { Composer, questionTypes } from "./Composer";
import { Aperture, Empty, Loading, Modal, Stat, Tilt, until, useNow } from "./ui";
type Kind = "interview" | "exam";
type Entry = {
  id: string;
  title: string;
  subject: string;
  kind: Kind;
  description: string;
  startTime: string;
  author: string;
  count: number;
  durationMinutes: number;
  finished: number;
  deadline: number;
  publicationState: "draft" | "published";
  closesAt: number | null;
  needsCode: number;
  trackFocus: number;
  resultsHeld: number;
};
type Question = {
  id: string;
  type: string;
  questionText: string;
  points: number;
  options?: string[];
};
const isAutomatic = (type: string) =>
  ["mcq", "multiple", "exact"].includes(type);
const answered = (value: Answer | undefined) =>
  Array.isArray(value)
    ? value.length > 0
    : String(value ?? "").trim().length > 0;
type Attempt = {
  id: string;
  questions: Question[];
  answers: Record<string, Answer>;
  reviewFlags?: string[];
  revision?: number;
  remaining: number;
  trackFocus?: boolean;
};
function stateOf(e: Entry, now: number) {
  if (e.publicationState === "draft") return "Draft";
  if (e.finished) return "Submitted";
  if (e.deadline) return "In progress";
  if (e.closesAt && e.closesAt <= now) return "Closed";
  if (Date.parse(e.startTime) > now) return "Scheduled";
  return "Open";
}
function timing(e: Entry, now: number) {
  const state = stateOf(e, now);
  if (state === "Scheduled") return "Opens " + when(e.startTime);
  if (state === "Open" && e.closesAt) return "Closes in " + until(e.closesAt, now);
  if (state === "Closed") return "Closed " + when(new Date(e.closesAt!).toISOString());
  return "";
}

export function Catalog({
  teacher,
  kind,
  lock,
  results,
}: {
  teacher: boolean;
  kind: Kind;
  lock: (b: boolean) => void;
  results: () => void;
}) {
  const { data, error, reload } = useData<Entry[]>("exams");
  const [compose, edit] = useState(false),
    [entry, select] = useState<Entry>(),
    [attempt, start] = useState<Attempt>(),
    [query, search] = useState(""),
    [failure, fail] = useState(""),
    [busy, wait] = useState(false);
  const [editing, setEditing] = useState<{ id: string; data: any }>();
  const [filter, setFilter] = useState("all");
  const [report, showReport] = useState("");
  const [code, setCode] = useState("");
  const now = useNow();
  const list = data?.filter(
    (e) =>
      e.kind === kind &&
      (filter === "all" ||
        (filter === "submitted"
          ? Boolean(e.finished)
          : e.publicationState === filter && !e.finished)) &&
      (e.title + " " + e.subject).toLowerCase().includes(query.toLowerCase()),
  );
  const Icon = kind === "exam" ? FileText : MessagesSquare;
  if (report) return <Analytics id={report} back={() => showReport("")} />;
  if (entry && attempt)
    return <Session entry={entry} attempt={attempt} results={results} />;
  if (compose || editing)
    return (
      <Composer
        kind={kind}
        id={editing?.id}
        initial={editing?.data}
        close={() => {
          edit(false);
          setEditing(undefined);
          lock(false);
          reload();
        }}
      />
    );
  return (
    <>
      <div className="tools">
        <label className="search">
          <Search />
          <input
            aria-label="Search"
            placeholder={"Search " + kind + "s"}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select
          className="catalog-filter"
          aria-label="Filter by status"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="published">Published</option>
          {teacher ? (
            <option value="draft">Draft</option>
          ) : (
            <option value="submitted">Submitted</option>
          )}
        </select>
        <button title="Refresh" aria-label="Refresh" onClick={reload}>
          <RefreshCw />
        </button>
        {teacher && (
          <button
            className="primary"
            onClick={() => {
              edit(true);
              lock(true);
            }}
          >
            <Plus />
            New {kind}
          </button>
        )}
      </div>
      {error ? (
        <div role="alert">{error}</div>
      ) : !list ? (
        <Loading />
      ) : list.length === 0 ? (
        <Empty Icon={Icon} title={query || filter !== "all" ? "No matches" : "No " + kind + "s yet"}>
          {query || filter !== "all" ? "Try another search or status filter."
            : teacher
              ? "Create your first " + kind + " to share it with students."
              : "Published " + kind + "s will appear here."}
        </Empty>
      ) : (
        <div className="cards">
          {list.map((e) => (
            <Tilt key={e.id} className={"exam-card state-" + stateOf(e, now).toLowerCase().replace(" ", "-")}>
              <div className="row">
                <span className="subject">{e.subject}</span>
                <span className="pill">{stateOf(e, now)}</span>
              </div>
              <h2>{e.title}</h2>
              {e.description && <p className="clamp">{e.description}</p>}
              <dl className="facts">
                <div><dt>Time</dt><dd>{e.durationMinutes} min</dd></div>
                <div><dt>Questions</dt><dd>{e.count}</dd></div>
                <div><dt>Set by</dt><dd>{e.author}</dd></div>
              </dl>
              {timing(e, now) && <small className="timing"><Clock3 aria-hidden="true" />{timing(e, now)}</small>}
              <button
                onClick={() => {
                  if (e.finished) return results();
                  select(e);
                  fail("");
                  setCode("");
                }}
              >
                {teacher
                  ? "Manage"
                  : e.finished
                    ? "View results"
                    : e.deadline
                      ? "Resume"
                      : "View details"}
              </button>
            </Tilt>
          ))}
        </div>
      )}
      {entry && (
        <Modal title={entry.title} busy={busy} close={() => select(undefined)}>
            <h2>{entry.title}</h2>
            <p>{entry.description}</p>
            <strong>
              {entry.durationMinutes} minutes, {entry.count} {entry.count === 1 ? "question" : "questions"}
            </strong>
            {teacher ? (
              <Preview
                id={entry.id}
                analyse={() => {
                  showReport(entry.id);
                  select(undefined);
                }}
                edit={(data) => {
                  setEditing({ id: entry.id, data });
                  select(undefined);
                  lock(true);
                }}
              />
            ) : (
              <>
                <ul className="rules">
                  <li>You have one attempt.</li>
                  <li>The timer keeps running if you leave. When it ends, Iris submits your last saved answers.</li>
                  <li>Your teacher marks written and coding answers.</li>
                  {entry.closesAt && <li>It closes {when(new Date(entry.closesAt).toISOString())}, even if you still have time left.</li>}
                  {Boolean(entry.trackFocus) && <li>Your teacher can see how often you leave this page and for how long.</li>}
                  {Boolean(entry.resultsHeld) && <li>Your score appears when your teacher releases the results.</li>}
                </ul>
                {Boolean(entry.needsCode) && !entry.deadline && (
                  <label>Access code<input name="accessCode" autoComplete="off" spellCheck={false} maxLength={40} value={code} onChange={(event) => setCode(event.target.value)} /><small>Your teacher gives you this when it’s time to start.</small></label>
                )}
              </>
            )}
            {failure && <div role="alert">{failure}</div>}
            <div className="row">
              <button disabled={busy} onClick={() => select(undefined)}>
                Close
              </button>
              {teacher ? (
                <>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      wait(true);
                      try {
                        await api("exams/" + entry.id + "/duplicate", {});
                        select(undefined);
                        setFilter("all");
                        reload();
                      } catch (error) {
                        fail(error.message);
                      } finally {
                        wait(false);
                      }
                    }}
                  >
                    Duplicate as draft
                  </button>
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        !confirm(
                          "Archive this assessment? Existing results will remain available.",
                        )
                      )
                        return;
                      try {
                        await api("exams/" + entry.id, {}, "DELETE");
                        select(undefined);
                        reload();
                      } catch (e) {
                        fail(e.message);
                      }
                    }}
                  >
                    Archive
                  </button>
                </>
              ) : (
                <button
                  className="primary"
                  disabled={busy || (Boolean(entry.needsCode) && !entry.deadline && !code.trim()) || ["Scheduled", "Closed"].includes(stateOf(entry, now))}
                  onClick={async () => {
                    wait(true);
                    fail("");
                    try {
                      const a = await api("exams/" + entry.id + "/start", code ? { accessCode: code } : {});
                      start(a);
                      lock(true);
                    } catch (e) {
                      fail(e.message);
                    } finally {
                      wait(false);
                    }
                  }}
                >
                  {entry.deadline ? "Resume" : "Start " + kind}
                </button>
              )}
            </div>
          </Modal>
      )}
    </>
  );
}
function Preview({ id, edit, analyse }: { id: string; edit: (data: any) => void; analyse: () => void }) {
  const { data, error, reload } = useData<any>("exams/" + id);
  const [failure, fail] = useState("");
  const progress = useData("exams/" + id + "/progress");
  return (
    <>
      {(error || failure) && <div role="alert">{error || failure}</div>}
      <div className="row">
        <button onClick={analyse}><BarChart3 />Scores and questions</button>
        {data?.holdResults && (data.released ? <small>Results released to students.</small> : (
          <button className="primary" onClick={async () => {
            if (!confirm("Release scores and feedback to every student who has submitted?")) return;
            try { fail(""); await api("exams/" + id + "/release", {}); reload(); } catch (problem) { fail(problem.message); }
          }}>Release results</button>
        ))}
      </div>
      <div className="row">
        <strong>Participation</strong>
        <button onClick={progress.reload}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {progress.error && <div role="alert">{progress.error}</div>}
      {progress.data?.length === 0 && <small>No attempts yet.</small>}
      {progress.data?.map((r) => (
        <div key={r.email}>
          <strong>{r.name}</strong>
          <small>
            {r.email}.{" "}
            {r.finished
              ? "Submitted."
              : r.saved + " responses saved, ends " + when(r.deadline) + "."}
            {r.departures > 0 && ` Left the page ${r.departures} ${r.departures === 1 ? "time" : "times"}, ${r.awaySeconds} seconds in total.`}
          </small>
        </div>
      ))}
      <div className="row">
        <strong>Answer key</strong>
        {data?.editable && (
          <button onClick={() => edit(data)}>Edit assessment</button>
        )}
        {data && !data.editable && (
          <small>Duplicate to edit after the first attempt.</small>
        )}
      </div>
      {data?.questions.map((q: any, i: number) => (
        <div key={q.id}>
          <b>
            {i + 1}. {q.questionText}
          </b>
          <p>
            {questionTypes[q.type]}, {q.points} points.{" "}
            {q.options &&
              "Answer: " +
                (q.correctOptionIndexes ?? [q.correctOptionIndex])
                  .map((index) => q.options[index])
                  .join(", ")}
            {q.exactAnswer && "Answer: " + q.exactAnswer}
          </p>
        </div>
      ))}
    </>
  );
}
function Session({
  entry,
  attempt,
  results,
}: {
  entry: Entry;
  attempt: Attempt;
  results: () => void;
}) {
  const [server] = useState<AttemptWork>(() => ({
    answers: attempt.answers,
    flags: attempt.reviewFlags ?? [],
  }));
  const [recovery] = useState(() =>
    recoverAttemptDraft(
      attempt.id,
      server,
      attempt.questions.map((question) => question.id),
    ),
  );
  const [work, setWork] = useState(recovery.work);
  const { answers, flags } = work;
  const [index, move] = useState(0);
  const [status, say] = useState(
    recovery.work === server ? "Saved" : "Restored from this tab. Saving…",
  );
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [deadline] = useState(() => Date.now() + attempt.remaining);
  const [seconds, tick] = useState(Math.ceil(attempt.remaining / 1000));
  const latest = useRef(work);
  const saved = useRef(server);
  const revision = useRef(attempt.revision);
  const queue = useRef(Promise.resolve());
  const submitted = useRef(false);
  const finished = useRef(false);
  const { questions } = attempt;
  const q = questions[index];
  const count = questions.filter((p) => answered(answers[p.id])).length;

  function changeWork(next: AttemptWork) {
    latest.current = next;
    const stored = persistAttemptDraft(attempt.id, saved.current, next);
    setWork(next);
    say(stored ? "Saving…" : "Saving… Keep this tab open.");
  }

  function send(final: boolean) {
    if (submitted.current || finished.current) return;
    if (final) {
      submitted.current = true;
      wait(true);
    }
    const snapshot = latest.current;
    const path = "attempts/" + attempt.id + (final ? "/submit" : "/save");
    queue.current = queue.current.then(async () => {
      if (
        finished.current ||
        (!final && (latest.current !== snapshot || saved.current === snapshot))
      )
        return;
      try {
        const result = await api<{ finished: boolean; revision: number }>(
          path,
          {
            answers: snapshot.answers,
            reviewFlags: snapshot.flags,
            revision: revision.current,
          },
          "POST",
          AbortSignal.timeout(8000),
        );
        if (result.finished) {
          finished.current = true;
          persistAttemptDraft(attempt.id, snapshot, snapshot);
          results();
          return;
        }
        revision.current = result.revision;
        saved.current = snapshot;
        persistAttemptDraft(attempt.id, snapshot, latest.current);
        if (latest.current === snapshot) {
          say("Saved");
          fail("");
        }
      } catch (error) {
        if (final || latest.current === snapshot) {
          fail(error.message);
          say("Not saved to Iris");
        }
        if (final) {
          submitted.current = false;
          wait(false);
        }
      }
    });
  }

  useEffect(() => {
    const timer = setInterval(
      () => tick(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))),
      500,
    );
    return () => clearInterval(timer);
  }, [deadline]);
  useEffect(() => {
    if (seconds === 0) send(true);
  }, [seconds]);
  useEffect(() => {
    if (!attempt.trackFocus) return;
    let left = 0;
    // Page visibility only. Iris never sees what was opened instead.
    const onVisibility = () => {
      if (document.hidden) left = Date.now();
      else if (left && !finished.current) {
        const away = Math.round((Date.now() - left) / 1000);
        left = 0;
        if (away >= 2) api("attempts/" + attempt.id + "/departure", { seconds: Math.min(away, 21600) }).catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [attempt.id, attempt.trackFocus]);
  useEffect(() => {
    if (work === saved.current) {
      persistAttemptDraft(attempt.id, work, work);
      return;
    }
    const timeout = setTimeout(() => send(false), 450);
    const flush = () => send(false);
    const onVisibility = () => {
      if (document.hidden) flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", flush);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", flush);
    };
  }, [work]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (finished.current || latest.current === saved.current) return;
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  function answer(value: Answer) {
    changeWork({
      ...latest.current,
      answers: { ...latest.current.answers, [q.id]: value },
    });
  }
  const selection = Array.isArray(answers[q.id])
    ? (answers[q.id] as number[])
    : [];
  return (
    <div className="stack session">
      <div className="session-bar">
        <div>
          <h2>{entry.title}</h2>
          {attempt.trackFocus && <small>Leaving this page is recorded for your teacher.</small>}
        </div>
        <div className={"timer" + (seconds < 60 ? " last-minute" : "")} role="timer" aria-label={`${Math.floor(seconds / 60)} minutes ${seconds % 60} seconds left`}>
          <Aperture size={62} blades={9} open={0.08 + 0.88 * Math.min(1, seconds / (entry.durationMinutes * 60))} />
          <strong aria-hidden="true">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</strong>
          <span className="sr-only" aria-live="assertive">{seconds <= 300 && seconds > 290 ? "Five minutes left." : seconds <= 60 && seconds > 50 ? "One minute left." : ""}</span>
        </div>
      </div>
      <progress aria-label="Questions answered" max={questions.length} value={count} />
      <div className="row">
        <small>
          {count} of {questions.length} answered
        </small>
        <small aria-live="polite">{status}</small>
      </div>
      {recovery.conflict && (
        <p role="status">
          Some responses changed in another tab. Review the server’s answers
          before submitting.
        </p>
      )}
      {error && (
        <div role="alert">
          {error}{" "}
          <button disabled={busy} onClick={() => send(!seconds)}>
            Retry
          </button>
        </div>
      )}
      <div className="exam">
        <div className="panel stack question-screen" key={q.id}>
          <small>
            Question {index + 1} of {questions.length}, {q.points} {q.points === 1 ? "point" : "points"}
          </small>
          <h2>{q.questionText}</h2>
          <fieldset disabled={busy || seconds === 0} className="stack">
            {q.type === "multiple" && (
              <small>Choose all applicable options.</small>
            )}
            {q.type === "mcq" || q.type === "multiple" ? (
              q.options?.map((o, i) => (
                <label className="option" key={i}>
                  <input
                    type={q.type === "multiple" ? "checkbox" : "radio"}
                    name={q.id}
                    checked={
                      q.type === "multiple"
                        ? selection.includes(i)
                        : answers[q.id] === i
                    }
                    onChange={(e) =>
                      answer(
                        q.type === "mcq"
                          ? i
                          : e.target.checked
                            ? [...selection, i]
                            : selection.filter((n) => n !== i),
                      )
                    }
                  />
                  {o}
                </label>
              ))
            ) : q.type === "exact" ? (
              <label>
                Short answer
                <input
                  maxLength={200}
                  value={String(answers[q.id] ?? "")}
                  onChange={(e) => answer(e.target.value)}
                />
              </label>
            ) : (
              <label>
                {q.type === "coding"
                  ? "Your code"
                  : "Your response"}
                <textarea
                  className={q.type}
                  rows={12}
                  maxLength={12000}
                  spellCheck={q.type !== "coding"}
                  value={String(answers[q.id] ?? "")}
                  onChange={(e) => answer(e.target.value)}
                />
              </label>
            )}
          </fieldset>
          <div className="row">
            <button
              disabled={busy || seconds === 0}
              aria-pressed={flags.includes(q.id)}
              onClick={() => {
                const current = latest.current;
                changeWork({
                  ...current,
                  flags: current.flags.includes(q.id)
                    ? current.flags.filter((id) => id !== q.id)
                    : [...current.flags, q.id],
                });
              }}
            >
              <Flag />
              {flags.includes(q.id) ? "Remove review mark" : "Mark for review"}
            </button>
          </div>
          <div className="row">
            <button disabled={!index} onClick={() => move(index - 1)}>
              <ArrowLeft />
              Back
            </button>
            {index < questions.length - 1 && (
              <button onClick={() => move(index + 1)}>
                Next
                <ArrowRight />
              </button>
            )}
          </div>
        </div>
        <section className="panel stack">
          <strong>Questions</strong>
          <div className="numbers">
            {questions.map((p, i) => (
              <button
                key={p.id}
                aria-pressed={index === i}
                className={
                  (answered(answers[p.id]) ? "answered " : "") +
                  (flags.includes(p.id) ? "review-mark" : "")
                }
                aria-label={
                  "Question " +
                  (i + 1) +
                  (answered(answers[p.id]) ? ", answered" : ", unanswered") +
                  (flags.includes(p.id) ? ", marked for review" : "")
                }
                onClick={() => move(i)}
              >
                {i + 1}
              </button>
            ))}
          </div>
          <button
            className="primary"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  "Submit " +
                    count +
                    " of " +
                    questions.length +
                    " answers? This ends your attempt.",
                )
              )
                send(true);
            }}
          >
            Submit {entry.kind}
          </button>
        </section>
      </div>
    </div>
  );
}
export function Results({ teacher }: { teacher: boolean }) {
  const { data, error, reload } = useData("submissions"),
    [item, select] = useState<any>(),
    [query, search] = useState("");
  const matches =
    data?.filter((r) =>
      [r.title, r.email, r.name, r.kind, r.status]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
    ) || [];
  const graded = matches.filter((r) => r.status === "Graded" && r.maximum > 0);
  const average = graded.length
    ? Math.round((graded.reduce((sum, r) => sum + r.score / r.maximum, 0) * 100) / graded.length)
    : null;
  // The API lists newest first. A trend reads oldest to newest.
  const history = [...graded].reverse().slice(-12);
  if (item)
    return (
      <Review
        item={item}
        teacher={teacher}
        back={() => {
          select(undefined);
          reload();
        }}
      />
    );
  return (
    <>
      <div className="tools">
        <label className="search">
          <Search />
          <input
            aria-label="Search results"
            placeholder="Search results"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button onClick={reload} title="Refresh" aria-label="Refresh">
          <RefreshCw />
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      {!data && !error && <Loading />}
      {data?.length === 0 && <Empty Icon={Check} title="No submissions yet">Completed exams and interviews will appear here.</Empty>}
      {data?.length > 0 && (
        <div className="stats">
          <Stat label="Submissions" value={matches.length} />
          <Stat label={teacher ? "To review" : "Being marked"} value={matches.filter((r) => r.status === "Pending review").length} />
          <Stat label="Average" value={average} suffix="%" />
        </div>
      )}
      {!teacher && history.length > 1 && (
        <section className="panel"><Trend title="Your scores over time" note={`Last ${history.length} marked assessments.`} data={history.map((r) => ({ name: r.title, when: when(r.submittedAt), value: percent(r.score, r.maximum) }))} /></section>
      )}
      {data?.length > 0 && !matches.length && <p>No matching results.</p>}
      {matches.map((r) => (
        <button className="record" key={r.id} disabled={r.held && !teacher} onClick={() => select(r)}>
          <div>
            <strong>{r.title}</strong>
            <small>
              {teacher ? r.name + ", " + r.email + ". " : ""}
              Submitted {when(r.submittedAt)}
            </small>
          </div>
          <span className="pill">
            {r.status === "Graded" ? r.score + " / " + r.maximum : r.status}
          </span>
          {r.held ? <Lock aria-label={teacher ? "Not released to students" : "Not released yet"} /> : <ArrowRight aria-hidden="true" />}
        </button>
      ))}
    </>
  );
}
function Review({ item, teacher, back }: any) {
  const { data, error } = useData("submissions/" + item.id),
    [failure, fail] = useState("");
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        try {
          await api("submissions/" + item.id + "/review", {
            points: data.map((q, i) =>
              isAutomatic(q.type) ? q.earned : Number(f.get(String(i))),
            ),
            feedback: f.get("feedback"),
          });
          back();
        } catch (e) {
          fail(e.message);
        }
      }}
    >
      <div className="row">
        <button type="button" onClick={back}>
          <ArrowLeft />
          Results
        </button>
        <button type="button" onClick={() => print()}>
          <Printer />
          Print report
        </button>
      </div>
      <h2>{item.title}</h2>
      {teacher && item.held && <p className="notice-line"><Lock aria-hidden="true" />Students can’t see these results until you release them from the {item.kind}.</p>}
      <p>
        {item.name}, {item.email}. {item.status}.
      </p>
      {item.status === "Graded" && item.maximum > 0 && (
        <strong className="pill">
          {item.score} / {item.maximum},{" "}
          {item.score * 100 >= item.passPercent * item.maximum
            ? "passed"
            : "below the pass mark"}
        </strong>
      )}
      {data?.map((q, i) => (
        <section className="panel stack" key={i}>
          <b>
            {i + 1}. {q.question}
          </b>
          <pre>{q.answer || "No response"}</pre>
          {typeof q.correct === "boolean" && (
            <small>
              {q.correct
                ? "Correct"
                : q.earned > 0
                  ? "Partial credit"
                  : "Incorrect"}
            </small>
          )}
          {teacher && !isAutomatic(q.type) ? (
            <label>
              Points out of {q.points}
              <input
                type="number"
                name={String(i)}
                min="0"
                max={q.points}
                defaultValue={q.earned ?? ""}
                required
              />
            </label>
          ) : (
            <small>
              {q.earned ?? "Pending"} / {q.points} points
            </small>
          )}
        </section>
      ))}
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {teacher && data ? (
        <>
          <label>
            Feedback
            <textarea
              name="feedback"
              defaultValue={item.feedback || ""}
              required
              maxLength={5000}
            />
          </label>
          <button className="primary">Publish feedback</button>
        </>
      ) : (
        <p>{item.feedback}</p>
      )}
    </form>
  );
}
