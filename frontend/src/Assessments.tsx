import { persistAttemptDraft, recoverAttemptDraft } from "./attemptDraft";
import type { Answer, AttemptWork } from "./attemptDraft";
import { useEffect, useState, useRef } from "react";
import {
  BarChart3,
  Code2,
  PenLine,
  Video,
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
import { Bars, Trend } from "./charts";
import { useTests, Verdicts, Workbench } from "./Code";
import { Composer, questionTypes } from "./Composer";
import { Allowances, Practised } from "./ExamTools";
import { useFeatures } from "./features";
import { LiveForm, LiveList, LiveRoom } from "./Live";
import { Avatar } from "./photos";
import { Practice } from "./Practice";
import type { GuidePart } from "./QuestionTools";
import { languages, useLanguages } from "./run";
import type { CodeTest, Language } from "./run";
import { Aperture, Chips, Empty, Loading, Modal, Stat, Tilt, until, useNow } from "./ui";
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
  practice: number;
  tries: number;
  best: number | null;
  extraMinutes: number;
  mine: number;
};
type Question = {
  id: string;
  type: string;
  questionText: string;
  points: number;
  options?: string[];
  language?: Language;
  starter?: string;
  tests?: CodeTest[];
  hiddenTests?: number;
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
  return e.practice ? "Practice" : "Open";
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
  const upgraded = useFeatures();
  const live = useData<any[]>(kind === "interview" && upgraded ? "live" : "");
  const [choosing, choose] = useState(false);
  const [planning, plan] = useState<string>();
  const [room, enter] = useState("");
  const [compose, edit] = useState<false | "written" | "coding" | "mcq">(false),
    [entry, select] = useState<Entry>(),
    [attempt, start] = useState<Attempt>(),
    [query, search] = useState(""),
    [failure, fail] = useState(""),
    [busy, wait] = useState(false);
  const [editing, setEditing] = useState<{ id: string; data: any }>();
  const [filter, setFilter] = useState("all");
  const [report, showReport] = useState("");
  const [drill, practise] = useState("");
  const [code, setCode] = useState("");
  const now = useNow();
  const matching = data?.filter((e) => e.kind === kind && (e.title + " " + e.subject).toLowerCase().includes(query.toLowerCase()));
  const list = matching?.filter((e) => filter === "all" || stateOf(e, now) === filter);
  const states = teacher ? ["Open", "Practice", "Scheduled", "Draft", "Closed"] : ["In progress", "Open", "Practice", "Scheduled", "Submitted", "Closed"];
  const Icon = kind === "exam" ? FileText : MessagesSquare;
  if (drill) return <Practice id={drill} back={() => { practise(""); reload(); }} />;
  if (report) return <Analytics id={report} back={() => showReport("")} />;
  if (entry && attempt)
    return <Session entry={entry} attempt={attempt} results={results} />;
  if (room) return <LiveRoom id={room} teacher={teacher} back={() => { enter(""); live.reload(); }} />;
  if (planning !== undefined) return <LiveForm id={planning || undefined} close={() => { plan(undefined); lock(false); live.reload(); }} />;
  if (compose || editing)
    return (
      <Composer
        kind={kind}
        first={compose || undefined}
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
        <button className="icon-button" title="Refresh" aria-label="Refresh" onClick={() => { reload(); live.reload(); }}>
          <RefreshCw />
        </button>
        {teacher && (
          <button
            className="primary"
            onClick={() => {
              if (kind === "interview") return choose(true);
              edit("mcq");
              lock(true);
            }}
          >
            <Plus />
            New {kind}
          </button>
        )}
      </div>
      {matching && matching.length > 0 && <Chips label="Filter by status" value={filter} choose={setFilter} options={[
        { value: "all", name: "All", count: matching.length },
        ...states.map((state) => ({ value: state, name: state, count: matching.filter((e) => stateOf(e, now) === state).length })).filter((option) => option.count || option.value === filter),
      ]} />}
      {choosing && (
        <Modal title="New interview" close={() => choose(false)}>
          <h2>What kind of interview?</h2>
          <div className="kinds">
            <button onClick={() => { choose(false); edit("written"); lock(true); }}><PenLine aria-hidden="true" /><strong>Written interview</strong><small>Students answer your prompts in their own time. You mark each response.</small></button>
            <button onClick={() => { choose(false); edit("coding"); lock(true); }}><Code2 aria-hidden="true" /><strong>Coding interview</strong><small>Students solve problems in a live compiler against your tests.</small></button>
            <button disabled={!upgraded} onClick={() => { choose(false); plan(""); lock(true); }}><Video aria-hidden="true" /><strong>Live interview</strong><small>Meet one student at a set time, with a video link, a shared editor and private notes.</small></button>
          </div>
        </Modal>
      )}
      {live.error && <div role="alert">{live.error}</div>}
      {live.data && live.data.length > 0 && <LiveList list={live.data} teacher={teacher} open={enter} edit={(key) => { plan(key); lock(true); }} changed={live.reload} />}
      {live.data && live.data.length > 0 && matching && matching.length > 0 && <h2>Written and coding interviews</h2>}
      {error ? (
        <div role="alert">{error}</div>
      ) : !list ? (
        <Loading />
      ) : list.length === 0 && live.data?.length && !matching?.length ? null : list.length === 0 ? (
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
                <div><dt>{e.practice && !teacher ? "Your tries" : "Time"}</dt><dd>{e.practice ? (teacher ? "No limit" : e.tries) : e.durationMinutes + e.extraMinutes + " min"}</dd></div>
                <div><dt>Questions</dt><dd>{e.count}</dd></div>
                <div><dt>Set by</dt><dd>{e.author}</dd></div>
              </dl>
              {Boolean(e.practice) && e.best != null && <small className="timing"><Check aria-hidden="true" />Your best is {e.best}%</small>}
              {timing(e, now) && <small className="timing"><Clock3 aria-hidden="true" />{timing(e, now)}</small>}
              <button
                onClick={() => {
                  if (e.finished) return results();
                  if (!teacher && stateOf(e, now) === "Practice") return practise(e.id);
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
                      : stateOf(e, now) === "Practice" ? "Practise" : "View details"}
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
              {entry.practice ? "Practice test" : entry.durationMinutes + entry.extraMinutes + " minutes"}, {entry.count} {entry.count === 1 ? "question" : "questions"}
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
                  {entry.extraMinutes > 0 && <li>Your time includes {entry.extraMinutes} extra minutes.</li>}
                  <li>The timer keeps running if you leave. When it ends, Iris submits your last saved answers.</li>
                  <li>Your teacher marks written and coding answers.</li>
                  <li>In code questions you can run your program as often as you like.</li>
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
                  {Boolean(entry.mine) && <button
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
                  </button>}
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
  const upgraded = useFeatures();
  const progress = useData("exams/" + id + "/progress");
  return (
    <>
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {data?.practice ? <><strong>Who has practised</strong><Practised id={id} /></> : <>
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
        <div key={r.email} className="person">
          <Avatar email={r.email} name={r.name} />
          <span>
          <strong>{r.name}</strong>
          <small>
            {r.email}.{" "}
            {r.finished
              ? "Submitted."
              : r.saved + " responses saved, ends " + when(r.deadline) + "."}
            {r.departures > 0 && ` Left the page ${r.departures} ${r.departures === 1 ? "time" : "times"}, ${r.awaySeconds} seconds in total.`}
          </small>
          </span>
        </div>
      ))}
      {data && data.publicationState === "published" && upgraded && <Allowances id={id} classes={data.classes ?? []} people={progress.data ?? []} changed={progress.reload} />}
      </>}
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
            {q.language && `${languages[q.language]}, ${q.tests.length} ${q.tests.length === 1 ? "test" : "tests"}.`}
            {q.guide && " Marks for " + q.guide.map((part: GuidePart) => `${part.name} (${part.points})`).join(", ") + "."}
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
  const [deadline, extend] = useState(() => Date.now() + attempt.remaining);
  const [seconds, tick] = useState(Math.ceil(attempt.remaining / 1000));
  const latest = useRef(work);
  const saved = useRef(server);
  const revision = useRef(attempt.revision);
  const queue = useRef(Promise.resolve());
  const submitted = useRef(false);
  const finished = useRef(false);
  const { questions } = attempt;
  const q = questions[index];
  // Untouched starting code is not an answer yet.
  const done = (p: Question) => answered(answers[p.id]) && answers[p.id] !== p.starter;
  const count = questions.filter(done).length;

  function changeWork(next: AttemptWork) {
    latest.current = next;
    const stored = persistAttemptDraft(attempt.id, saved.current, next);
    setWork(next);
    say(stored ? "Saving…" : "Saving… Keep this tab open.");
  }

  /** The teacher may have added time since this page was opened. */
  function addTime(remaining: number) {
    const next = Date.now() + remaining;
    extend((current) => (next > current + 5000 ? next : current));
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
        const result = await api<{ finished: boolean; revision: number; remaining: number }>(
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
        addTime(result.remaining);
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
    if (seconds) return;
    api<{ remaining: number }>("attempts/" + attempt.id + "/time", undefined, "GET", AbortSignal.timeout(4000))
      .then(({ remaining }) => (remaining > 5000 ? addTime(remaining) : send(true)), () => send(true));
  }, [seconds]);
  useEffect(() => {
    if (!attempt.trackFocus) return;
    let left = 0, reported = false, timer = 0;
    const report = (body: object) => { api("attempts/" + attempt.id + "/departure", body).catch(() => {}); };
    // Page visibility only. Iris never sees what was opened instead.
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.hidden) {
        left = Date.now();
        // Reported while away, so someone who never comes back is counted too.
        timer = window.setTimeout(() => { if (!finished.current) { reported = true; report({ seconds: 0 }); } }, 2000);
      } else if (left && !finished.current) {
        const away = Math.round((Date.now() - left) / 1000);
        left = 0;
        if (away >= 2) report({ seconds: Math.min(away, 21600), returned: reported });
        reported = false;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", onVisibility); };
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
          <Aperture size={62} blades={9} open={0.08 + 0.88 * Math.min(1, seconds / ((entry.durationMinutes + entry.extraMinutes) * 60))} />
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
            ) : q.type === "coding" && q.language ? (
              <Workbench
                language={q.language}
                code={String(answers[q.id] ?? q.starter ?? "")}
                change={answer}
                starter={q.starter}
                tests={q.tests}
                hiddenTests={q.hiddenTests}
                disabled={busy || seconds === 0}
              />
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
                  (done(p) ? "answered " : "") +
                  (flags.includes(p.id) ? "review-mark" : "")
                }
                aria-label={
                  "Question " +
                  (i + 1) +
                  (done(p) ? ", answered" : ", unanswered") +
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
  const [state, setState] = useState("all");
  const [subject, setSubject] = useState("");
  const found =
    data?.filter((r) =>
      (!subject || r.subject === subject) &&
      [r.title, r.email, r.name, r.kind, r.status, r.subject]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
    ) || [];
  const matches = found.filter((r) => state === "all" || r.status === state);
  const subjects = [...new Set<string>((data ?? []).map((r) => r.subject).filter(Boolean))].sort();
  // An attempt that was taken again no longer counts.
  const graded = matches.filter((r) => r.status === "Graded" && r.maximum > 0 && !r.replaced);
  const average = graded.length
    ? Math.round((graded.reduce((sum, r) => sum + r.score / r.maximum, 0) * 100) / graded.length)
    : null;
  // The API lists newest first. A trend reads oldest to newest.
  const history = [...graded].reverse().slice(-12);
  const bySubject = subjects.map((name) => {
    const rows = graded.filter((r) => r.subject === name);
    return { name, count: rows.length, value: rows.length ? Math.round((rows.reduce((sum, r) => sum + r.score / r.maximum, 0) * 100) / rows.length) : 0 };
  }).filter((row) => row.count);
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
        {subjects.length > 1 && <select className="catalog-filter" aria-label="Filter by subject" value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">All subjects</option>{subjects.map((name) => <option key={name}>{name}</option>)}</select>}
        <button className="icon-button" onClick={reload} title="Refresh" aria-label="Refresh">
          <RefreshCw />
        </button>
      </div>
      {data && data.length > 0 && <Chips label="Filter by result" value={state} choose={setState} options={[{ value: "all", name: "All", count: found.length }, ...["Pending review", "Graded", "Awaiting release"].map((value) => ({ value, name: value, count: found.filter((r) => r.status === value).length })).filter((option) => option.count || option.value === state)]} />}
      {error && <div role="alert">{error}</div>}
      {!data && !error && <Loading />}
      {data?.length === 0 && <Empty Icon={Check} title="No submissions yet">Completed exams and interviews will appear here.</Empty>}
      {data?.length > 0 && (
        <div className="stats">
          <Stat label="Submissions" value={matches.length} />
          <Stat label={teacher ? "To review" : "Being marked"} value={matches.filter((r) => r.status === "Pending review").length} />
          <Stat label="Average" value={average} suffix="%" />
          {!teacher && <Stat label="Best score" value={graded.length ? Math.max(...graded.map((r) => percent(r.score, r.maximum))) : null} suffix="%" />}
          <Stat label={teacher ? "Reached the pass mark" : "Passed"} value={graded.length ? Math.round((graded.filter((r) => r.score * 100 >= r.passPercent * r.maximum).length * 100) / graded.length) : null} suffix="%" />
        </div>
      )}
      {bySubject.length > 1 && <section className="panel"><Bars title="Average by subject" label="Subject" data={bySubject.map((row) => ({ name: row.name, value: row.value, detail: row.count + " marked" }))} /></section>}
      {!teacher && history.length > 1 && (
        <section className="panel"><Trend title="Your scores over time" note={`Last ${history.length} marked assessments.`} data={history.map((r) => ({ name: r.title, when: when(r.submittedAt), value: percent(r.score, r.maximum) }))} /></section>
      )}
      {data?.length > 0 && !matches.length && <p>No matching results.</p>}
      {matches.map((r) => (
        <button className="record" key={r.id} disabled={r.held && !teacher} onClick={() => select(r)}>
          {teacher && <Avatar email={r.email} name={r.name} />}
          <div>
            <strong>{r.title}</strong>
            <small>
              {teacher ? r.name + ", " + r.email + ". " : ""}
              {r.subject && r.subject + ". "}Submitted {when(r.submittedAt)}
            </small>
          </div>
          {r.replaced && <span className="pill warning">Earlier attempt</span>}
          <span className="pill">
            {r.status === "Graded" ? r.score + " / " + r.maximum : r.status}
          </span>
          {r.held ? <Lock aria-label={teacher ? "Not released to students" : "Not released yet"} /> : <ArrowRight aria-hidden="true" />}
        </button>
      ))}
    </>
  );
}
function CodeReview({ question, owner, done }: { question: any; owner: string; done: (result: { passed: number; total: number }) => void }) {
  const checks = useTests(question.language, owner);
  const available = useLanguages().includes(question.language);
  const { language, answer, tests = [] } = question;
  return (
    <>
      <Workbench language={language} owner={owner} code={answer} label="Student’s code" readOnly rows={12} />
      {question.total > 0 && !checks.list && <small>Last run: {question.passed} of {question.total} tests passed.</small>}
      {tests.length > 0 && available && <div><button type="button" className="primary" disabled={checks.busy} onClick={async () => {
        const list = await checks.check(answer, tests);
        if (list) done({ passed: list.filter((entry) => entry.passed).length, total: list.length });
      }}>{checks.busy ? "Testing…" : `Run all ${tests.length} tests`}</button></div>}
      {checks.error && <div role="alert">{checks.error}</div>}
      {checks.list && <Verdicts list={checks.list} />}
    </>
  );
}

function Review({ item, teacher, back }: any) {
  const { data, error } = useData("submissions/" + item.id),
    [failure, fail] = useState("");
  const [checks, setChecks] = useState<Record<number, { passed: number; total: number }>>({});
  const [parts, mark] = useState<Record<number, (number | "")[]>>({});
  const partsOf = (q: any, i: number): (number | "")[] => parts[i] ?? q.guide.map((part: GuidePart) => part.earned ?? "");
  const totalOf = (q: any, i: number) => partsOf(q, i).reduce<number>((sum, value) => sum + Number(value), 0);
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        try {
          await api("submissions/" + item.id + "/review", {
            points: data.map((q, i) =>
              isAutomatic(q.type) ? q.earned : q.guide ? totalOf(q, i) : Number(f.get(String(i))),
            ),
            feedback: f.get("feedback"),
            checks: data.map((_, i) => checks[i] ?? null),
            guides: data.map((q, i) => (q.guide ? partsOf(q, i).map(Number) : null)),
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
          {q.language && q.answer ? (
            teacher ? <CodeReview question={q} owner={item.id} done={(result) => {
              setChecks((current) => ({ ...current, [i]: result }));
              // A starting point for the marks. The teacher still decides.
              const field = document.querySelector<HTMLInputElement>(`input[name="${i}"]`);
              if (field && !field.value) field.value = String(Math.round((q.points * result.passed) / result.total));
            }} /> : <><Workbench language={q.language} code={q.answer} label={"Your code for question " + (i + 1)} readOnly rows={10} />{q.total > 0 && <strong className={"pill " + (q.passed === q.total ? "good" : "warning")}>{q.passed} of {q.total} tests passed</strong>}</>
          ) : <pre>{q.answer || "No response"}</pre>}
          {typeof q.correct === "boolean" && (
            <small>
              {q.correct
                ? "Correct"
                : q.earned > 0
                  ? "Partial credit"
                  : "Incorrect"}
            </small>
          )}
          {q.guide && (teacher ? (
            <fieldset className="guide-marks">
              <legend>Marks for each part</legend>
              {q.guide.map((part: GuidePart, n: number) => (
                <label key={n}>{part.name}, out of {part.points}
                  <input type="number" min="0" max={part.points} required value={partsOf(q, i)[n]} onChange={(e) => mark({ ...parts, [i]: partsOf(q, i).map((value, k) => (k !== n ? value : e.target.value === "" ? "" : Number(e.target.value))) })} />
                </label>
              ))}
            </fieldset>
          ) : <ul className="plain-list">{q.guide.map((part: GuidePart, n: number) => <li key={n}><span>{part.name}</span><strong>{part.earned ?? "—"} / {part.points}</strong></li>)}</ul>)}
          {teacher && !isAutomatic(q.type) && !q.guide ? (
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
              {teacher && q.guide ? totalOf(q, i) : q.earned ?? "Pending"} / {q.points} points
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
