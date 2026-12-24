import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, CalendarClock, Pencil, Plus, Trash2, Video } from "lucide-react";
import { api, ApiError, useData, when, because } from "./api";
import { Workbench } from "./Code";
import { localDate } from "./Composer";
import { Avatar } from "./photos";
import { languages } from "./run";
import type { Language } from "./run";
import { Aperture, Loading, Section, Switch, Tilt, until, useNow } from "./ui";

type Student = { email: string; name: string | null };
type State = "scheduled" | "live" | "ended";
type Entry = { id: string; title: string; role: string; startsAt: string; minutes: number; state: State; language: Language | null; shared: boolean; count: number; teacher: string; student: string; email: string };
const skills = { communication: "Communication", problemSolving: "Problem solving", technical: "Technical knowledge" };
type Scores = Record<keyof typeof skills, number>;
type Room = Entry & {
  startedAt: string | null; meetingUrl: string; code: string; revision: number; editor: "student" | "teacher"; current: number;
  otherHere: boolean; prompt: string | null; prompts?: string[]; notes?: string; scores?: Scores | null; feedback?: string;
};
const stateNames = { scheduled: "Scheduled", live: "Live now", ended: "Finished" };

export function LiveForm({ id, close }: { id?: string; close: () => void }) {
  const existing = useData<Room>(id ? "live/" + id : "");
  if (id && existing.error) return <div role="alert">{existing.error}</div>;
  if (id && !existing.data) return <Loading />;
  return <Planner room={existing.data} close={close} />;
}

function Planner({ room, close }: { room?: Room; close: () => void }) {
  const classes = useData<{ name: string; students: Student[] }[]>("classes");
  const [prompts, set] = useState(() => (room?.prompts ?? [""]).map((text, id) => ({ id, text })));
  const [next, setNext] = useState(prompts.length);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const members = new Map<string, Student>();
  for (const group of classes.data ?? []) for (const student of group.students) if (student.name) members.set(student.email, student);
  const students = [...members.values()].sort((a, b) => a.name!.localeCompare(b.name!));
  const move = (index: number, step: number) => { const items = [...prompts]; [items[index], items[index + step]] = [items[index + step], items[index]]; set(items); };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    wait(true); fail("");
    try {
      await api(room ? "live/" + room.id : "live", {
        title: f.get("title"), role: f.get("role"), candidate: f.get("candidate"), startsAt: new Date(String(f.get("startsAt"))).toISOString(),
        minutes: Number(f.get("minutes")), meetingUrl: String(f.get("meetingUrl")).trim(), language: f.get("language") || null, prompts: prompts.map((p) => p.text),
      }, room ? "PUT" : "POST");
      close();
    } catch (problem) { fail(because(problem)); wait(false); }
  }
  return (
    <form className="stack live-form" onSubmit={save}>
      <div className="row composer-head">
        <button type="button" onClick={() => { if (confirm("Discard unsaved changes?")) close(); }}><ArrowLeft aria-hidden="true" />Cancel</button>
        <h2>{room ? "Edit" : "New"} live interview</h2>
      </div>
      <Section title="Who and what" about="The student gets a notification with the time.">
        <label>Title<input name="title" required maxLength={200} defaultValue={room?.title} /></label>
        <div className="split">
          <label>Target role<input name="role" required maxLength={200} defaultValue={room?.role} /></label>
          <label>Student<select key={classes.data ? "loaded" : "pending"} name="candidate" required defaultValue={room?.email ?? ""}><option disabled value="">Select student</option>{students.map((s) => <option key={s.email} value={s.email}>{s.name} ({s.email})</option>)}</select>{classes.data && !students.length && <small>Add students to a class first. Only registered students can be chosen.</small>}</label>
        </div>
      </Section>
      <Section title="Time and call" about="Iris runs the shared room. The video call opens in its own tab.">
        <div className="split">
          <label>Starts at<input name="startsAt" type="datetime-local" required defaultValue={localDate(room?.startsAt)} /></label>
          <label>Length in minutes<input name="minutes" type="number" min="5" max="240" required defaultValue={room?.minutes ?? 30} /></label>
        </div>
        <label>Video call link (optional)<input name="meetingUrl" type="url" pattern="https://.*" maxLength={500} placeholder="https://meet.google.com/…" defaultValue={room?.meetingUrl} /><small>Create the meeting in Google Meet, Zoom or Teams and paste its link.</small></label>
      </Section>
      <Section title="Shared code editor" about="Both of you see the same code and can run it. You choose who is typing.">
        <label>Programming language<select name="language" defaultValue={room?.language ?? ""}><option value="">No code editor</option>{Object.entries(languages).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
      </Section>
      <Section title="Questions" about="The student sees each question only when you move to it.">
        {prompts.map((prompt, n) => (
          <div className="live-prompt" key={prompt.id}>
            <label>Question {n + 1}<textarea required maxLength={2000} rows={2} value={prompt.text} onChange={(e) => set(prompts.map((p) => (p.id === prompt.id ? { ...p, text: e.target.value } : p)))} /></label>
            <div className="editor-tools">
              <button type="button" className="icon-button" aria-label={"Move question " + (n + 1) + " up"} disabled={!n} onClick={() => move(n, -1)}><ArrowUp aria-hidden="true" /></button>
              <button type="button" className="icon-button" aria-label={"Move question " + (n + 1) + " down"} disabled={n === prompts.length - 1} onClick={() => move(n, 1)}><ArrowDown aria-hidden="true" /></button>
              <button type="button" className="icon-button" aria-label={"Remove question " + (n + 1)} disabled={prompts.length === 1} onClick={() => set(prompts.filter((p) => p.id !== prompt.id))}><Trash2 aria-hidden="true" /></button>
            </div>
          </div>
        ))}
        <div><button type="button" disabled={prompts.length >= 20} onClick={() => { set([...prompts, { id: next, text: "" }]); setNext(next + 1); }}><Plus aria-hidden="true" />Add question</button></div>
      </Section>
      {error && <div role="alert">{error}</div>}
      <div className="row composer-footer"><small>{prompts.length} {prompts.length === 1 ? "question" : "questions"}</small><button className="primary" disabled={busy}>{room ? "Save changes" : "Schedule interview"}</button></div>
    </form>
  );
}

export function LiveList({ list, teacher, open, edit, changed }: { list: Entry[]; teacher: boolean; open: (id: string) => void; edit: (id: string) => void; changed: () => void }) {
  const now = useNow();
  const [error, fail] = useState("");
  const order = { live: 0, scheduled: 1, ended: 2 };
  const sorted = [...list].sort((a, b) => order[a.state] - order[b.state] || (a.state === "ended" ? -1 : 1) * (Date.parse(a.startsAt) - Date.parse(b.startsAt)));
  return (
    <section className="shelf">
      <h2>Live interviews</h2>
      {error && <div role="alert">{error}</div>}
      <div className="cards">
        {sorted.map((entry) => {
          const start = Date.parse(entry.startsAt);
          return (
            <Tilt key={entry.id} className={"live-card" + (entry.state === "live" ? " state-in-progress" : "")}>
              <div className="row"><span className="subject">{entry.role}</span><span className={"pill" + (entry.state === "live" ? " good" : "")}>{stateNames[entry.state]}</span></div>
              <h2>{entry.title}</h2>
              <div className="person"><Avatar email={teacher ? entry.email : null} name={teacher ? entry.student : entry.teacher} /><span>{teacher ? entry.student : "With " + entry.teacher}</span></div>
              <small className="timing"><CalendarClock aria-hidden="true" />{when(entry.startsAt)}, {entry.minutes} min{entry.state === "scheduled" && start > now ? ", in " + until(start, now) : ""}</small>
              <small>{entry.count} {entry.count === 1 ? "question" : "questions"}{entry.language ? ", " + languages[entry.language] + " editor" : ""}</small>
              <div className="row">
                <button className={entry.state === "live" ? "primary" : ""} onClick={() => open(entry.id)}>{entry.state === "ended" ? (teacher || entry.shared ? "View feedback" : "View") : entry.state === "live" ? "Join now" : "Open room"}</button>
                {teacher && entry.state === "scheduled" && <span className="editor-tools">
                  <button className="icon-button" aria-label={"Edit " + entry.title} onClick={() => edit(entry.id)}><Pencil aria-hidden="true" /></button>
                  <button className="icon-button" aria-label={"Cancel " + entry.title} onClick={async () => {
                    if (!confirm("Cancel this interview and tell the student?")) return;
                    try { fail(""); await api("live/" + entry.id, {}, "DELETE"); changed(); } catch (problem) { fail(because(problem)); }
                  }}><Trash2 aria-hidden="true" /></button>
                </span>}
              </div>
            </Tilt>
          );
        })}
      </div>
    </section>
  );
}

function Finish({ room, done }: { room: Room; done: () => void }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <form className="panel stack" onSubmit={async (event) => {
      event.preventDefault();
      const f = new FormData(event.currentTarget);
      wait(true); fail("");
      try {
        await api("live/" + room.id + "/finish", { ...Object.fromEntries(Object.keys(skills).map((skill) => [skill, Number(f.get(skill))])), feedback: f.get("feedback"), share: f.has("share") });
        done();
      } catch (problem) { fail(because(problem)); } finally { wait(false); }
    }}>
      <h2>{room.state === "ended" ? "Outcome" : "Finish and give feedback"}</h2>
      {Object.entries(skills).map(([skill, name]) => (
        <fieldset className="segmented" key={skill}>
          <legend>{name}</legend>
          {[1, 2, 3, 4, 5].map((mark) => <label key={mark}><input type="radio" name={skill} value={mark} required defaultChecked={room.scores?.[skill as keyof Scores] === mark} />{mark}</label>)}
        </fieldset>
      ))}
      <small>1 needs a lot of work, 5 is excellent.</small>
      <label>Feedback for the student<textarea name="feedback" required maxLength={5000} rows={4} defaultValue={room.feedback} /></label>
      <Switch name="share" title="Share with the student now" defaultChecked={room.state !== "ended" || room.shared}>Your private notes are never shared.</Switch>
      {error && <div role="alert">{error}</div>}
      <button className="primary" disabled={busy}>{room.state === "ended" ? "Save outcome" : "End interview"}</button>
    </form>
  );
}

/** Reads the room every two seconds. Only the person holding the editor sends code. */
export function LiveRoom({ id, teacher, back }: { id: string; teacher: boolean; back: () => void }) {
  const [room, setRoom] = useState<Room>();
  const [code, setCode] = useState("");
  const [notes, setNotes] = useState<string>();
  const [error, fail] = useState("");
  const [saved, setSaved] = useState(true);
  const now = useNow(1000);
  const side = teacher ? "teacher" : "student";
  const unsent = useRef<{ code?: string; notes?: string }>({});
  const revision = useRef(0);
  const queue = useRef(Promise.resolve());
  const active = useRef(true);
  async function send(field: "code" | "notes") {
    const value = unsent.current[field];
    if (value === undefined) return;
    try {
      const reply = await api<{ revision: number }>("live/" + id + "/change", { [field]: value });
      revision.current = reply.revision;
      if (unsent.current[field] === value) delete unsent.current[field];
    } catch (problem) {
      // Refused, for example because the other person has the editor. Anything else is tried again.
      if (problem instanceof ApiError && [400, 403, 404, 409].includes(problem.status)) delete unsent.current[field];
      fail(because(problem));
    }
    setSaved(unsent.current.code === undefined);
  }
  /** One at a time, so an older edit can't arrive after a newer one. */
  const flush = () => { queue.current = queue.current.then(() => send("code")).then(() => send("notes")); };
  async function refresh() {
    try {
      const next = await api<Room>("live/" + id);
      // An answer from before the last edit was saved would undo that edit.
      if (!active.current || next.revision < revision.current) return;
      setRoom(next);
      setNotes((current) => current ?? next.notes);
      // Never replace what this person is still typing.
      if (unsent.current.code === undefined || next.editor !== side || next.state !== "live") { delete unsent.current.code; setCode(next.code); }
      fail("");
    } catch (problem) { if (active.current) fail(because(problem)); }
  }
  const waiting = room?.state !== "live";
  useEffect(() => {
    active.current = true;
    void refresh();
    const timer = setInterval(() => { flush(); if (!document.hidden) void refresh(); }, waiting ? 5000 : 2000);
    return () => { active.current = false; clearInterval(timer); flush(); };
  }, [id, waiting]);
  async function change(body: object) {
    try { fail(""); await api("live/" + id + "/change", body); await refresh(); } catch (problem) { fail(because(problem)); }
  }
  function type(value: string) {
    unsent.current.code = value;
    setCode(value); setSaved(false);
  }
  useEffect(() => {
    const timer = setTimeout(flush, 600);
    return () => clearTimeout(timer);
  }, [code, notes]);
  if (!room) return error ? <div className="stack"><div role="alert">{error}</div><div><button onClick={back}><ArrowLeft aria-hidden="true" />Interviews</button></div></div> : <Loading />;
  const passed = room.startedAt ? Math.max(0, Math.floor((now - Date.parse(room.startedAt)) / 1000)) : 0;
  const left = room.minutes * 60 - passed;
  const mine = room.editor === side;
  const start = Date.parse(room.startsAt);
  const clock = (seconds: number) => `${Math.floor(Math.abs(seconds) / 60)}:${String(Math.abs(seconds) % 60).padStart(2, "0")}`;
  return (
    <div className="stack session live-room">
      <div className="session-bar">
        <div className="row">
          <button onClick={back}><ArrowLeft aria-hidden="true" />Interviews</button>
          <div><h2>{room.title}</h2><small>{room.role}</small></div>
        </div>
        {room.state === "live" && <div className={"timer" + (left < 60 ? " last-minute" : "")} role="timer" aria-label={left >= 0 ? `${Math.ceil(left / 60)} minutes left` : "Over time"}>
          <Aperture size={52} blades={9} open={0.08 + 0.88 * Math.max(0, left / (room.minutes * 60))} />
          <strong aria-hidden="true">{left < 0 && "+"}{clock(left)}</strong>
        </div>}
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="exam">
        <div className="stack">
          {room.state === "scheduled" && (
            <section className="panel stack">
              <h2>{start > now ? `Starts in ${until(start, now)}` : "Ready to start"}</h2>
              <p>{teacher ? "Join the video call, check the student is here, then start. They see the first question straight away." : "Join the video call. The first question appears here when your teacher starts."}</p>
              {teacher && <div><button className="primary" onClick={async () => { try { fail(""); await api("live/" + id + "/start", {}); await refresh(); } catch (problem) { fail(because(problem)); } }}>Start interview</button></div>}
            </section>
          )}
          {room.state === "ended" && !teacher && (room.feedback !== undefined && room.scores ? (
            <section className="panel stack">
              <h2>Your feedback</h2>
              <dl className="facts">{Object.entries(skills).map(([skill, name]) => <div key={skill}><dt>{name}</dt><dd>{room.scores![skill as keyof Scores]} out of 5</dd></div>)}</dl>
              <p>{room.feedback}</p>
            </section>
          ) : <section className="panel stack"><h2>This interview has finished</h2><p>Your teacher hasn’t shared feedback yet. You’ll get a notification when they do.</p></section>)}
          {room.prompt && room.state === "live" && <section className="panel stack"><small>Question {room.current + 1} of {room.count}</small><h2 className="live-question" aria-live="polite">{room.prompt}</h2></section>}
          {room.language && room.state !== "scheduled" && (
            <section className="panel stack">
              <div className="row">
                <h2>Shared code</h2>
                {room.state === "live" && <small aria-live="polite">{mine ? (saved ? "You’re typing. Shared." : "Sharing…") : `${teacher ? room.student : room.teacher} is typing. You can read and run it.`}</small>}
                {teacher && room.state === "live" && <button onClick={() => void change({ editor: mine ? "student" : "teacher" })}>{mine ? "Hand back to student" : "Take the editor"}</button>}
              </div>
              <Workbench language={room.language} code={code} change={type} label="Shared code" readOnly={!mine || room.state !== "live"} />
            </section>
          )}
          {teacher && room.state !== "scheduled" && <Finish key={room.state} room={room} done={() => void refresh()} />}
        </div>
        <div className="stack live-side">
          <section className="panel stack">
            <div className="person"><Avatar email={teacher ? room.email : null} name={teacher ? room.student : room.teacher} size={44} /><span><strong>{teacher ? room.student : room.teacher}</strong><small>{room.state === "ended" ? "Finished" : room.otherHere ? "Here now" : "Not here yet"}</small></span></div>
            {room.meetingUrl && room.state !== "ended" && <a className="button" href={room.meetingUrl} target="_blank" rel="noopener noreferrer"><Video aria-hidden="true" />Join video call</a>}
            <small>{when(room.startsAt)}, {room.minutes} minutes</small>
          </section>
          {teacher && room.prompts && (
            <section className="panel stack">
              <h2>Questions</h2>
              <ol className="live-prompts">{room.prompts.map((prompt, n) => <li key={n}><button aria-current={room.state === "live" && n === room.current ? "step" : undefined} disabled={room.state !== "live"} onClick={() => void change({ current: n })}>{n + 1}. {prompt}</button></li>)}</ol>
              {room.state === "live" && <button disabled={room.current >= room.count - 1} onClick={() => void change({ current: room.current + 1 })}>Next question</button>}
            </section>
          )}
          {teacher && <section className="panel stack"><label>Private notes<textarea rows={7} maxLength={20000} value={notes ?? ""} onChange={(e) => { unsent.current.notes = e.target.value; setNotes(e.target.value); }} /><small>Only you can see these. Saved as you type.</small></label></section>}
        </div>
      </div>
    </div>
  );
}
