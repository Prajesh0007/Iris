import { useState } from "react";
import { Download, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api, useData, when } from "./api";
import { Audience } from "./Composer";
const paths = {
  Classes: "classes",
  Attendance: "attendance",
  Calendar: "academic-events",
  Notices: "notices",
  Library: "notes",
  Assignments: "tasks",
};
async function attachment(f: FormData, limit: number) {
  const file = f.get("file") as File;
  if (!file?.name) return null;
  if (!file.size || file.size > limit)
    throw Error(`Choose a non-empty file up to ${limit / 1_000_000} MB.`);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("Could not read file."));
    reader.readAsDataURL(file);
  });
  return { filename: file.name, data };
}
function Roll() {
  const { data, error } = useData("classes"),
    [id, choose] = useState("");
  return (
    <>
      <label>
        Class
        <select
          name="classId"
          required
          value={id}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">Select class</option>
          {data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {error && <div role="alert">{error}</div>}
      <div className="split">
        <label>
          Date
          <input type="date" name="date" required />
        </label>
        <label>
          Period
          <input name="period" type="number" required min="1" max="24" />
        </label>
      </div>
      <p>Check present students. Saving replaces the roll for this period.</p>
      {data
        ?.find((c) => c.id === id)
        ?.students.map((s: any) => (
          <label className="option" key={s.email}>
            <input type="checkbox" name="present" value={s.email} />
            {s.email}
          </label>
        ))}
    </>
  );
}
function Work({ id, teacher, subs, reload, closed, uploadLimit }: any) {
  const [error, fail] = useState(""),
    [busy, wait] = useState(false);
  return (
    <>
      {subs
        ?.filter((s: any) => s.taskId === id)
        .map((s: any) => (
          <a
            key={s.id}
            href={"/api/task-submissions/" + s.id + "/download"}
            download
          >
            <Download />
            {s.email} · {s.filename} · {when(s.submitted)}
          </a>
        ))}
      {!teacher && !closed && (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            wait(true);
            fail("");
            try {
              await api("task-submissions", {
                taskId: id,
                file: await attachment(new FormData(form), uploadLimit),
              });
              form.reset();
              reload();
            } catch (e) {
              fail(e.message);
            } finally {
              wait(false);
            }
          }}
        >
          <label>
            Upload your work · up to {uploadLimit / 1_000_000} MB
            <input type="file" name="file" required />
          </label>
          <button disabled={busy}>Submit work</button>
          {error && <div role="alert">{error}</div>}
        </form>
      )}
    </>
  );
}
export default function Campus({
  page,
  teacher,
}: {
  page: keyof typeof paths;
  teacher: boolean;
}) {
  const path = paths[page],
    { data, error, reload } = useData(path);
  const [adding, show] = useState(false),
    [failure, fail] = useState(""),
    [busy, wait] = useState(false);
  const [query, search] = useState("");
  const tasks = page === "Assignments",
    notes = page === "Library",
    events = page === "Calendar",
    classes = page === "Classes",
    roll = page === "Attendance";
  const submissions = useData(tasks ? "task-submissions" : "");
  const config = useData<{ maxUploadBytes: number }>(tasks || notes ? "config" : "");
  const uploadLimit = config.data?.maxUploadBytes ?? 3_000_000;
  const term = query.trim().toLowerCase();
  const visible = data?.filter(
    (r) =>
      [
        r.title,
        r.name,
        r.email,
        r.description,
        r.date,
        r.filename,
        r.status,
      ].some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(term),
      ) ||
      r.students?.some((member) => member.email.toLowerCase().includes(term)),
  );

  return (
    <div className="stack">
      <div className="tools">
        <label className="search">
          Search {page.toLowerCase()}
          <input
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="Filter records"
          />
        </label>
        <button
          onClick={() => {
            reload();
            if (tasks) submissions.reload();
          }}
        >
          <RefreshCw />
          Refresh
        </button>
        {teacher && (
          <button
            className="primary"
            onClick={() => {
              show(!adding);
              fail("");
            }}
          >
            {adding ? (
              "Cancel"
            ) : (
              <>
                <Plus />
                {roll
                  ? "Take attendance"
                  : "Add " +
                    (
                      {
                        Classes: "class",
                        Assignments: "assignment",
                        Calendar: "event",
                        Notices: "notice",
                        Library: "resource",
                      } as any
                    )[page]}
              </>
            )}
          </button>
        )}
      </div>
      {adding && (
        <form
          className="panel stack"
          onSubmit={async (e) => {
            e.preventDefault();
            wait(true);
            fail("");
            const f = new FormData(e.currentTarget),
              d = Object.fromEntries(f);
            try {
              let body: any = d;
              if (roll)
                body = {
                  classId: d.classId,
                  date: d.date,
                  period: Number(d.period),
                  present: f.getAll("present"),
                };
              if (classes)
                body = {
                  name: d.name,
                  students: String(d.students)
                    .split(/[,\s]+/)
                    .filter(Boolean),
                };
              if (events)
                body = { ...d, date: new Date(String(d.date)).toISOString() };
              if (tasks || notes)
                body = {
                  ...d,
                  file: await attachment(f, uploadLimit),
                  classId: d.classId === "all" ? null : d.classId,
                  ...(tasks
                    ? { deadline: new Date(String(d.deadline)).toISOString() }
                    : {}),
                };
              await api(path, body);
              show(false);
              reload();
            } catch (e) {
              fail(e.message);
            } finally {
              wait(false);
            }
          }}
        >
          {roll ? (
            <Roll />
          ) : classes ? (
            <>
              <label>
                Class name
                <input name="name" required maxLength={200} />
              </label>
              <label>
                Student emails · comma or line separated
                <textarea name="students" required />
              </label>
            </>
          ) : (
            <>
              <label>
                Title
                <input name="title" required maxLength={200} />
              </label>
              <label>
                Description
                <textarea name="description" required maxLength={8000} />
              </label>
              {(tasks || events) && (
                <label>
                  {tasks ? "Deadline" : "Event date"}
                  <input
                    type="datetime-local"
                    name={tasks ? "deadline" : "date"}
                    required
                  />
                </label>
              )}
              {(tasks || notes) && (
                <>
                  <Audience />
                  <label>
                    Attachment · up to {uploadLimit / 1_000_000} MB
                    <input type="file" required={notes} name="file" />
                  </label>
                </>
              )}
            </>
          )}
          <button className="primary" disabled={busy}>
            Save
          </button>
        </form>
      )}
      {(error || failure || submissions.error) && (
        <div role="alert">{error || failure || submissions.error}</div>
      )}
      {!data && !error && <p>Loading…</p>}
      {!adding && data?.length === 0 && (
        <div className="empty">
          <h2>Nothing here yet</h2>
          <p>
            {teacher
              ? "Add a record to get started."
              : "Records shared with you will appear here."}
          </p>
        </div>
      )}
      {term && data?.length > 0 && visible?.length === 0 && (
        <p>No matching records.</p>
      )}
      {visible?.map((r) => (
        <section className="panel stack" key={r.id}>
          <div className="row">
            <h2>{r.title || r.name}</h2>
            {teacher && (events || notes || page === "Notices") && (
              <button
                aria-label="Delete"
                onClick={async () => {
                  if (confirm("Delete this record?"))
                    try {
                      await api(path + "/" + r.id, {}, "DELETE");
                      reload();
                    } catch (e) {
                      fail(e.message);
                    }
                }}
              >
                <Trash2 />
              </button>
            )}
          </div>
          {r.description && <p>{r.description}</p>}
          {r.date && !roll && <small>{when(r.date)}</small>}
          {r.author && <small>{r.author}</small>}
          {roll && (
            <p>
              {r.email} · {r.date} · Period {r.period} · {r.status}
            </p>
          )}
          {classes && teacher && (
            <details>
              <summary>{r.students.length} students</summary>
              {r.students.map((s: any) => (
                <p key={s.email}>{s.email}</p>
              ))}
            </details>
          )}
          {r.filename && (
            <a href={"/api/" + path + "/" + r.id + "/download"} download>
              <Download />
              {r.filename}
            </a>
          )}
          {tasks && (
            <>
              <strong>Due {when(r.deadline)}</strong>
              <Work
                id={r.id}
                closed={Date.parse(r.deadline) <= Date.now()}
                teacher={teacher}
                subs={submissions.data}
                reload={submissions.reload}
                uploadLimit={uploadLimit}
              />
            </>
          )}
        </section>
      ))}
    </div>
  );
}
