import { useState } from "react";
import { Download, Upload, UserPlus } from "lucide-react";
import { api, because, useData } from "./api";
import { peopleTemplate, readPeople } from "./importQuestions";
import type { Person } from "./importQuestions";
import type { Row } from "./records";
import { Hold, Loading, Modal } from "./ui";

const linkTo = (kind: string, token: string) => { const url = new URL("/", location.origin); url.hash = `${kind}=${token}`; return url.toString(); };
const cell = (text: string) => `"${(/^\s*[=+\-@]/.test(text) ? "'" + text : text).replace(/"/g, '""')}"`;

/** Creates approved accounts from a spreadsheet and hands back one private link for each person. */
export function ImportPeople({ close, done }: { close: () => void; done: () => void }) {
  const classes = useData<{ id: string; name: string }[]>("admin/classes");
  const [text, set] = useState("");
  const [classId, choose] = useState("");
  const [made, make] = useState<(Person & { token: string })[]>();
  const [skipped, skip] = useState<string[]>([]);
  const [busy, wait] = useState("");
  const [error, fail] = useState("");
  const { people, problems } = text.trim() ? readPeople(text) : { people: [], problems: [] };
  const file = made && "data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + [["Name", "Email", "Role", "Private link"], ...made.map((p) => [p.name, p.email, p.role, linkTo("password-reset", p.token)])].map((row) => row.map(cell).join(",")).join("\r\n"));
  async function run() {
    const created: (Person & { token: string })[] = [], known: string[] = [];
    fail("");
    try {
      for (let n = 0; n < people.length; n += 100) {
        wait(`Adding ${n + 1} to ${Math.min(n + 100, people.length)} of ${people.length}…`);
        const result = await api("admin/import", { people: people.slice(n, n + 100), classId: classId || null });
        created.push(...result.created); known.push(...result.skipped);
      }
    } catch (problem) { fail(because(problem)); }
    // Links made before a problem are still shown, because they can't be shown again.
    if (created.length || known.length) { make(created); skip(known); done(); }
    wait("");
  }
  return (
    <Modal title="Import people" busy={Boolean(busy) || Boolean(made?.length)} close={close}>
      <h2>Import people</h2>
      {made ? <>
        <p role="status"><strong>{made.length} {made.length === 1 ? "account" : "accounts"} created.</strong>{skipped.length > 0 && ` ${skipped.length} already had an account.`}</p>
        {made.length > 0 && <><p>Save this file now. It holds one private link for each person, to choose a password. The links are shown only once, work once and last 7 days.</p>
          <div><a className="button primary" href={file} download="Iris private links.csv"><Download aria-hidden="true" />Save the links</a></div></>}
        {error && <div role="alert">{error}</div>}
        <div><button onClick={() => { if (!made.length || confirm("Have you saved the links? They can’t be shown again.")) close(); }}>Close</button></div>
      </> : <>
        <p>Copy the cells from Excel or Google Sheets with their headings, and paste them here. Name and Email are needed. Role is optional, and is student or teacher.</p>
        <p className="notice-line warn">Everyone you import is approved, so only add people you have checked.</p>
        <div className="tools">
          <a className="button" href={"data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + peopleTemplate)} download="Iris people.csv"><Download aria-hidden="true" />Example spreadsheet</a>
          <label className="button file-button">Choose a CSV file<input type="file" accept=".csv,.tsv,.txt,text/csv" className="sr-only" onChange={async (event) => { const chosen = event.target.files?.[0]; event.target.value = ""; if (chosen) set(await chosen.text()); }} /></label>
        </div>
        <label>Pasted cells<textarea className="coding" rows={7} wrap="off" spellCheck={false} value={text} onChange={(e) => set(e.target.value)} placeholder={"Name\tEmail\tRole"} /></label>
        <label>Add the students to a class (optional)<select value={classId} onChange={(e) => choose(e.target.value)}><option value="">No class</option>{classes.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        {text.trim() && <p role="status"><strong>{people.length} {people.length === 1 ? "person" : "people"} ready.</strong>{problems.length > 0 && ` ${problems.length} ${problems.length === 1 ? "row needs" : "rows need"} a change.`}</p>}
        {problems.length > 0 && <ul className="problems">{problems.slice(0, 8).map((problem) => <li key={problem}>{problem}</li>)}</ul>}
        {error && <div role="alert">{error}</div>}
        <div className="row"><button disabled={Boolean(busy)} onClick={close}>Cancel</button><button className="primary" disabled={!people.length || Boolean(busy)} onClick={() => void run()}><Upload aria-hidden="true" />{busy || "Create accounts"}</button></div>
      </>}
    </Modal>
  );
}

/** Which parents can see one student's records. */
export function Parents({ student, close }: { student: Row; close: () => void }) {
  const path = `admin/accounts/${student.id}/parents`;
  const { data, error, reload } = useData<{ parents: { id: string; name: string; email: string }[]; invited: string[] }>(path);
  const [link, show] = useState("");
  const [said, say] = useState("");
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  async function run(task: () => Promise<void>) { wait(true); fail(""); say(""); try { await task(); reload(); } catch (problem) { fail(because(problem)); } finally { wait(false); } }
  return (
    <Modal title={"Parents of " + student.name} busy={busy} close={close}>
      <h2>Parents of {student.name}</h2>
      <p>A parent sees this student’s attendance, results and assignments, and can’t change anything. Check who they are before you invite them.</p>
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {!data && !error && <Loading />}
      {data && <ul className="plain-list">
        {data.parents.map((p) => <li key={p.id}><span><strong>{p.name}</strong><small>{p.email}</small></span><Hold disabled={busy} hint="Hold to remove" aria-label={"Remove " + p.name} ask={`Stop ${p.name} seeing this student’s records?`} act={() => run(async () => { await api(`${path}/${p.id}/remove`, {}); say("Removed."); })}>Remove</Hold></li>)}
        {data.invited.map((email) => <li key={email}><span><strong>{email}</strong><small>Invited, not registered yet</small></span></li>)}
      </ul>}
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget, email = String(new FormData(form).get("email"));
        void run(async () => {
          show("");
          const result = await api(path, { email });
          form.reset();
          if (result.linked) return say("Linked. They already had a parent account.");
          show(linkTo("family-invitation", result.token));
          say(result.emailed ? `Invitation emailed to ${email}.` : "Send this private link to the parent. It works once, for 7 days.");
        });
      }}>
        <label>Parent’s email<input name="email" type="email" required maxLength={254} spellCheck={false} /></label>
        <div><button className="primary" disabled={busy}><UserPlus aria-hidden="true" />Invite parent</button></div>
      </form>
      {said && <p role="status">{said}</p>}
      {link && <label>Private link<input readOnly value={link} onFocus={(e) => e.target.select()} /></label>}
      <div><button disabled={busy} onClick={close}>Close</button></div>
    </Modal>
  );
}

/** People who asked for their account to be removed. */
export function Removals({ changed }: { changed: () => void }) {
  const { data, reload } = useData<{ id: string; name: string; email: string; role: string; reason: string; ownsWork: boolean }[]>("admin/removals");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  if (!data?.length) return null;
  const answer = async (id: string, choice: "approve" | "decline") => {
    wait(true); fail("");
    try { await api(`admin/removals/${id}/${choice}`, {}); reload(); changed(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
  };
  return (
    <section className="panel stack">
      <h2>Requests to be removed</h2>
      <p>Approving deletes the person’s name, email, photo, notes and files for good. Marks and attendance stay as “Former student”.</p>
      {error && <div role="alert">{error}</div>}
      <ul className="plain-list">{data.map((person) => (
        <li key={person.id}><span><strong>{person.name}</strong><small>{person.email}, {person.role}{person.reason && `. “${person.reason}”`}</small>{person.ownsWork && <small>Hand over this teacher’s work first.</small>}</span>
          <button disabled={busy} onClick={() => void answer(person.id, "decline")}>Decline</button>
          <Hold className="danger" time={2000} hint="Hold to remove for good" disabled={busy || person.ownsWork} ask={`Remove ${person.name} for good? This can’t be undone.`} act={() => answer(person.id, "approve")}>Remove for good</Hold>
        </li>
      ))}</ul>
    </section>
  );
}
