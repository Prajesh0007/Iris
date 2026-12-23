import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { BookOpen, ClipboardList, Download, PanelTop, Pencil, Plus, RefreshCw, Search, Trash2, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, useData, when } from "./api";
import Attendance from "./Attendance";
import Calendar from "./Calendar";
import { Audience } from "./Composer";
import { useFeatures } from "./features";
import { Empty, Loading, Tilt, until, useNow } from "./ui";

type Section = "Classes" | "Attendance" | "Calendar" | "Notices" | "Library" | "Assignments";
type Row = Record<string, any>;

async function attachment(f: FormData, limit: number) {
  const file = f.get("file") as File;
  if (!file?.name) return null;
  if (!file.size || file.size > limit) throw Error(`Choose a file that isn’t empty, up to ${limit / 1_000_000} MB.`);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("Iris couldn’t read that file. Choose it again."));
    reader.readAsDataURL(file);
  });
  return { filename: file.name, data };
}
const audience = (f: FormData) => (f.get("classId") === "all" ? null : f.get("classId"));
const size = (bytes?: number) => (!bytes ? "" : bytes < 1_000_000 ? Math.max(1, Math.round(bytes / 1000)) + " KB" : (bytes / 1_000_000).toFixed(1) + " MB");
const useLimit = () => useData<{ maxUploadBytes: number }>("config").data?.maxUploadBytes ?? 3_000_000;
const sharedWith = (row: Row) => (row.audience?.length ? "For " + row.audience.join(", ") : "For everyone");

/** Search, refresh, an optional add form and the records, shared by every list page. */
function Records({ path, noun, Icon, teacher, form, body, text, children, extra, refresh, empty }: {
  path: string;
  noun: string;
  Icon: LucideIcon;
  teacher: boolean;
  form: (row?: Row) => ReactNode;
  body: (f: FormData) => unknown | Promise<unknown>;
  text: (row: Row) => string;
  children: (rows: Row[], tools: { remove: (row: Row, question: string) => void; edit: (row: Row) => void }) => ReactNode;
  extra?: ReactNode;
  refresh?: () => void;
  empty: string;
}) {
  const { data, error, reload } = useData<Row[]>(path);
  const [query, search] = useState("");
  const [open, show] = useState<Row | "new">();
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  const editing = open && open !== "new" ? open : undefined;
  const plural = noun === "class" ? "classes" : noun + "s";
  const term = query.trim().toLowerCase();
  const rows = data?.filter((row) => text(row).toLowerCase().includes(term));
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    wait(true); fail("");
    try {
      await api(editing ? path + "/" + editing.id : path, await body(values), editing ? "PUT" : "POST");
      show(undefined); reload();
    } catch (problem) { fail(problem.message); } finally { wait(false); }
  }
  async function remove(row: Row, question: string) {
    if (!confirm(question)) return;
    try { fail(""); await api(path + "/" + row.id, {}, "DELETE"); reload(); } catch (problem) { fail(problem.message); }
  }
  return (
    <div className="stack">
      <div className="tools">
        <label className="search"><Search aria-hidden="true" /><input type="search" aria-label={"Search " + plural} placeholder={"Search " + plural} value={query} onChange={(e) => search(e.target.value)} /></label>
        {extra}
        <button className="icon-button" title="Refresh" aria-label="Refresh" onClick={() => { reload(); refresh?.(); }}><RefreshCw aria-hidden="true" /></button>
        {teacher && <button className={open ? "" : "primary"} onClick={() => { show(open ? undefined : "new"); fail(""); }}>{open ? "Cancel" : <><Plus />Add {noun}</>}</button>}
      </div>
      {open && (
        <form key={editing?.id ?? "new"} className="panel stack" onSubmit={save}>
          <h2>{editing ? "Edit " : "New "}{noun}</h2>
          {form(editing)}
          <div><button className="primary" disabled={busy}>Save</button></div>
        </form>
      )}
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {!rows && !error && <Loading />}
      {data?.length === 0 && !open && <Empty Icon={Icon} title={"No " + plural + " yet"}>{empty}</Empty>}
      {term && data && data.length > 0 && rows?.length === 0 && <p>No {plural} match “{query}”.</p>}
      {rows && rows.length > 0 && children(rows, { remove, edit: (row) => { show(row); fail(""); window.scrollTo({ top: 0 }); } })}
    </div>
  );
}

function Classes({ teacher }: { teacher: boolean }) {
  return (
    <Records
      path="classes" noun="class" Icon={Users} teacher={teacher}
      empty={teacher ? "Add a class to share work with it and take attendance." : "You’ll see your classes here once a teacher adds you."}
      text={(row) => [row.name, ...(row.students ?? []).flatMap((s: Row) => [s.email, s.name])].join(" ")}
      form={(row) => <>
        <label>Class name<input name="name" required maxLength={200} defaultValue={row?.name} /></label>
        <label>Student emails, separated by commas or new lines<textarea name="students" required rows={6} spellCheck={false} defaultValue={row?.students.map((s: Row) => s.email).join("\n")} /><small>Students can be added before they register.</small></label>
      </>}
      body={(f) => ({ name: f.get("name"), students: String(f.get("students")).split(/[,;\s]+/).filter(Boolean) })}
    >
      {(rows, { edit }) => (
        <div className="cards">
          {rows.map((row) => (
            <Tilt key={row.id} className="class-card">
              <h2>{row.name}</h2>
              {teacher && <>
                <details>
                  <summary>{row.students.length} {row.students.length === 1 ? "student" : "students"}</summary>
                  <ul>{row.students.map((s: Row) => <li key={s.email}>{s.name ? <>{s.name}<small>{s.email}</small></> : <>{s.email}<small>Hasn’t registered yet</small></>}</li>)}</ul>
                </details>
                <button aria-label={"Edit " + row.name} onClick={() => edit(row)}><Pencil aria-hidden="true" />Edit class</button>
              </>}
            </Tilt>
          ))}
        </div>
      )}
    </Records>
  );
}

function Notices({ teacher }: { teacher: boolean }) {
  return (
    <Records
      path="notices" noun="notice" Icon={PanelTop} teacher={teacher}
      empty={teacher ? "Post a notice to everyone or to one class." : "Announcements from your school will appear here."}
      text={(row) => [row.title, row.description, row.author, row.priority].join(" ")}
      form={() => <>
        <label>Title<input name="title" required maxLength={200} /></label>
        <label>Message<textarea name="description" required maxLength={8000} rows={5} /></label>
        <div className="split">
          <Audience />
          <label>Importance<select name="priority" defaultValue="normal"><option value="normal">Normal</option><option value="important">Important</option><option value="urgent">Urgent</option></select></label>
        </div>
      </>}
      body={(f) => ({ title: f.get("title"), description: f.get("description"), classId: audience(f), priority: f.get("priority") })}
    >
      {(rows, { remove }) => rows.map((row) => (
        <article className={"panel stack notice priority-" + row.priority} key={row.id}>
          <div className="row">
            <h2>{row.title}</h2>
            {row.priority !== "normal" && <span className={"pill " + (row.priority === "urgent" ? "danger" : "warning")}>{row.priority === "urgent" ? "Urgent" : "Important"}</span>}
            {teacher && <button className="icon-button" aria-label={"Delete " + row.title} onClick={() => remove(row, "Delete this notice for everyone?")}><Trash2 aria-hidden="true" /></button>}
          </div>
          <p>{row.description}</p>
          <small>{[row.author, row.date && when(row.date), teacher && sharedWith(row)].filter(Boolean).join(", ")}</small>
        </article>
      ))}
    </Records>
  );
}

function Library({ teacher }: { teacher: boolean }) {
  const limit = useLimit();
  const topics = useData<Row[]>("notes");
  const known = [...new Set((topics.data ?? []).map((row) => row.topic).filter(Boolean))] as string[];
  return (
    <Records
      path="notes" noun="resource" Icon={BookOpen} teacher={teacher} refresh={topics.reload}
      empty={teacher ? "Upload a file to share it with a class." : "Materials your teachers share will appear here."}
      text={(row) => [row.title, row.description, row.filename, row.topic, row.author].join(" ")}
      form={() => <>
        <div className="split">
          <label>Title<input name="title" required maxLength={200} /></label>
          <label>Topic (optional)<input name="topic" maxLength={80} list="known-topics" placeholder="Unit 3" /><datalist id="known-topics">{known.map((topic) => <option key={topic} value={topic} />)}</datalist></label>
        </div>
        <label>Description (optional)<textarea name="description" maxLength={8000} rows={3} /></label>
        <div className="split"><Audience /><label>File, up to {limit / 1_000_000} MB<input type="file" required name="file" /></label></div>
      </>}
      body={async (f) => ({ title: f.get("title"), description: f.get("description"), topic: f.get("topic"), classId: audience(f), file: await attachment(f, limit) })}
    >
      {(rows, { remove }) => {
        const groups = [...new Set(rows.map((row) => row.topic || ""))].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b, undefined, { numeric: true }));
        return groups.map((topic) => (
          <section key={topic} className="shelf">
            <h2>{topic || (groups.length > 1 ? "Other materials" : "Materials")}</h2>
            <div className="cards">
              {rows.filter((row) => (row.topic || "") === topic).map((row) => (
                <Tilt key={row.id} className="resource">
                  <h3>{row.title}</h3>
                  {row.description && <p className="clamp">{row.description}</p>}
                  <small>{[row.author, size(row.size), teacher && sharedWith(row)].filter(Boolean).join(", ")}</small>
                  <div className="row">
                    <a className="button" href={"/api/notes/" + row.id + "/download"} download><Download aria-hidden="true" />{row.filename}</a>
                    {teacher && <button className="icon-button" aria-label={"Delete " + row.title} onClick={() => remove(row, "Delete this resource for everyone?")}><Trash2 aria-hidden="true" /></button>}
                  </div>
                </Tilt>
              ))}
            </div>
          </section>
        ));
      }}
    </Records>
  );
}

function Grade({ work, saved }: { work: Row; saved: () => void }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <form className="grade" onSubmit={async (event) => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      wait(true); fail("");
      try {
        await api("task-submissions/" + work.id + "/review", { score: Number(f.get("score")), maximum: Number(f.get("maximum")), feedback: f.get("feedback") });
        saved();
      } catch (problem) { fail(problem.message); } finally { wait(false); }
    }}>
      <label>Score<input name="score" type="number" min="0" max="1000" required defaultValue={work.score ?? ""} /></label>
      <label>Out of<input name="maximum" type="number" min="1" max="1000" required defaultValue={work.maximum ?? 10} /></label>
      <label className="grow">Feedback (optional)<input name="feedback" maxLength={8000} defaultValue={work.feedback ?? ""} /></label>
      <button disabled={busy}>{work.score == null ? "Save grade" : "Update grade"}</button>
      {error && <div role="alert">{error}</div>}
    </form>
  );
}

function HandIn({ task, limit, saved, again }: { task: Row; limit: number; saved: () => void; again: boolean }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <form className="hand-in" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      wait(true); fail("");
      try {
        await api("task-submissions", { taskId: task.id, file: await attachment(new FormData(form), limit) });
        form.reset(); saved();
      } catch (problem) { fail(problem.message); } finally { wait(false); }
    }}>
      <label className="grow">{again ? "Hand in another file" : "Your work"}, up to {limit / 1_000_000} MB<input type="file" name="file" required /></label>
      <button className={again ? "" : "primary"} disabled={busy}>Submit work</button>
      {error && <div role="alert">{error}</div>}
    </form>
  );
}

function Assignments({ teacher }: { teacher: boolean }) {
  const limit = useLimit();
  const now = useNow();
  const upgraded = useFeatures();
  const submissions = useData<Row[]>("task-submissions");
  return (
    <Records
      path="tasks" noun="assignment" Icon={ClipboardList} teacher={teacher} refresh={submissions.reload}
      empty={teacher ? "Set an assignment to collect work from a class." : "Coursework from your teachers will appear here."}
      text={(row) => [row.title, row.description, row.filename, row.author].join(" ")}
      form={() => <>
        <div className="split"><label>Title<input name="title" required maxLength={200} /></label><label>Deadline<input type="datetime-local" name="deadline" required /></label></div>
        <label>Instructions<textarea name="description" required maxLength={8000} rows={5} /></label>
        <div className="split"><Audience /><label>File (optional), up to {limit / 1_000_000} MB<input type="file" name="file" /></label></div>
      </>}
      body={async (f) => ({ title: f.get("title"), description: f.get("description"), deadline: new Date(String(f.get("deadline"))).toISOString(), classId: audience(f), file: await attachment(f, limit) })}
    >
      {(rows, { remove }) => <>
        {submissions.error && <div role="alert">{submissions.error}</div>}
        {rows.map((task) => {
          const due = Date.parse(task.deadline), closed = due <= now;
          const work = submissions.data?.filter((s) => s.taskId === task.id) ?? [];
          const waiting = work.filter((s) => s.score == null).length;
          const state = teacher ? (work.length ? (waiting ? waiting + " to grade" : "All graded") : "No work yet") : work.length ? (work[0].score == null ? "Handed in" : "Graded") : closed ? "Missed" : "To do";
          return (
            <article className="panel stack" key={task.id}>
              <div className="row">
                <h2>{task.title}</h2>
                <span className={"pill" + (state === "Missed" ? " danger" : "")}>{state}</span>
                {teacher && !work.length && <button className="icon-button" aria-label={"Delete " + task.title} onClick={() => remove(task, "Delete this assignment for everyone?")}><Trash2 aria-hidden="true" /></button>}
              </div>
              <p>{task.description}</p>
              <small>{closed ? "Closed " + when(task.deadline) : `Due ${when(task.deadline)}, in ${until(due, now)}`}. {teacher ? sharedWith(task) + "." : task.author ? "Set by " + task.author + "." : ""}</small>
              {task.filename && <a className="button" href={"/api/tasks/" + task.id + "/download"} download><Download aria-hidden="true" />{task.filename}</a>}
              {work.map((s) => (
                <div className="submission" key={s.id}>
                  <div className="row">
                    <a href={"/api/task-submissions/" + s.id + "/download"} download><Download aria-hidden="true" />{s.filename}</a>
                    <small>{teacher ? (s.name || s.email) + ", " : ""}{when(s.submitted)}</small>
                    {s.score != null && <strong className="pill">{s.score} / {s.maximum}</strong>}
                  </div>
                  {!teacher && s.feedback && <p>{s.feedback}</p>}
                  {teacher && upgraded && <Grade key={String(s.score) + s.feedback} work={s} saved={submissions.reload} />}
                </div>
              ))}
              {!teacher && !closed && <HandIn task={task} limit={limit} again={work.length > 0} saved={submissions.reload} />}
            </article>
          );
        })}
      </>}
    </Records>
  );
}

export default function Campus({ page, teacher }: { page: Section; teacher: boolean }) {
  switch (page) {
    case "Classes": return <Classes teacher={teacher} />;
    case "Attendance": return <Attendance teacher={teacher} />;
    case "Calendar": return <Calendar teacher={teacher} />;
    case "Notices": return <Notices teacher={teacher} />;
    case "Library": return <Library teacher={teacher} />;
    case "Assignments": return <Assignments teacher={teacher} />;
  }
}
