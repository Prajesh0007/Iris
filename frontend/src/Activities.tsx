import { useEffect, useState } from "react";
import { BarChart3, Check, Plus, QrCode, Trash2, Users } from "lucide-react";
import { api, because, useData, when } from "./api";
import { Avatar } from "./photos";
import { Qr } from "./Qr";
import type { Row } from "./records";
import { Loading, Modal } from "./ui";

/** Shows a code that changes every few seconds, for students to scan with their phone camera. */
export function CheckInScreen({ classId, name, date, period, close }: { classId: string; name: string; date: string; period: number; close: (emails: string[]) => void }) {
  const [id, open] = useState("");
  const [now, show] = useState<{ code: string | null; secondsLeft: number; people: { name: string; email: string }[] }>();
  const [error, fail] = useState("");
  const [round, again] = useState(0);
  useEffect(() => {
    api<{ id: string }>("checkins", { classId, date, period }).then((made) => { open(made.id); fail(""); }, (problem) => fail(because(problem)));
  }, [classId, date, period, round]);
  useEffect(() => {
    if (!id) return;
    let active = true;
    const load = () => api("checkins/" + id).then((state) => { if (active) { show(state); fail(""); } }, (problem) => { if (active) fail(because(problem)); });
    void load();
    const timer = setInterval(load, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [id, round]);
  async function finish() {
    if (id) await api(`checkins/${id}/close`, {}).catch(() => {});
    close(now?.people.map((p) => p.email.toLowerCase()) ?? []);
  }
  return (
    <Modal title="Check in" className="check-in" close={() => void finish()}>
      <h2>{name}</h2>
      {error && <div role="alert">{error}</div>}
      {!now && !error && <Loading />}
      {now?.code ? <>
        <Qr size={320} text={`${location.origin}/#checkin=${now.code}`} label="Check-in code for this class" />
        <p>Scan this with your phone camera. The code changes every few seconds.</p>
        <small>Closes in {Math.ceil(now.secondsLeft / 60)} min</small>
      </> : now && <><p>Check-in has closed.</p><div><button onClick={() => { show(undefined); again(round + 1); }}><QrCode aria-hidden="true" />Open it again</button></div></>}
      {now && <><strong aria-live="polite">{now.people.length} checked in</strong><ul className="people">{now.people.map((p) => <li className="person" key={p.email}><Avatar email={p.email} name={p.name} size={28} /><span>{p.name}</span></li>)}</ul></>}
      <div><button className="primary" onClick={() => void finish()}>Close and fill in the roll</button></div>
    </Modal>
  );
}

export const checkInCode = () => new URLSearchParams(location.hash.slice(1)).get("checkin");

/** Opened by the phone camera. */
export function CheckedIn({ code, close }: { code: string; close: () => void }) {
  const [name, set] = useState("");
  const [error, fail] = useState("");
  useEffect(() => {
    // A code is only good for seconds, so it isn't kept in the address.
    history.replaceState(null, "", location.pathname);
    api<{ name: string }>("checkin", { code }).then((result) => set(result.name), (problem) => fail(because(problem)));
  }, [code]);
  return (
    <Modal title="Check in" close={close}>
      {!name && !error && <Loading>Checking you in…</Loading>}
      {name && <><h2><Check aria-hidden="true" /> You’re checked in</h2><p role="status">{name}. Your teacher sees you on the roll.</p></>}
      {error && <div role="alert">{error}</div>}
      <div><button className="primary" onClick={close}>Continue to Iris</button></div>
    </Modal>
  );
}

type Poll = { id: string; classId: string; className: string; question: string; choices: string[]; closed: boolean; createdAt: string; mine: number | null; votes: number[] | null };

function PollForm({ classes, close, saved }: { classes: Row[]; close: () => void; saved: () => void }) {
  const [choices, set] = useState(["Yes", "No"]);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <Modal title="New poll" busy={busy} close={close}>
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        wait(true); fail("");
        try { await api("polls", { classId: f.get("classId"), question: f.get("question"), choices }); saved(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
      }}>
        <h2>New poll</h2>
        <label>Class<select name="classId" required defaultValue={classes.length === 1 ? classes[0].id : ""}><option disabled value="">Select a class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Question<input name="question" required maxLength={300} placeholder="Did today’s lesson make sense?" /></label>
        {choices.map((choice, n) => (
          <div className="pair-row" key={n}><b className="letter" aria-hidden="true">{n + 1}</b>
            <input aria-label={"Choice " + (n + 1)} required maxLength={120} value={choice} onChange={(e) => set(choices.map((c, k) => (k === n ? e.target.value : c)))} />
            <button type="button" className="icon-button" aria-label={"Remove choice " + (n + 1)} disabled={choices.length <= 2} onClick={() => set(choices.filter((_, k) => k !== n))}><Trash2 aria-hidden="true" /></button>
          </div>
        ))}
        <div><button type="button" disabled={choices.length >= 6} onClick={() => set([...choices, ""])}><Plus aria-hidden="true" />Add choice</button></div>
        <small>You see how many chose each answer, not who.</small>
        {error && <div role="alert">{error}</div>}
        <div className="row"><button type="button" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>Start poll</button></div>
      </form>
    </Modal>
  );
}

/** Quick questions for a class. Students see the totals once they have answered. */
export function Polls({ teacher }: { teacher: boolean }) {
  const { data, reload } = useData<Poll[]>("polls");
  const classes = useData<Row[]>(teacher ? "classes" : "");
  const [making, make] = useState(false);
  const [error, fail] = useState("");
  const own = (classes.data ?? []).filter((c) => !c.locked);
  async function run(task: () => Promise<unknown>) { try { fail(""); await task(); reload(); } catch (problem) { fail(because(problem)); } }
  if (!data || (!data.length && !own.length)) return null;
  return (
    <section className="panel stack polls" aria-label="Quick polls">
      <div className="row"><h2><BarChart3 aria-hidden="true" />Quick polls</h2>{teacher && <button onClick={() => make(true)}><Plus aria-hidden="true" />New poll</button>}</div>
      {!data.length && <small>Ask a class one question and see the answers as they come in.</small>}
      {error && <div role="alert">{error}</div>}
      {data.map((poll) => {
        const total = poll.votes?.reduce((sum, n) => sum + n, 0) ?? 0;
        return (
          <article className="poll" key={poll.id}>
            <div className="row"><div><strong>{poll.question}</strong><small>{poll.className}, {when(poll.createdAt)}</small></div>
              {poll.closed ? <span className="pill">Closed</span> : teacher && <button onClick={() => void run(() => api(`polls/${poll.id}/close`, {}))}>Close poll</button>}
              {teacher && <button className="icon-button" aria-label={"Delete poll: " + poll.question} onClick={() => { if (confirm("Delete this poll and its answers?")) void run(() => api("polls/" + poll.id, {}, "DELETE")); }}><Trash2 aria-hidden="true" /></button>}
            </div>
            {!teacher && !poll.closed ? <div className="tools" role="group" aria-label={poll.question}>{poll.choices.map((choice, n) => <button key={n} aria-pressed={poll.mine === n} onClick={() => void run(() => api(`polls/${poll.id}/vote`, { choice: n }))}>{choice}</button>)}</div> : null}
            {poll.votes && <ul className="poll-bars">{poll.choices.map((choice, n) => { const share = total ? Math.round((poll.votes![n] * 100) / total) : 0; return <li key={n}><span>{choice}{poll.mine === n && <small>Your answer</small>}</span><i aria-hidden="true"><b style={{ width: share + "%" }} /></i><strong>{poll.votes![n]}, {share}%</strong></li>; })}</ul>}
          </article>
        );
      })}
      {making && <PollForm classes={own} close={() => make(false)} saved={() => { make(false); reload(); }} />}
    </section>
  );
}

type Group = { name: string; members: { email: string; name: string | null }[] };

/** Splits the students of an assignment into groups that hand in once and share a mark. */
export function GroupEditor({ task, students, close }: { task: Row; students: Row[]; close: () => void }) {
  const { data, error } = useData<Group[]>(`tasks/${task.id}/groups`);
  const [places, set] = useState<Record<string, string>>();
  const [size, resize] = useState(3);
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  const current = places ?? Object.fromEntries((data ?? []).flatMap((group) => group.members.map((m) => [m.email, group.name])));
  function shuffle() {
    const mixed = students.map((s) => s.email as string);
    for (let n = mixed.length - 1; n > 0; n--) { const k = Math.floor(Math.random() * (n + 1)); [mixed[n], mixed[k]] = [mixed[k], mixed[n]]; }
    const groups = Math.max(1, Math.round(mixed.length / size));
    set(Object.fromEntries(mixed.map((email, n) => [email, "Group " + ((n % groups) + 1)])));
  }
  return (
    <Modal title="Project groups" busy={busy} close={close}>
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        const groups = new Map<string, string[]>();
        for (const [email, name] of Object.entries(current)) if (name.trim()) groups.set(name.trim(), [...(groups.get(name.trim()) ?? []), email]);
        wait(true); fail("");
        try { await api(`tasks/${task.id}/groups`, { groups: [...groups].map(([name, emails]) => ({ name, emails })) }, "PUT"); close(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
      }}>
        <h2>Groups for {task.title}</h2>
        <p>One person hands in for the group, and everyone in it gets the same mark. Leave a group empty for a student who works alone.</p>
        {(error || failure) && <div role="alert">{error || failure}</div>}
        {!data && !error && <Loading />}
        {data && <>
          <div className="tools"><label className="inline">Students in each group<input type="number" min="2" max="10" value={size} onChange={(e) => resize(Number(e.target.value) || 2)} /></label><button type="button" onClick={shuffle}><Users aria-hidden="true" />Make random groups</button></div>
          <ul className="plain-list group-list">{students.map((s) => (
            <li key={s.email}><span className="person"><Avatar email={s.email} name={s.name} size={28} />{s.name ?? s.email}</span><input aria-label={"Group for " + (s.name ?? s.email)} list="group-names" maxLength={80} value={current[s.email] ?? ""} onChange={(e) => set({ ...current, [s.email]: e.target.value })} /></li>
          ))}</ul>
          <datalist id="group-names">{[...new Set(Object.values(current))].filter(Boolean).map((name) => <option key={name} value={name} />)}</datalist>
        </>}
        <div className="row"><button type="button" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy || !data}>Save groups</button></div>
      </form>
    </Modal>
  );
}

export function MyGroup({ task }: { task: Row }) {
  const { data } = useData<Group[]>(`tasks/${task.id}/groups`);
  if (!data?.length) return null;
  return <p className="notice-line"><Users aria-hidden="true" /><span>{data[0].name}: {data[0].members.map((m) => m.name ?? m.email).join(", ")}. One of you hands in for everyone.</span></p>;
}
