import { useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from "lucide-react";
import { api, useData } from "./api";
import { useFeatures } from "./features";

export function Audience({ value = "" }: { value?: string }) {
  const { data, error } = useData("classes");
  return (
    <label>
      Audience
      <select
        key={data ? "loaded" : "pending"}
        name="classId"
        required
        defaultValue={value}
      >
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

type QuestionKind = "mcq" | "exact" | "multiple" | "written" | "coding";
export const questionTypes: Record<QuestionKind, string> = {
  mcq: "Multiple choice, one correct",
  exact: "Short answer, exact match",
  multiple: "Multiple answer, select all that apply",
  written: "Written, marked by you",
  coding: "Code, marked by you",
};
type DraftQuestion = {
  id: number;
  type: QuestionKind;
  questionText: string;
  points: number;
  options: string[];
  selected: number[];
  exactAnswer: string;
  category: string;
  difficulty: string;
  scoring: string;
  penalty: number;
};
const makeQuestion = (id: number, type: QuestionKind): DraftQuestion => ({
  id,
  type,
  questionText: "",
  points: 5,
  options: ["", "", "", ""],
  selected: [],
  exactAnswer: "",
  category: "",
  difficulty: "foundation",
  scoring: "exact",
  penalty: 0,
});
function localDate(value?: string | number | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

export function Composer({
  kind,
  close,
  id,
  initial,
}: {
  kind: string;
  close: () => void;
  id?: string;
  initial?: any;
}) {
  const [questions, set] = useState<DraftQuestion[]>(() =>
    initial
      ? initial.questions.map((q: any, i: number) => ({
          ...makeQuestion(i, q.type),
          ...q,
          id: i,
          selected:
            q.correctOptionIndexes ??
            (q.correctOptionIndex === undefined ? [] : [q.correctOptionIndex]),
        }))
      : [makeQuestion(0, kind === "exam" ? "mcq" : "written")],
  );
  const [nextId, setNextId] = useState(questions.length);
  const [busy, wait] = useState(false);
  const upgraded = useFeatures();
  const [removeCode, setRemoveCode] = useState(false);
  const [error, fail] = useState("");
  const [preview, showPreview] = useState<number | null>(null);
  const selectedPreview = questions.find((q) => q.id === preview);
  function patch(id: number, changes: Partial<DraftQuestion>) {
    set((current) =>
      current.map((q) => (q.id === id ? { ...q, ...changes } : q)),
    );
  }
  function move(index: number, direction: number) {
    const target = index + direction;
    const items = [...questions];
    [items[index], items[target]] = [items[target], items[index]];
    set(items);
  }
  return (
    <form
      className="stack exam-composer"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const submitter = (e.nativeEvent as SubmitEvent)
          .submitter as HTMLButtonElement | null;
        const incomplete = questions.find((q) =>
          q.type === "multiple"
            ? q.selected.length < 2
            : q.type === "mcq" && q.selected.length !== 1,
        );
        if (incomplete) {
          fail(
            "Mark the correct options for question " +
              (questions.indexOf(incomplete) + 1) +
              ".",
          );
          return;
        }
        wait(true);
        fail("");
        try {
          await api(
            id ? "exams/" + id : "exams",
            {
              kind,
              title: f.get("title"),
              subject: f.get("subject"),
              description: f.get("description"),
              durationMinutes: Number(f.get("duration")),
              classId: f.get("classId") === "all" ? null : f.get("classId"),
              startTime: f.get("start")
                ? new Date(String(f.get("start"))).toISOString()
                : null,
              publicationState:
                submitter?.value === "draft" ? "draft" : "published",
              passPercent: Number(f.get("pass")),
              shuffleQuestions: f.has("shuffle"),
              closesAt: f.get("closes")
                ? new Date(String(f.get("closes"))).toISOString()
                : null,
              holdResults: f.has("hold"),
              trackFocus: f.has("focus"),
              accessCode: removeCode ? "" : String(f.get("code") || "").trim() || null,
              questions: questions.map((q) => ({
                type: q.type,
                questionText: q.questionText,
                points: q.points,
                category: q.category,
                difficulty: q.difficulty,
                penalty: ["written", "coding"].includes(q.type) ? 0 : q.penalty,
                ...(q.type === "mcq"
                  ? { options: q.options, correctOptionIndex: q.selected[0] }
                  : {}),
                ...(q.type === "multiple"
                  ? {
                      options: q.options,
                      correctOptionIndexes: q.selected,
                      scoring: q.scoring,
                    }
                  : {}),
                ...(q.type === "exact" ? { exactAnswer: q.exactAnswer } : {}),
              })),
            },
            id ? "PUT" : "POST",
          );
          close();
        } catch (error) {
          fail(error.message);
        } finally {
          wait(false);
        }
      }}
    >
      <div className="row">
        <button
          type="button"
          onClick={() => {
            if (confirm("Discard unsaved changes?")) close();
          }}
        >
          <ArrowLeft />
          Cancel
        </button>
        <h2>
          {id ? "Edit" : "New"} {kind}
        </h2>
      </div>
      <section className="panel stack">
        <label>
          Title
          <input
            name="title"
            maxLength={200}
            required
            defaultValue={initial?.title}
          />
        </label>
        <div className="split">
          <label>
            {kind === "exam" ? "Subject" : "Target role"}
            <input
              name="subject"
              maxLength={200}
              required
              defaultValue={initial?.subject}
            />
          </label>
          <Audience value={initial ? (initial.classes?.[0] ?? "all") : ""} />
        </div>
        <label>
          Instructions
          <textarea
            name="description"
            maxLength={8000}
            defaultValue={initial?.description}
          />
        </label>
        <div className="split">
          <label>
            Duration in minutes
            <input
              name="duration"
              type="number"
              min="1"
              max="360"
              required
              defaultValue={initial?.durationMinutes ?? 30}
            />
          </label>
          <label>
            Opens at (optional)
            <input
              name="start"
              type="datetime-local"
              defaultValue={localDate(initial?.startTime)}
            />
          </label>
        </div>
        <div className="split">
          <label>
            Pass mark (%)
            <input
              name="pass"
              type="number"
              min="0"
              max="100"
              required
              defaultValue={initial?.passPercent ?? 60}
            />
          </label>
          <label className="option">
            <input
              type="checkbox"
              name="shuffle"
              defaultChecked={initial?.shuffleQuestions}
            />
            Shuffle question order per student
          </label>
        </div>
      </section>
      {upgraded && (
        <section className="panel stack">
          <h2>Exam conditions</h2>
          <div className="split">
            <label>
              Closes at (optional)
              <input name="closes" type="datetime-local" defaultValue={localDate(initial?.closesAt)} />
              <small>Nobody can start after this, and running attempts end.</small>
            </label>
            <label>
              Access code (optional)
              <input name="code" autoComplete="off" spellCheck={false} maxLength={40} disabled={removeCode} placeholder={initial?.hasAccessCode ? "Leave empty to keep the current code" : ""} />
              <small>Students type this to start. Read it out when everyone is ready.</small>
            </label>
          </div>
          {initial?.hasAccessCode && (
            <label className="option"><input type="checkbox" checked={removeCode} onChange={(event) => setRemoveCode(event.target.checked)} />Remove the access code</label>
          )}
          <label className="option"><input type="checkbox" name="hold" defaultChecked={initial?.holdResults} />Hide scores until I release them</label>
          <label className="option"><input type="checkbox" name="focus" defaultChecked={initial?.trackFocus} />Record when students leave the page, and tell them before they start</label>
        </section>
      )}
      {questions.map((q, i) => (
        <section className="panel stack author-question" key={q.id}>
          <div className="row">
            <h2>Question {i + 1}</h2>
            <div className="editor-tools">
              <button
                type="button"
                aria-label="Move question up"
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </button>
              <button
                type="button"
                aria-label="Move question down"
                disabled={i === questions.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </button>
              <button
                type="button"
                aria-label="Remove question"
                disabled={questions.length === 1}
                onClick={() =>
                  set(questions.filter((item) => item.id !== q.id))
                }
              >
                <Trash2 />
              </button>
            </div>
          </div>
          <div className="split">
            <label>
              Response type
              <select
                value={q.type}
                onChange={(e) =>
                  patch(q.id, {
                    type: e.target.value as QuestionKind,
                    selected: [],
                  })
                }
              >
                {Object.entries(questionTypes).map(([key, name]) => (
                  <option value={key} key={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Points
              <input
                name={"points" + q.id}
                type="number"
                min="1"
                max="100"
                required
                value={q.points}
                onChange={(e) =>
                  patch(q.id, { points: Number(e.target.value) })
                }
              />
            </label>
          </div>
          <label>
            Prompt
            <textarea
              name={"prompt" + q.id}
              maxLength={5000}
              required
              value={q.questionText}
              onChange={(e) => patch(q.id, { questionText: e.target.value })}
            />
          </label>
          <div className="split">
            <label>
              Category
              <input
                maxLength={120}
                value={q.category}
                onChange={(e) => patch(q.id, { category: e.target.value })}
              />
            </label>
            <label>
              Difficulty
              <select
                value={q.difficulty}
                onChange={(e) => patch(q.id, { difficulty: e.target.value })}
              >
                <option value="foundation">Foundation</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </label>
          </div>
          {(q.type === "mcq" || q.type === "multiple") && (
            <>
              <small>
                {q.type === "mcq"
                  ? "Select one correct option."
                  : "Select at least two correct options."}
              </small>
              {q.options.map((value, n) => (
                <div className="option" key={n}>
                  <input
                    type={q.type === "mcq" ? "radio" : "checkbox"}
                    name={"correct" + q.id}
                    aria-label={"Correct option " + (n + 1)}
                    checked={q.selected.includes(n)}
                    onChange={(e) =>
                      patch(q.id, {
                        selected:
                          q.type === "mcq"
                            ? [n]
                            : e.target.checked
                              ? [...q.selected, n]
                              : q.selected.filter((k) => k !== n),
                      })
                    }
                  />
                  <input
                    name={"option" + q.id}
                    aria-label={"Option " + (n + 1)}
                    placeholder={"Option " + (n + 1)}
                    maxLength={200}
                    required
                    value={value}
                    onChange={(e) =>
                      patch(q.id, {
                        options: q.options.map((o, k) =>
                          k === n ? e.target.value : o,
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    aria-label={"Remove option " + (n + 1)}
                    disabled={q.options.length <= 2}
                    onClick={() =>
                      patch(q.id, {
                        options: q.options.filter((_, k) => k !== n),
                        selected: q.selected
                          .filter((k) => k !== n)
                          .map((k) => (k > n ? k - 1 : k)),
                      })
                    }
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
              <button
                type="button"
                disabled={q.options.length >= 6}
                onClick={() => patch(q.id, { options: [...q.options, ""] })}
              >
                <Plus />
                Add option
              </button>
            </>
          )}
          {q.type === "exact" && (
            <label>
              Accepted answer
              <input
                required
                maxLength={200}
                value={q.exactAnswer}
                onChange={(e) => patch(q.id, { exactAnswer: e.target.value })}
              />
              <small>Ignores letter case and surrounding spaces.</small>
            </label>
          )}
          {["mcq", "multiple", "exact"].includes(q.type) && (
            <div className="split">
              {q.type === "multiple" && (
                <label>
                  Scoring
                  <select
                    value={q.scoring}
                    onChange={(e) => patch(q.id, { scoring: e.target.value })}
                  >
                    <option value="exact">All correct options required</option>
                    <option value="partial">
                      Partial credit for correct selections only
                    </option>
                  </select>
                </label>
              )}
              <label>
                Wrong-answer penalty
                <input
                  type="number"
                  min="0"
                  max={q.points}
                  required
                  value={q.penalty}
                  onChange={(e) =>
                    patch(q.id, { penalty: Number(e.target.value) })
                  }
                />
              </label>
            </div>
          )}
          <button
            type="button"
            aria-expanded={preview === q.id}
            onClick={() => showPreview(preview === q.id ? null : q.id)}
          >
            Student preview
          </button>
          {selectedPreview?.id === q.id && (
            <div className="question-preview" aria-label="Student preview">
              <strong>
                {q.questionText || "Your prompt will appear here"}
              </strong>
              {["multiple", "mcq"].includes(q.type) ? (
                <ul>
                  {q.options.map((value, index) => (
                    <li key={index}>{value || "Option " + (index + 1)}</li>
                  ))}
                </ul>
              ) : (
                <small>
                  {q.type === "exact" ? "Short answer" : "Written response"}
                </small>
              )}
            </div>
          )}
        </section>
      ))}
      {error && <div role="alert">{error}</div>}
      <div className="row composer-footer">
        <button
          type="button"
          disabled={questions.length >= 50}
          onClick={() => {
            set([...questions, makeQuestion(nextId, questions.at(-1).type)]);
            setNextId(nextId + 1);
          }}
        >
          <Plus />
          Add question
        </button>
        <small>
          {questions.length} {questions.length === 1 ? "question" : "questions"},{" "}
          {questions.reduce((sum, q) => sum + q.points, 0)} points
        </small>
        <button type="submit" disabled={busy} value="draft">
          Save draft
        </button>
        <button
          type="submit"
          disabled={busy}
          value="published"
          className="primary"
        >
          Publish {kind}
        </button>
      </div>
    </form>
  );
}
