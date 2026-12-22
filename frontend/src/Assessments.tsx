import { persistAttemptDraft, recoverAttemptDraft } from "./attemptDraft";
import type { Answer, AttemptWork } from "./attemptDraft";
import { AnimatedNumber } from "./vendor/skiper/AnimatedNumber";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import type { ReactNode } from "react";
import {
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
import { api, useData, when } from "./api";
import { Composer, questionTypes } from "./Composer";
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
};
function AssessmentDialog({ title, busy, close, children }: {
  title: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="assessment-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <section className="panel stack">{children}</section>
    </dialog>
  );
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
        <p>Loading…</p>
      ) : list.length === 0 ? (
        <div className="empty">
          <Icon />
          <h2>{query || filter !== "all" ? "No matches" : "No " + kind + "s yet"}</h2>
          <p>
            {query || filter !== "all" ? "Try another search or status filter."
              : teacher
                ? "Create your first " + kind + " to share it with students."
                : "Published " + kind + "s will appear here."}
          </p>
        </div>
      ) : (
        <div className="cards">
          {list.map((e) => (
            <article key={e.id}>
              <div className="row">
                <span className="pill">{e.subject}</span>
                <small>
                  {e.publicationState === "draft"
                    ? "Draft"
                    : e.finished
                      ? "Submitted"
                      : e.deadline
                        ? "In progress"
                        : Date.parse(e.startTime) > Date.now()
                          ? "Scheduled"
                          : "Open"}
                </small>
              </div>
              <h2>{e.title}</h2>
              <p>{e.description}</p>
              <div className="meta">
                <Clock3 />
                {e.durationMinutes} min · {e.count} questions
              </div>
              <small>
                {e.author}
                {e.startTime ? " · Opens " + when(e.startTime) : ""}
              </small>
              <button
                onClick={() => {
                  if (e.finished) return results();
                  select(e);
                  fail("");
                }}
              >
                {teacher
                  ? "Manage"
                  : e.finished
                    ? "View results"
                    : e.deadline
                      ? "Resume"
                      : "View details"}
                <ArrowRight />
              </button>
            </article>
          ))}
        </div>
      )}
      {entry && (
        <AssessmentDialog title={entry.title} busy={busy} close={() => select(undefined)}>
            <h2>{entry.title}</h2>
            <p>{entry.description}</p>
            <strong>
              {entry.durationMinutes} minutes · {entry.count} questions
            </strong>
            {teacher ? (
              <Preview
                id={entry.id}
                edit={(data) => {
                  setEditing({ id: entry.id, data });
                  select(undefined);
                  lock(true);
                }}
              />
            ) : (
              <p>
                One attempt. The timer keeps running if you leave. At the
                deadline, Iris submits your last saved answers. Written and
                coding answers are reviewed by your teacher.
              </p>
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
                  disabled={busy}
                  onClick={async () => {
                    wait(true);
                    try {
                      const a = await api("exams/" + entry.id + "/start", {});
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
          </AssessmentDialog>
      )}
    </>
  );
}
function Preview({ id, edit }: { id: string; edit: (data: any) => void }) {
  const { data, error } = useData<any>("exams/" + id);
  const progress = useData("exams/" + id + "/progress");
  return (
    <>
      {error && <div role="alert">{error}</div>}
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
          <strong>
            {r.name} · {r.email}
          </strong>
          <small>
            {r.finished
              ? "Submitted"
              : r.saved + " responses saved · Ends " + when(r.deadline)}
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
            {questionTypes[q.type]} · {q.points} pts{" "}
            {q.options &&
              "· Key: " +
                (q.correctOptionIndexes ?? [q.correctOptionIndex])
                  .map((index) => q.options[index])
                  .join(", ")}
            {q.exactAnswer && "· Key: " + q.exactAnswer}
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
    <div className="stack">
      <div className="row">
        <h2>{entry.title}</h2>
        <strong className={seconds < 60 ? "danger" : "pill"}>
          <Clock3 /> {Math.floor(seconds / 60)}:
          {String(seconds % 60).padStart(2, "0")}
        </strong>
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
            Question {index + 1} · {q.points} pts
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
                  ? "Code · teacher reviewed"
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
    ? Math.round(
        (graded.reduce((sum, r) => sum + r.score / r.maximum, 0) * 100) /
          graded.length,
      ) + "%"
    : "—";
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
      {!data && !error && <p>Loading…</p>}
      {data?.length === 0 && (
        <div className="empty">
          <Check />
          <h2>No submissions yet</h2>
          <p>Completed exams and interviews will appear here.</p>
        </div>
      )}
      {data?.length > 0 && (
        <div className="metrics">
          <div>
            Submissions
            <b>
              <AnimatedNumber value={matches.length} />
            </b>
          </div>
          <div>
            To review
            <b>{matches.filter((r) => r.status === "Pending review").length}</b>
          </div>
          <div>
            Average<b>{average}</b>
          </div>
        </div>
      )}
      {data?.length > 0 && !matches.length && <p>No matching results.</p>}
      {matches.map((r) => (
        <button className="record" key={r.id} onClick={() => select(r)}>
          <div>
            <strong>{r.title}</strong>
            <small>
              {teacher ? r.email + " · " : ""}
              {when(r.submittedAt)}
            </small>
          </div>
          <span className="pill">
            {r.status === "Graded" ? r.score + " / " + r.maximum : r.status}
          </span>
          <ArrowRight />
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
      <p>
        {item.name} · {item.email} · {item.status}
      </p>
      {item.status === "Graded" && item.maximum > 0 && (
        <strong className="pill">
          {item.score} / {item.maximum} ·{" "}
          {item.score * 100 >= item.passPercent * item.maximum
            ? "Passed"
            : "Below pass threshold"}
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
