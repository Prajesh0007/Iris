import { useState } from "react";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { api, useData } from "./api";
export function Audience() {
  const { data, error } = useData("classes");
  return (
    <label>
      Audience
      <select name="classId" required defaultValue="">
        <option disabled value="">
          Select audience
        </option>
        <option value="all">All students</option>
        {data?.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      {error && <span role="alert">{error}</span>}
    </label>
  );
}
export function Composer({ kind, close }: { kind: string; close: () => void }) {
  const [questions, set] = useState([
      { id: 0, type: kind === "exam" ? "mcq" : "written" },
    ]),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        wait(true);
        try {
          await api("exams", {
            kind,
            title: f.get("title"),
            subject: f.get("subject"),
            description: f.get("description"),
            durationMinutes: Number(f.get("duration")),
            classId: f.get("classId") === "all" ? null : f.get("classId"),
            startTime: f.get("start")
              ? new Date(String(f.get("start"))).toISOString()
              : null,
            questions: questions.map(({ id, type }) => ({
              type,
              questionText: f.get("prompt" + id),
              points: Number(f.get("points" + id)),
              ...(type === "mcq"
                ? {
                    options: f.getAll("option" + id),
                    correctOptionIndex: Number(f.get("correct" + id)),
                  }
                : {}),
            })),
          });
          close();
        } catch (e) {
          fail(e.message);
        } finally {
          wait(false);
        }
      }}
    >
      <div className="row">
        <button
          type="button"
          onClick={() => {
            if (confirm("Discard this draft?")) close();
          }}
        >
          <ArrowLeft />
          Cancel
        </button>
        <h2>New {kind}</h2>
      </div>
      <section className="panel stack">
        <label>
          Title
          <input name="title" maxLength={200} required />
        </label>
        <div className="split">
          <label>
            {kind === "exam" ? "Subject" : "Target role"}
            <input name="subject" maxLength={200} required />
          </label>
          <Audience />
        </div>
        <label>
          Instructions
          <textarea name="description" maxLength={8000} />
        </label>
        <div className="split">
          <label>
            Duration in minutes
            <input name="duration" type="number" required min="1" max="360" />
          </label>
          <label>
            Opens at · optional
            <input name="start" type="datetime-local" />
          </label>
        </div>
      </section>
      {questions.map(({ id, type }, i) => (
        <section key={id} className="panel stack">
          <div className="row">
            <h2>Question {i + 1}</h2>
            <button
              type="button"
              disabled={questions.length === 1}
              aria-label="Remove question"
              onClick={() => set(questions.filter((q) => q.id !== id))}
            >
              <Trash2 />
            </button>
          </div>
          <div className="split">
            <label>
              Response type
              <select
                value={type}
                onChange={(e) =>
                  set(
                    questions.map((q) =>
                      q.id === id ? { id, type: e.target.value } : q,
                    ),
                  )
                }
              >
                <option value="mcq">Multiple choice</option>
                <option value="written">Written</option>
                <option value="coding">Code · manual review</option>
              </select>
            </label>
            <label>
              Points
              <input
                name={"points" + id}
                type="number"
                min="1"
                max="100"
                required
              />
            </label>
          </div>
          <label>
            Prompt
            <textarea name={"prompt" + id} maxLength={5000} required />
          </label>
          {type === "mcq" && (
            <>
              <small>Enter four options and select the correct answer.</small>
              {[0, 1, 2, 3].map((n) => (
                <div className="option" key={n}>
                  <input
                    type="radio"
                    aria-label={"Correct option " + (n + 1)}
                    name={"correct" + id}
                    required
                    value={n}
                  />
                  <input
                    name={"option" + id}
                    placeholder={"Option " + (n + 1)}
                    maxLength={200}
                    required
                  />
                </div>
              ))}
            </>
          )}
        </section>
      ))}
      {error && <div role="alert">{error}</div>}
      <div className="row">
        <button
          disabled={questions.length >= 50}
          type="button"
          onClick={() =>
            set([...questions, { id: Date.now(), type: questions.at(-1).type }])
          }
        >
          <Plus />
          Add question
        </button>
        <button disabled={busy} className="primary">
          Publish {kind}
        </button>
      </div>
    </form>
  );
}
