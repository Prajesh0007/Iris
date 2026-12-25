import { useState } from "react";
import { LogOut, ShieldCheck } from "lucide-react";
import { api, because, percent, useData, when } from "./api";
import type { User } from "./api";
import { LanguagePicker, locale } from "./language";
import { MyData, TwoStep } from "./Security";
import { Aperture, Chips, Empty, Loading, PasswordField, Stat, useNow } from "./ui";

type Child = {
  name: string;
  classes: { id: string; name: string; subject: string; term: string; final: number | null }[];
  attendance: { classId: string; className: string; present: number; late: number; absent: number; excused: number; rate: number | null }[];
  marks: { id: string; name: string; date: string; period: number; status: string }[];
  results: { id: string; title: string; subject: string; status: string; score: number | null; maximum: number; submittedAt: string; feedback: string | null; passPercent: number }[];
  assignments: { id: string; title: string; deadline: string; handedIn: boolean }[];
};

export const familyToken = () => new URLSearchParams(location.hash.slice(1)).get("family-invitation");

export function FamilyInvitation({ token, done, cancel }: { token: string; done: (user: User) => void; cancel: () => void }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const clear = () => history.replaceState(null, "", location.pathname);
  return (
    <main className="solo-page"><section className="panel stack">
      <Aperture size={44} />
      <h1>Follow your child on Iris</h1>
      <p>Create a parent account with the email address your invitation was sent to.</p>
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        wait(true); fail("");
        try { const { user } = await api("auth/family-invitation", { ...Object.fromEntries(new FormData(event.currentTarget)), token }); clear(); done(user); } catch (problem) { fail(because(problem)); } finally { wait(false); }
      }}>
        <label>Full name<input name="name" required autoComplete="name" maxLength={200} /></label>
        <label>Email address<input name="email" type="email" autoComplete="username" spellCheck={false} required maxLength={254} /></label>
        <PasswordField name="password" label="Password" autoComplete="new-password" placeholder="At least 12 characters" />
        {error && <div role="alert">{error}</div>}
        <button className="primary" disabled={busy}>Create parent account</button>
        <button type="button" disabled={busy} onClick={() => { clear(); cancel(); }}>Return to sign in</button>
      </form>
    </section></main>
  );
}

function ChildRecord({ id }: { id: string }) {
  const { data, error } = useData<Child>("family/" + id);
  const now = useNow();
  if (error) return <div role="alert">{error}</div>;
  if (!data) return <Loading />;
  const sum = (key: "present" | "late" | "absent" | "excused") => data.attendance.reduce((total, row) => total + row[key], 0);
  const counted = sum("present") + sum("late") + sum("absent");
  const graded = data.results.filter((r) => r.score != null && r.maximum);
  const away = data.marks.filter((mark) => mark.status === "Absent" || mark.status === "Late").slice(0, 20);
  const todo = data.assignments.filter((a) => !a.handedIn && Date.parse(a.deadline) > now), missed = data.assignments.filter((a) => !a.handedIn && Date.parse(a.deadline) <= now);
  return (
    <div className="stack">
      <div className="stats">
        <Stat label="Attendance" value={counted ? Math.round(((sum("present") + sum("late")) * 100) / counted) : null} suffix="%" />
        <Stat label="Days or lessons missed" value={sum("absent")} />
        <Stat label="Average result" value={graded.length ? Math.round(graded.reduce((total, r) => total + (r.score! * 100) / r.maximum, 0) / graded.length) : null} suffix="%" />
        <Stat label="Work still to do" value={todo.length} />
      </div>
      <section className="panel stack"><h2>Classes</h2>
        {!data.classes.length && <p>Not in a class yet.</p>}
        <ul className="plain-list">{data.classes.map((c) => { const row = data.attendance.find((a) => a.classId === c.id); return <li key={c.id}><span><strong>{c.name}</strong><small>{[c.subject, c.term].filter(Boolean).join(", ")}</small></span><span>{row?.rate != null && <small>Attendance {Math.round(row.rate)}%</small>}<strong>{c.final == null ? "No marks yet" : Math.round(c.final) + "%"}</strong></span></li>; })}</ul>
      </section>
      <section className="panel stack"><h2>Results</h2>
        {!data.results.length && <p>No results yet.</p>}
        {data.results.map((r) => (
          <details key={r.id} className="family-result"><summary><span>{r.title}<small>{r.subject}, {when(r.submittedAt)}</small></span><strong className="pill">{r.score == null ? r.status : `${r.score} / ${r.maximum}, ${percent(r.score, r.maximum)}%`}</strong></summary><p>{r.feedback || "No written feedback."}</p></details>
        ))}
      </section>
      <section className="panel stack"><h2>Assignments</h2>
        {!todo.length && !missed.length && <p>Everything is handed in.</p>}
        <ul className="plain-list">{[...todo, ...missed].map((a) => <li key={a.id}><span><strong>{a.title}</strong><small>Due {when(a.deadline)}</small></span><span className={"pill" + (Date.parse(a.deadline) <= now ? " danger" : "")}>{Date.parse(a.deadline) <= now ? "Not handed in" : "To do"}</span></li>)}</ul>
      </section>
      <section className="panel stack"><h2>Late or absent</h2>
        {!away.length && <p>Never late or absent.</p>}
        <ul className="plain-list">{away.map((mark) => <li key={mark.id}><span><strong>{new Date(mark.date + "T00:00").toLocaleDateString(locale(), { dateStyle: "medium" })}</strong><small>{mark.name}, period {mark.period}</small></span><span className={"pill " + (mark.status === "Late" ? "warning" : "danger")}>{mark.status}</span></li>)}</ul>
      </section>
    </div>
  );
}

/** Everything a parent has: one read-only page for each child, and their own account. */
export default function Family({ user, signOut }: { user: User; signOut: () => Promise<void> }) {
  const { data, error } = useData<{ id: string; name: string }[]>("family");
  const [chosen, choose] = useState("");
  const [settings, show] = useState(false);
  const child = data?.find((c) => c.id === chosen) ?? data?.[0];
  return (
    <main className="family-page">
      <header className="row"><div className="brand"><Aperture size={34} />Iris</div><div className="tools"><button aria-pressed={settings} onClick={() => show(!settings)}><ShieldCheck aria-hidden="true" />{settings ? "Back to records" : "Account"}</button><button onClick={() => void signOut().catch(() => {})}><LogOut aria-hidden="true" />Sign out</button></div></header>
      {settings ? <div className="account-grid"><section className="panel stack"><h1>{user.name}</h1><p>{user.email}</p><LanguagePicker /></section><TwoStep /><MyData role={user.role} /></div> : <>
        <h1>{child?.name ?? "Your children"}</h1>
        {error && <div role="alert">{error}</div>}
        {!data && !error && <Loading />}
        {data?.length === 0 && <Empty title="No child linked">Ask the school to link your account to your child.</Empty>}
        {data && data.length > 1 && <Chips label="Child" value={child!.id} choose={choose} options={data.map((c) => ({ value: c.id, name: c.name }))} />}
        {child && <ChildRecord key={child.id} id={child.id} />}
      </>}
    </main>
  );
}
