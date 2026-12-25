import { useState } from "react";
import type { FormEvent } from "react";
import { Copy, KeyRound } from "lucide-react";
import { api, because } from "./api";
import type { Row } from "./records";
import { Modal, Switch } from "./ui";

const spaced = (code: string) => code.slice(0, 4) + " " + code.slice(4);

/** A student types the code their teacher wrote on the board. */
export function JoinClass({ joined }: { joined: () => void }) {
  const [error, fail] = useState("");
  const [said, say] = useState("");
  const [busy, wait] = useState(false);
  return (
    <form className="panel join" onSubmit={async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = event.currentTarget;
      wait(true); fail(""); say("");
      try {
        const { name } = await api("classes/join", { code: new FormData(form).get("code") });
        form.reset(); say(`You’ve joined ${name}.`); joined();
      } catch (problem) { fail(because(problem)); } finally { wait(false); }
    }}>
      <label>Join a class with a code<input name="code" required minLength={8} maxLength={12} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD 2345" /></label>
      <button disabled={busy}>Join class</button>
      {error && <div role="alert">{error}</div>}
      {said && <p role="status">{said}</p>}
    </form>
  );
}

/** Starts the next semester of a class without setting it up again. */
export function CopyClass({ row, close, done }: { row: Row; close: () => void; done: () => void }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <Modal title={"Copy " + row.name} busy={busy} close={close}>
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        wait(true); fail("");
        try {
          await api(`classes/${row.id}/copy`, { name: f.get("name"), term: f.get("term"), startsOn: f.get("startsOn") || null, endsOn: f.get("endsOn") || null, withStudents: f.has("students") });
          done();
        } catch (problem) { fail(because(problem)); wait(false); }
      }}>
        <h2>New semester for {row.name}</h2>
        <p>Copies the details, timetable, grade weights and other teachers. Marks, attendance and work stay with the old class.</p>
        <label>Class name<input name="name" required maxLength={200} defaultValue={row.name} /></label>
        <label>Semester<input name="term" required maxLength={80} placeholder="Semester 4" /></label>
        <div className="split"><label>Starts on (optional)<input type="date" name="startsOn" /></label><label>Ends on (optional)<input type="date" name="endsOn" /></label></div>
        <Switch name="students" title={`Bring the ${row.students.length} students along`}>Leave this off for a new group, and share a join code instead.</Switch>
        {error && <div role="alert">{error}</div>}
        <div className="row"><button type="button" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>Create class</button></div>
      </form>
    </Modal>
  );
}

/** The join code and the other teachers of one class. */
export function ShareClass({ row, close, changed }: { row: Row; close: () => void; changed: () => void }) {
  const [code, setCode] = useState<string | null>(row.code ?? null);
  const [emails, set] = useState<string>(() => (row.teachers ?? []).map((t: Row) => t.email).join("\n"));
  const [error, fail] = useState("");
  const [said, say] = useState("");
  const [busy, wait] = useState(false);
  async function run(task: () => Promise<string>) {
    wait(true); fail(""); say("");
    try { say(await task()); changed(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
  }
  return (
    <Modal title={"Share " + row.name} busy={busy} close={close}>
      <h2>Share {row.name}</h2>
      <section className="stack">
        <h3>Join code for students</h3>
        {code ? <>
          <p className="join-code" aria-label={"Join code " + code.split("").join(" ")}>{spaced(code)}</p>
          <div className="tools">
            <button disabled={busy} onClick={() => void run(async () => { await navigator.clipboard.writeText(code); return "Code copied."; })}><Copy aria-hidden="true" />Copy</button>
            <button disabled={busy} onClick={() => { if (confirm("Make a new code? The old one stops working.")) void run(async () => { setCode((await api(`classes/${row.id}/code`, {})).code); return "New code ready."; }); }}>New code</button>
            <button disabled={busy} onClick={() => void run(async () => { await api(`classes/${row.id}/code`, {}, "DELETE"); setCode(null); return "The code no longer works. Students already in the class stay."; })}>Turn off</button>
          </div>
          <small>Anyone with an Iris student account who has this code can join. Turn it off once everyone is in.</small>
        </> : <>
          <p>Students enter a short code on their Classes page, so you don’t have to type their addresses.</p>
          <div><button disabled={busy} onClick={() => void run(async () => { setCode((await api(`classes/${row.id}/code`, {})).code); return "Code ready."; })}><KeyRound aria-hidden="true" />Create a join code</button></div>
        </>}
      </section>
      {row.mine ? (
        <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          const list = [...new Set(emails.split(/[,;\s]+/).filter(Boolean).map((email) => email.toLowerCase()))];
          void run(async () => { await api(`classes/${row.id}/teachers`, { emails: list }, "PUT"); return list.length ? "Shared. Your colleagues have been told." : "Only you teach this class now."; });
        }}>
          <h3>Other teachers</h3>
          <label>Teacher emails, one on each line<textarea rows={3} spellCheck={false} value={emails} onChange={(e) => set(e.target.value)} /></label>
          <small>They can edit this class, and its notices, resources and assignments. They can also open and mark each other’s exams set for this class. To stop sharing, remove their address and save.</small>
          <div><button disabled={busy}>Save teachers</button></div>
        </form>
      ) : <p>Shared with {(row.teachers ?? []).map((t: Row) => t.name).join(", ")}. Only the teacher who created the class can change who shares it.</p>}
      {error && <div role="alert">{error}</div>}
      {said && <p role="status">{said}</p>}
      <div><button disabled={busy} onClick={close}>Close</button></div>
    </Modal>
  );
}
