import { AnimatedNumber } from "./vendor/skiper/AnimatedNumber";
import { useEffect, useState, useRef } from "react";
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
} from "lucide-react";
import { api, useData, when } from "./api";
import { Composer } from "./Composer";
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
};
type Question = {
  id: string;
  type: string;
  questionText: string;
  points: number;
  options?: string[];
};
type Attempt = {
  id: string;
  questions: Question[];
  answers: Record<string, string | number>;
  remaining: number;
};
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
  const list = data?.filter(
    (e) =>
      e.kind === kind &&
      (e.title + " " + e.subject).toLowerCase().includes(query.toLowerCase()),
  );
  const Icon = kind === "exam" ? FileText : MessagesSquare;
  if (entry && attempt)
    return <Session entry={entry} attempt={attempt} results={results} />;
  if (compose)
    return (
      <Composer
        kind={kind}
        close={() => {
          edit(false);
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
          <h2>{query ? "No matches" : "No " + kind + "s yet"}</h2>
          <p>
            {query
              ? "Try another search."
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
                  {e.finished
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
        <div className="shade">
          <section
            className="panel stack"
            role="dialog"
            aria-modal="true"
            aria-label={entry.title}
          >
            <h2>{entry.title}</h2>
            <p>{entry.description}</p>
            <strong>
              {entry.durationMinutes} minutes · {entry.count} questions
            </strong>
            {teacher ? (
              <Preview id={entry.id} />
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
                <button
                  className="danger"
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
          </section>
        </div>
      )}
    </>
  );
}
function Preview({ id }: { id: string }) {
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
      <strong>Answer key</strong>
      {data?.questions.map((q: any, i: number) => (
        <div key={q.id}>
          <b>
            {i + 1}. {q.questionText}
          </b>
          <p>
            {q.type} · {q.points} pts{" "}
            {q.options && "· Key: " + q.options[q.correctOptionIndex]}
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
  const [index, move] = useState(0),
    [answers, update] = useState(attempt.answers),
    [status, say] = useState("Saved"),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  const [deadline] = useState(() => Date.now() + attempt.remaining);
  const [seconds, tick] = useState(Math.ceil(attempt.remaining / 1000));
  const latest = useRef(answers);
  latest.current = answers;
  const queue = useRef(Promise.resolve()),
    submitted = useRef(false);
  const { questions } = attempt,
    q = questions[index];
  const count = questions.filter((p) =>
    String(answers[p.id] ?? "").trim(),
  ).length;
  function send(final: boolean) {
    if (submitted.current) return;
    if (final) {
      submitted.current = true;
      wait(true);
    }
    const path = "attempts/" + attempt.id + (final ? "/submit" : "/save");
    queue.current = queue.current.then(async () => {
      try {
        const r = await api(path, { answers });
        if (r.finished) {
          results();
          return;
        }
        if (latest.current === answers) say("Saved");
        fail("");
      } catch (e) {
        fail(e.message);
        say("Not saved");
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
  }, []);
  useEffect(() => {
    if (seconds === 0) send(true);
  }, [seconds]);
  useEffect(() => {
    if (answers === attempt.answers) return;
    const timeout = setTimeout(() => send(false), 450);
    const flush = () => {
      if (document.hidden) send(false);
    };
    document.addEventListener("visibilitychange", flush);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", flush);
    };
  }, [answers]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  function answer(value: string | number) {
    update({ ...answers, [q.id]: value });
    say("Saving…");
  }
  return (
    <div className="stack">
      <div className="row">
        <h2>{entry.title}</h2>
        <strong className={seconds < 60 ? "danger" : "pill"}>
          <Clock3 /> {Math.floor(seconds / 60)}:
          {String(seconds % 60).padStart(2, "0")}
        </strong>
      </div>
      <progress max={questions.length} value={count} />
      <div className="row">
        <small>
          {count} of {questions.length} answered
        </small>
        <small aria-live="polite">{status}</small>
      </div>
      {error && (
        <div role="alert">
          {error}{" "}
          <button disabled={busy} onClick={() => send(!seconds)}>
            Retry
          </button>
        </div>
      )}
      <div className="exam">
        <div className="panel stack">
          <small>
            Question {index + 1} · {q.points} pts
          </small>
          <h2>{q.questionText}</h2>
          <fieldset disabled={busy || seconds === 0} className="stack">
            {q.type === "mcq" ? (
              q.options?.map((o, i) => (
                <label className="option" key={i}>
                  <input
                    type="radio"
                    name={q.id}
                    checked={answers[q.id] === i}
                    onChange={() => answer(i)}
                  />
                  {o}
                </label>
              ))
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
                  value={answers[q.id] ?? ""}
                  onChange={(e) => answer(e.target.value)}
                />
              </label>
            )}
          </fieldset>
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
                className={String(answers[p.id] ?? "").trim() ? "answered" : ""}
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
            placeholder="Search results"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button onClick={reload} title="Refresh">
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
              q.type === "mcq" ? q.earned : Number(f.get(String(i))),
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
      {data?.map((q, i) => (
        <section className="panel stack" key={i}>
          <b>
            {i + 1}. {q.question}
          </b>
          <pre>{q.answer || "No response"}</pre>
          {teacher && q.type !== "mcq" ? (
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
