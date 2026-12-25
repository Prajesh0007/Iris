import { lazy, Suspense, useState } from "react";
import { Camera, ClipboardList, Download, MessageSquareText, Pencil, Trash2, Users } from "lucide-react";
import { api, useData, when, because } from "./api";
import { Audience, localDate } from "./Composer";
import { Discussion } from "./Discussion";
import { useFeatures } from "./features";
import { fileOrPhoto } from "./Library";
import { Avatar } from "./photos";
import { canAnnotate } from "./files";
import { GroupEditor, MyGroup } from "./Activities";
import { audience, isPicture, Records, sharedWith, useLimit } from "./records";
import type { Row } from "./records";
import { Chips, Hold, Loading, Section, Stat, Switch, until, useNow } from "./ui";
const Annotate = lazy(() => import("./Annotate"));

const kinds: Record<string, string> = { homework: "Homework", project: "Project", lab: "Lab work", reading: "Reading" };

function TaskForm({ row, limit }: { row?: Row; limit: number }) {
  const upgraded = useFeatures();
  return (
    <>
      <Section title="The work" about="What students do and what they need to do it.">
        <label>Title<input name="title" required maxLength={200} defaultValue={row?.title} /></label>
        {upgraded && <label>Kind of work<select name="kind" defaultValue={row?.kind ?? "homework"}>{Object.entries(kinds).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>}
        <label>Instructions<textarea name="description" required maxLength={8000} rows={6} defaultValue={row?.description} /></label>
        <label>File or picture (optional), up to {limit / 1_000_000} MB<input type="file" name="file" /><small>{row?.filename ? `Leave empty to keep ${row.filename}.` : "A worksheet, or a photo of the board."}</small></label>
      </Section>
      <Section title="Who and when" about="Students are told straight away, and again if you change the deadline.">
        <div className="split">
          <Audience value={row ? (row.classIds?.[0] ?? "all") : ""} />
          <label>Deadline<input type="datetime-local" name="deadline" required defaultValue={localDate(row?.deadline)} /></label>
        </div>
        {upgraded && <Switch name="allowLate" title="Accept late work" defaultChecked={row?.allowLate}>Students can still hand in after the deadline, and it’s marked as late.</Switch>}
      </Section>
      {upgraded && (
        <Section title="Marks" about="Used as the starting maximum when you grade.">
          <label>Marks out of<input type="number" name="maximum" min="1" max="1000" required defaultValue={row?.maximum ?? 10} /></label>
        </Section>
      )}
    </>
  );
}

function Grade({ work, maximum, saved }: { work: Row; maximum: number; saved: () => void }) {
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
      } catch (problem) { fail(because(problem)); } finally { wait(false); }
    }}>
      <label>Score<input name="score" type="number" min="0" max="1000" required defaultValue={work.score ?? ""} /></label>
      <label>Out of<input name="maximum" type="number" min="1" max="1000" required defaultValue={work.maximum ?? maximum} /></label>
      <label className="grow">Feedback (optional)<input name="feedback" maxLength={8000} defaultValue={work.feedback ?? ""} /></label>
      <button disabled={busy}>{work.score == null ? "Save grade" : "Update grade"}</button>
      {error && <div role="alert">{error}</div>}
    </form>
  );
}

function HandIn({ task, limit, saved, again }: { task: Row; limit: number; saved: () => void; again: boolean }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [preview, show] = useState("");
  return (
    <form className="hand-in" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      wait(true); fail("");
      try {
        await api("task-submissions", { taskId: task.id, file: await fileOrPhoto(new FormData(form), limit) });
        form.reset(); show(""); saved();
      } catch (problem) { fail(because(problem)); } finally { wait(false); }
    }}>
      <label className="grow">{again ? "Hand in another file" : "Your work"}, up to {limit / 1_000_000} MB<input type="file" name="file" required onChange={(event) => show(event.target.files?.[0]?.type.startsWith("image/") ? event.target.files[0].name : "")} /><small className="timing"><Camera aria-hidden="true" />{preview ? "Your photo will be made smaller before it’s sent." : "On a phone, you can take a photo of handwritten work."}</small></label>
      <button className={again ? "" : "primary"} disabled={busy}>{busy ? "Sending…" : "Submit work"}</button>
      {error && <div role="alert">{error}</div>}
    </form>
  );
}

const picture = (section: string, row: Row) => isPicture(row.filename) && (
  <a href={`/api/${section}/${row.id}/picture`} target="_blank" rel="noreferrer"><img className="attached" src={`/api/${section}/${row.id}/picture`} alt={row.filename} loading="lazy" /></a>
);

export default function Assignments({ teacher }: { teacher: boolean }) {
  const limit = useLimit();
  const now = useNow();
  const upgraded = useFeatures();
  const submissions = useData<Row[]>("task-submissions");
  const classes = useData<Row[]>(teacher ? "classes" : "");
  const [filter, choose] = useState("all");
  const [reading, read] = useState<Row>();
  const [grouping, group] = useState<Row>();
  // Graded work from long ago is fetched for one assignment at a time.
  const [earlier, keep] = useState<Record<string, Row[]>>({});
  const showAll = async (task: Row) => { const rows = await api<Row[]>("task-submissions?taskId=" + task.id).catch(() => null); if (rows) keep((current) => ({ ...current, [task.id]: rows })); };
  const worksFor = (task: Row) => earlier[task.id] ?? submissions.data?.filter((s) => s.taskId === task.id) ?? [];
  const late = (task: Row, work: Row) => Date.parse(work.submitted) > Date.parse(task.deadline);
  function state(task: Row) {
    const work = worksFor(task), closed = Date.parse(task.deadline) <= now;
    if (teacher) return !task.locked && work.some((s) => s.score == null) ? "To grade" : closed ? "Closed" : "Open";
    if (work.length) return work[0].score == null ? "Handed in" : "Graded";
    return closed && !task.allowLate ? "Missed" : "To do";
  }
  const states = teacher ? ["Open", "To grade", "Closed"] : ["To do", "Handed in", "Graded", "Missed"];
  /** Everyone expected to hand in, known only for work set to particular classes. */
  const expected = (task: Row) => (task.classIds?.length ? (classes.data ?? []).filter((c) => task.classIds.includes(c.id)).flatMap((c) => c.students as Row[]) : []);
  return (<>
    {reading && <Suspense fallback={<Loading />}><Annotate work={reading} teacher={teacher && !reading.locked} back={() => { read(undefined); submissions.reload(); }} /></Suspense>}
    {grouping && <GroupEditor task={grouping} students={expected(grouping)} close={() => { group(undefined); submissions.reload(); }} />}
    <div hidden={Boolean(reading)}><Records
      paged path="tasks" noun="assignment" Icon={ClipboardList} teacher={teacher} refresh={submissions.reload}
      empty={teacher ? "Set an assignment to collect work from a class." : "Coursework from your teachers will appear here."}
      text={(row) => [row.title, row.description, row.filename, row.author, kinds[row.kind]].join(" ")}
      form={(row) => <TaskForm row={row} limit={limit} />}
      body={async (f) => ({
        title: f.get("title"), description: f.get("description"), deadline: new Date(String(f.get("deadline"))).toISOString(), classId: audience(f), file: await fileOrPhoto(f, limit),
        ...(f.has("maximum") ? { kind: f.get("kind"), maximum: Number(f.get("maximum")), allowLate: f.has("allowLate") } : {}),
      })}
      keep={(row) => filter === "all" || state(row) === filter}
      filters={(rows) => {
        const others = new Set(rows.filter((row) => row.locked).map((row) => row.id));
        const graded = (submissions.data ?? []).filter((s) => s.score != null && s.maximum);
        const average = graded.length ? Math.round((graded.reduce((sum, s) => sum + s.score / s.maximum, 0) * 100) / graded.length) : null;
        return <>
          <div className="stats">
            {teacher ? <Stat label="Work to grade" value={(submissions.data ?? []).filter((s) => s.score == null && !others.has(s.taskId)).length} /> : <Stat label="Still to do" value={rows.filter((row) => state(row) === "To do").length} />}
            <Stat label={teacher ? "Pieces handed in" : "Handed in"} value={submissions.data?.length} />
            <Stat label="Average grade" value={average} suffix="%" />
          </div>
          <Chips label="Filter assignments" value={filter} choose={choose} options={[{ value: "all", name: "All", count: rows.length }, ...states.map((name) => ({ value: name, name, count: rows.filter((row) => state(row) === name).length }))]} />
        </>;
      }}
    >
      {(rows, { remove, edit }) => <>
        {submissions.error && <div role="alert">{submissions.error}</div>}
        {rows.map((task) => {
          const due = Date.parse(task.deadline), closed = due <= now;
          const work = worksFor(task), current = state(task), members = expected(task);
          const done = new Set(work.flatMap((s) => [s.email, ...(s.members ?? [])]).map((email: string) => email.toLowerCase()));
          const waiting = members.filter((m) => !done.has(m.email.toLowerCase()));
          return (
            <article className="panel stack" key={task.id}>
              <div className="row">
                <div><span className="subject">{kinds[task.kind]}, {task.maximum} {task.maximum === 1 ? "mark" : "marks"}</span><h2>{task.title}</h2></div>
                <span className={"pill" + (current === "Missed" ? " danger" : current === "Graded" ? " good" : "")}>{current}</span>
                {teacher && !task.locked && <span className="editor-tools">
                  {upgraded && members.length > 1 && <button className="icon-button" title="Project groups" aria-label={"Project groups for " + task.title} onClick={() => group(task)}><Users aria-hidden="true" /></button>}
                  {upgraded && <button className="icon-button" aria-label={"Edit " + task.title} onClick={() => edit(task)}><Pencil aria-hidden="true" /></button>}
                  {!work.length && <Hold className="icon-button" aria-label={"Delete " + task.title} ask="Delete this assignment for everyone?" act={() => remove(task)}><Trash2 aria-hidden="true" /></Hold>}
                </span>}
              </div>
              <p>{task.description}</p>
              <small>{closed ? "Deadline passed " + when(task.deadline) : `Due ${when(task.deadline)}, in ${until(due, now)}`}{task.allowLate ? ". Late work accepted" : ""}. {teacher ? sharedWith(task) + "." : task.author ? "Set by " + task.author + "." : ""}</small>
              {picture("tasks", task)}
              {task.filename && <a className="button" href={"/api/tasks/" + task.id + "/download"} download><Download aria-hidden="true" />{task.filename}</a>}
              {teacher && members.length > 0 && <>
                <progress aria-label="Students who have handed in" max={members.length} value={members.length - waiting.length} />
                {waiting.length ? <details><summary>{members.length - waiting.length} of {members.length} handed in, waiting for {waiting.length}</summary><ul className="people">{waiting.map((m) => <li className="person" key={m.email}><Avatar email={m.email} name={m.name} size={28} /><span>{m.name ?? m.email}</span></li>)}</ul></details> : <small>Everyone has handed in.</small>}
              </>}
              {!teacher && upgraded && task.kind === "project" && <MyGroup task={task} />}
              {teacher && !earlier[task.id] && now - due > 100 * 864e5 && <div><button onClick={() => void showAll(task)}>Show all hand-ins</button></div>}
              {work.map((s) => (
                <div className="submission" key={s.id}>
                  <div className="row">
                    <span className="person">{teacher && <Avatar email={s.email} name={s.name} />}<span>{(teacher || s.team) && <strong>{s.name || s.email}{s.team && ", " + s.team}</strong>}<a href={"/api/task-submissions/" + s.id + "/download"} download><Download aria-hidden="true" />{s.filename}</a></span></span>
                    <small>{when(s.submitted)}</small>
                    {late(task, s) && <span className="pill warning">Late</span>}
                    {s.score != null && <strong className="pill good">{s.score} / {s.maximum}</strong>}
                  </div>
                  {picture("task-submissions", s)}
                  {upgraded && canAnnotate(s.filename) && (teacher ? true : s.comments > 0) && <div><button onClick={() => { read({ ...s, locked: task.locked }); window.scrollTo({ top: 0 }); }}><MessageSquareText aria-hidden="true" />{teacher && !task.locked ? "Open and comment" : "See comments"}{s.comments > 0 && ` (${s.comments})`}</button></div>}
                  {!teacher && s.feedback && <p>{s.feedback}</p>}
                  {teacher && upgraded && !task.locked && <Grade key={String(s.score) + s.feedback} work={s} maximum={task.maximum} saved={() => { submissions.reload(); if (earlier[task.id]) void showAll(task); }} />}
                </div>
              ))}
              {!teacher && (!closed || task.allowLate) && <HandIn task={task} limit={limit} again={work.length > 0} saved={submissions.reload} />}
              <Discussion topic="task" id={task.id} count={task.messages} />
            </article>
          );
        })}
      </>}
    </Records></div>
  </>);
}
