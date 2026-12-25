import { locale } from "./language";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ClipboardList, Copy, Database, KeyRound, LayoutGrid, LogOut, LockKeyhole, MailPlus, Megaphone, ShieldCheck, Upload, Users, Search } from "lucide-react";
import { api, because, identity, useData, type User } from "./api";
import { Columns } from "./charts";
import { ImportPeople, Parents, Removals } from "./AdminTools";
import { ChangePassword, Devices } from "./Account";
import { TwoStep } from "./Security";
import { Avatar } from "./photos";
import { Aperture, Loading, Modal, PasswordField, Stat } from "./ui";
import "./administration.css";

type Account = User & { approved: boolean; suspended: boolean; twoStep: number };
type Accounts = { accounts: Account[]; total: number; counts: Record<"total" | "teachers" | "students" | "pending" | "suspended", number> };
type Invitation = { id: string; email: string; status: "Pending" | "Accepted" | "Revoked" | "Expired"; expires_at: string };
type Audit = { id: string; actor: string; target_email: string; action: string; created_at: string };
type Action = "approve" | "suspend" | "restore" | "promote_teacher" | "demote_student" | "two_step_off";
const actionLabels: Record<Action, string> = { approve: "Approve", suspend: "Suspend", restore: "Restore", promote_teacher: "Make teacher", demote_student: "Make student", two_step_off: "Turn off two-step" };
const sections = { Overview: LayoutGrid, Accounts: Users, Invitations: MailPlus, Announcements: Megaphone, "Activity log": ClipboardList, Security: LockKeyhole };
type Section = keyof typeof sections;
const about: Record<Section, string> = {
  Overview: "How Iris is being used, and whether it is up to date.",
  Accounts: "Approve people, change roles and help anyone who is locked out.",
  Invitations: "Invite verified educators to create a teacher account.",
  Announcements: "Send a notification to everyone, or only to students or teachers.",
  "Activity log": "The latest administration actions.",
  Security: "Protect your administrator account.",
};
const states = { all: "Everyone", pending: "Awaiting approval", student: "Students", teacher: "Teachers", parent: "Parents", suspended: "Suspended" };
type State = keyof typeof states;
type Summary = { counts: Record<"students" | "teachers" | "pending" | "classes" | "assessments" | "signedIn", number>; submissions: { day: string; total: number }[]; upgraded: boolean };

function Status({ value }: { value: string }) {
  return <span className={`admin-status status-${value.toLowerCase()}`}>{value}</span>;
}

function date(value: string) {
  const stamp = new Date(value + (value.endsWith("Z") ? "" : "Z"));
  return Number.isNaN(stamp.valueOf()) ? value : stamp.toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
}

/** Fourteen days ending today, including the days nobody submitted. */
function lastDays(rows: Summary["submissions"]) {
  const totals = new Map(rows.map((row) => [row.day, row.total]));
  return Array.from({ length: 14 }, (_, i) => {
    const at = new Date(Date.now() - (13 - i) * 86400000);
    return { name: String(at.getUTCDate()), detail: at.toLocaleDateString(locale(), { day: "numeric", month: "long", timeZone: "UTC" }), value: totals.get(at.toISOString().slice(0, 10)) ?? 0 };
  });
}

function Overview({ perform, busy, openAccounts, say }: { perform: (task: () => Promise<void>) => Promise<void>; busy: boolean; openAccounts: (state: State) => void; say: (text: string) => void }) {
  const { data, error, reload } = useData<Summary>("admin/overview");
  if (error) return <div role="alert">{error}</div>;
  if (!data) return <Loading />;
  const { counts } = data;
  return <>
    {!data.upgraded && <section className="panel stack upgrade">
      <h2><Database aria-hidden="true" />Database update available</h2>
      <p>This version adds notifications, the notebook, exam conditions, assignment grades and password links. They stay switched off until the database has the new tables.</p>
      <p>The update only adds new tables. It doesn’t change or delete anything you already have. Take a backup first if your database provider offers one.</p>
      <div><button className="primary" disabled={busy} onClick={() => {
        if (!window.confirm("Add the new tables to the Iris database now?")) return;
        void perform(async () => { await api("admin/database/upgrade", {}); say("Database updated. The new features are on."); reload(); });
      }}>Update database</button></div>
    </section>}
    {counts.pending > 0 && <section className="panel row"><p><strong>{counts.pending} {counts.pending === 1 ? "person is" : "people are"} waiting for approval.</strong></p><button className="primary" onClick={() => openAccounts("pending")}>Review accounts</button></section>}
    <div className="stats">
      <Stat label="Students" value={counts.students} /><Stat label="Teachers" value={counts.teachers} /><Stat label="Classes" value={counts.classes} />
      <Stat label="Published assessments" value={counts.assessments} /><Stat label="Signed in now" value={counts.signedIn} />
    </div>
    <section className="panel"><Columns title="Assessments submitted each day" note="The last 14 days, in UTC." label="Day" unit="Submissions" data={lastDays(data.submissions)} /></section>
    {data.upgraded && <p className="muted-line"><Database aria-hidden="true" />The database is up to date.</p>}
  </>;
}

function Announce({ perform, busy, say }: { perform: (task: () => Promise<void>) => Promise<void>; busy: boolean; say: (text: string) => void }) {
  return <section className="panel">
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const body = Object.fromEntries(new FormData(form));
      void perform(async () => {
        const { recipients } = await api<{ recipients: number }>("admin/broadcast", body);
        say(`Sent to ${recipients} ${recipients === 1 ? "person" : "people"}.`);
        form.reset();
      });
    }}>
      <label>Title<input name="title" required maxLength={200} /></label>
      <label>Message<textarea name="message" maxLength={500} rows={4} /></label>
      <label>Send to<select name="audience" defaultValue="everyone"><option value="everyone">Students and teachers</option><option value="students">Students</option><option value="teachers">Teachers</option></select></label>
      <div><button className="primary" disabled={busy}><Megaphone aria-hidden="true" />Send announcement</button></div>
    </form>
  </section>;
}

/** A change needs a password given in the last 15 minutes, so a screen left open is not enough. */
function ConfirmIdentity() {
  const [asked, ask] = useState<{ done: () => void; stop: (problem: Error) => void }>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    identity.confirm = () => new Promise((done, stop) => { fail(""); ask({ done, stop }); });
    return () => { identity.confirm = undefined; };
  }, []);
  if (!asked) return null;
  const cancel = () => { ask(undefined); asked.stop(Error("Nothing was changed.")); };
  return (
    <Modal title="Confirm your password" busy={busy} close={cancel}>
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        const password = new FormData(event.currentTarget).get("password");
        wait(true); fail("");
        try { await api("auth/confirm", { password }); ask(undefined); asked.done(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
      }}>
        <h2>Is it still you?</h2>
        <p>Iris asks again after 15 minutes before it changes anything here.</p>
        <PasswordField name="password" label="Your password" autoComplete="current-password" minLength={1} />
        {error && <div role="alert">{error}</div>}
        <div className="row"><button type="button" disabled={busy} onClick={cancel}>Cancel</button><button className="primary" disabled={busy}>Continue</button></div>
      </form>
    </Modal>
  );
}

export default function Administration({ user, signOut }: { user: User; signOut: () => Promise<void> }) {
  const twoStep = useData<{ on: boolean; required?: boolean }>("auth/two-step");
  const locked = Boolean(twoStep.data?.required && !twoStep.data.on);
  const [chosenSection, setSection] = useState<Section>("Overview");
  // The server refuses everything else until two-step sign-in is on.
  const section = locked ? "Security" : chosenSection;
  useEffect(() => { if (locked) setSection("Security"); }, [locked]);
  const [state, setState] = useState<State>("all");
  const [reset, setReset] = useState<{ email: string; link: string }>();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [link, setLink] = useState("");
  const [confirmation, setConfirmation] = useState<{ account: Account; action: Action }>();
  const [chosen, choose] = useState<string[]>([]);
  const [passwords, countPassword] = useState(0);
  const [importing, showImport] = useState(false);
  const [family, showFamily] = useState<Account>();
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirmation) confirmButton.current?.focus(); }, [confirmation]);
  const accounts = useData<Accounts>(section === "Accounts" ? `admin/accounts?search=${encodeURIComponent(query)}&page=${page}&state=${state}` : "");
  const invitations = useData<Invitation[]>(section === "Invitations" ? "admin/invitations" : "");
  const audit = useData<Audit[]>(section === "Activity log" ? "admin/audit" : "");

  async function perform(task: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await task(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "Unable to complete the request."); }
    finally { setBusy(false); }
  }

  function changeSection(next: Section) {
    setSection(next); setConfirmation(undefined); setError(""); setNotice(""); setLink(""); setReset(undefined);
  }

  function issueReset(account: Account) {
    if (!window.confirm(`Create a password link for ${account.name}? Any earlier link stops working.`)) return;
    void perform(async () => {
      const { token } = await api<{ token: string }>(`admin/accounts/${account.id}/reset`, {});
      const url = new URL("/", window.location.origin);
      url.hash = `password-reset=${token}`;
      setReset({ email: account.email, link: url.toString() });
      window.scrollTo({ top: 0 });
    });
  }

  function handOver(account: Account) {
    const email = window.prompt(`Who takes over ${account.name}’s classes, exams, interviews and shared work? Type another teacher’s email.`)?.trim();
    if (!email) return;
    void perform(async () => {
      const { papers, items } = await api<{ papers: number; items: number }>(`admin/accounts/${account.id}/handover`, { email });
      setNotice(`${email} now looks after ${papers} exams and interviews and ${items} other items.`);
    });
  }

  function changeMany(action: "approve" | "suspend") {
    if (!window.confirm(`${actionLabels[action]} ${chosen.length} ${chosen.length === 1 ? "account" : "accounts"}?`)) return;
    void perform(async () => {
      const { changed } = await api<{ changed: number }>("admin/accounts/bulk", { ids: chosen, action });
      setNotice(`${changed} ${changed === 1 ? "account" : "accounts"} updated.`); choose([]); accounts.reload();
    });
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const email = new FormData(form).get("email");
    setLink("");
    void perform(async () => {
      const result = await api<{ token: string; emailed: boolean }>("admin/invitations", { email });
      const url = new URL("/", window.location.origin);
      url.hash = `teacher-invitation=${result.token}`;
      setLink(url.toString());
      setNotice(result.emailed ? `Invitation emailed to ${email}. You can also share the link below.` : "Invitation created. Share its private link with the teacher at their verified email address.");
      form.reset(); invitations.reload();
    });
  }

  function accountAction(account: Account, action: Action) {
    setConfirmation({ account, action }); setNotice(""); setError("");
  }

  if (!twoStep.data && !twoStep.error) return <div className="center"><Loading>Opening Iris…</Loading></div>;
  return <div className="admin-shell">
    <ConfirmIdentity />
    <a className="skip-link" href="#admin-main">Skip to main content</a>
    <aside className="admin-sidebar">
      <div className="admin-brand">
        <Aperture size={34} /> Iris<span>Administration</span>
      </div>
      <nav aria-label="Administration sections">
        {(Object.entries(sections) as [Section, typeof Users][]).filter(([name]) => !locked || name === "Security").map(([name, Icon]) => (
          <button key={name} aria-current={section === name ? "page" : undefined} onClick={() => changeSection(name)}>
            <Icon size={19} aria-hidden="true" />{name}
          </button>
        ))}
      </nav>
      <div className="admin-user">
        <ShieldCheck size={22} aria-hidden="true" />
        <div><strong>{user.name}</strong><small>Administrator</small></div>
        <button aria-label="Sign out" title="Sign out" onClick={() => void perform(signOut)} disabled={busy}><LogOut size={19} aria-hidden="true" /></button>
      </div>
    </aside>
    <main className="admin-content" id="admin-main" tabIndex={-1}>
      <header className="admin-heading">
        <div>
          <h1>{section}</h1>
          <p>{about[section]}</p>
        </div>
      </header>
      {error && <div role="alert" className="admin-message">{error}</div>}
      {notice && <p role="status" className="admin-message admin-success">{notice}</p>}
      {section === "Overview" && <Overview perform={perform} busy={busy} say={setNotice} openAccounts={(next) => { changeSection("Accounts"); setState(next); setPage(1); }} />}
      {section === "Announcements" && <Announce perform={perform} busy={busy} say={setNotice} />}
      {section === "Accounts" && reset && <section className="panel stack">
        <h2>Password link for {reset.email}</h2>
        <div className="admin-link">
          <label>Private link<input readOnly value={reset.link} onFocus={(e) => e.target.select()} /></label>
          <button onClick={() => void perform(async () => { await navigator.clipboard.writeText(reset.link); setNotice("Password link copied."); })}><Copy aria-hidden="true" />Copy link</button>
          <small>Shown once. It works once, for 24 hours, and only with this person’s email address. Check who is asking before you send it.</small>
        </div>
      </section>}
      {section === "Security" && <><TwoStep urge changed={twoStep.reload} /><ChangePassword changed={() => countPassword(passwords + 1)} /><Devices key={"devices" + passwords} hours={2} /></>}
      {section === "Accounts" && <Removals changed={accounts.reload} />}
      {importing && <ImportPeople close={() => showImport(false)} done={accounts.reload} />}
      {family && <Parents student={family} close={() => showFamily(undefined)} />}
      {section === "Accounts" && <>
        {accounts.data && <div className="admin-metrics" aria-label="Account totals">
          {([ ["total", "All accounts"], ["teachers", "Approved teachers"], ["students", "Approved students"], ["pending", "Awaiting approval"], ["suspended", "Suspended"] ] as const).map(([key, label]) => (
            <article key={key}><span>{label}</span><strong>{accounts.data!.counts[key]}</strong></article>
          ))}
        </div>}
        <section className="panel stack">
          <form className="admin-search" onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(search.trim()); accounts.reload(); }}>
            <label>
              <Search size={18} aria-hidden="true" />
              <input name="search" type="search" aria-label="Search accounts" placeholder="Search by name or email…" autoComplete="off" spellCheck={false} value={search} onChange={(e) => setSearch(e.target.value)} maxLength={200} />
            </label>
            <select aria-label="Show accounts" value={state} onChange={(e) => { setState(e.target.value as State); setPage(1); choose([]); }}>{Object.entries(states).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>
            <button type="submit">Search</button>
            <button type="button" className="primary" onClick={() => changeSection("Invitations")}><MailPlus size={18} aria-hidden="true" />Invite teacher</button>
            <button type="button" onClick={() => showImport(true)}><Upload size={18} aria-hidden="true" />Import people</button>
          </form>
          {accounts.error && <p role="alert">{accounts.error} <button onClick={accounts.reload}>Retry</button></p>}
          {!accounts.data && !accounts.error && <p role="status">Loading accounts…</p>}
          {confirmation && <div className="admin-confirm" role="group" aria-label="Confirm account change">
            <p><strong>{actionLabels[confirmation.action]} {confirmation.account.name}?</strong> Existing sessions will be ended.</p>
            <button ref={confirmButton} disabled={busy} className="primary" onClick={() => void perform(async () => {
              await api(`admin/accounts/${confirmation.account.id}`, { action: confirmation.action });
              setNotice("Account access updated."); setConfirmation(undefined); accounts.reload();
            })}>Confirm {actionLabels[confirmation.action].toLowerCase()}</button>
            <button disabled={busy} onClick={() => setConfirmation(undefined)}>Cancel</button>
          </div>}
          {accounts.data && <>
            {chosen.length > 0 && <div className="admin-confirm" role="group" aria-label="Change the selected accounts">
              <p><strong>{chosen.length} selected</strong></p>
              <button className="primary" disabled={busy} onClick={() => changeMany("approve")}>Approve selected</button>
              <button disabled={busy} onClick={() => changeMany("suspend")}>Suspend selected</button>
              <button disabled={busy} onClick={() => choose([])}>Clear</button>
            </div>}
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col"><input type="checkbox" aria-label="Select everyone on this page" checked={accounts.data.accounts.some((a) => a.role !== "admin") && accounts.data.accounts.every((a) => a.role === "admin" || chosen.includes(a.id))} onChange={(e) => choose(e.target.checked ? accounts.data!.accounts.filter((a) => a.role !== "admin").map((a) => a.id) : [])} /></th><th scope="col">Name / email</th><th scope="col">Role</th><th scope="col">Access</th><th scope="col">Actions</th></tr></thead>
                <tbody>{accounts.data.accounts.map((account) => {
                  const actions: Action[] = account.suspended ? ["restore"] : [
                    ...(!account.approved ? ["approve" as const] : []),
                    ...(account.role === "parent" ? [] : [account.role === "student" ? "promote_teacher" as const : "demote_student" as const]), "suspend",
                  ];
                  return <tr key={account.id}>
                    <td data-label="Select">{account.role !== "admin" && <input type="checkbox" aria-label={"Select " + account.name} checked={chosen.includes(account.id)} onChange={(e) => choose(e.target.checked ? [...chosen, account.id] : chosen.filter((id) => id !== account.id))} />}</td>
                    <td data-label="Account"><span className="person"><Avatar email={account.email} name={account.name} /><span><strong>{account.name}</strong><small>{account.email}</small></span></span></td>
                    <td data-label="Role" className="admin-role">{account.role}</td>
                    <td data-label="Access"><Status value={account.suspended ? "Suspended" : account.approved ? "Active" : "Pending"} /></td>
                    <td data-label="Actions"><div className="admin-actions">
                      {account.role === "admin" ? <small>Operator managed</small> : actions.map((action) => (
                        <button key={action} disabled={busy} className={action === "approve" ? "primary" : undefined} onClick={() => accountAction(account, action)} aria-label={`${actionLabels[action]} ${account.name}`}>{actionLabels[action]}</button>
                      ))}
                      {account.role !== "admin" && !account.suspended && <button disabled={busy} onClick={() => issueReset(account)} aria-label={`Create password link for ${account.name}`}><KeyRound aria-hidden="true" />Password link</button>}
                      {account.role === "student" && !account.suspended && <button disabled={busy} onClick={() => showFamily(account)} aria-label={`Parents of ${account.name}`}>Parents</button>}
                      {Boolean(account.twoStep) && <button disabled={busy} onClick={() => accountAction(account, "two_step_off")} aria-label={`Turn off two-step for ${account.name}`}>Turn off two-step</button>}
                      {account.role === "teacher" && <button disabled={busy} onClick={() => handOver(account)} aria-label={`Hand over ${account.name}’s work`}>Hand over work</button>}
                    </div></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
            {!accounts.data.accounts.length && <p className="admin-empty">No accounts match your search.</p>}
            <div className="admin-paging"><small>Page {page} · {accounts.data.total} accounts</small><button disabled={page === 1} onClick={() => { setPage(page - 1); choose([]); }}>Previous</button><button disabled={page * 50 >= accounts.data.total} onClick={() => { setPage(page + 1); choose([]); }}>Next</button></div>
          </>}
        </section>
      </>}
      {section === "Invitations" && <>
        <section className="panel stack">
          <h2>New teacher invitation</h2>
          <p>Links are valid for 72 hours and can be used once. The teacher's account will await your approval after registration.</p>
          <form onSubmit={invite}>
            <label>Institutional email<input name="email" type="email" autoComplete="email" placeholder="teacher@school.edu" spellCheck={false} required maxLength={254} /></label>
            <button className="primary" disabled={busy}><MailPlus size={19} aria-hidden="true" />Create invitation</button>
          </form>
          {link && <div className="admin-link">
            <label>Private invitation link<input name="invitation" readOnly value={link} onFocus={(e) => e.target.select()} /></label>
            <button disabled={busy} onClick={() => void perform(async () => { await navigator.clipboard.writeText(link); setNotice("Invitation link copied."); })}><Copy size={19} aria-hidden="true" />Copy link</button>
            <small>The link is shown once. Send it through your trusted communication channel.</small>
          </div>}
        </section>
        <section className="panel stack">
          <h2>Recent invitations</h2>
          {invitations.error && <p role="alert">{invitations.error} <button onClick={invitations.reload}>Retry</button></p>}
          {!invitations.data && !invitations.error && <p role="status">Loading invitations…</p>}
          {invitations.data && <>
            <div className="table-wrap"><table>
              <thead><tr><th scope="col">Email</th><th scope="col">Status</th><th scope="col">Expires</th><th scope="col">Actions</th></tr></thead>
              <tbody>{invitations.data.map((item) => <tr key={item.id}>
                <td data-label="Email">{item.email}</td><td data-label="Status"><Status value={item.status} /></td><td data-label="Expires">{date(item.expires_at)}</td>
                <td data-label="Actions">{item.status === "Pending" && <button disabled={busy} aria-label={`Revoke invitation for ${item.email}`} onClick={() => {
                  if (!window.confirm(`Revoke the invitation for ${item.email}?`)) return;
                  void perform(async () => {
                    await api(`admin/invitations/${item.id}/revoke`, {}); setLink(""); setNotice("Invitation revoked."); invitations.reload();
                  });
                }}>Revoke</button>}</td>
              </tr>)}</tbody>
            </table></div>
            {!invitations.data.length && <p className="admin-empty">No invitations yet.</p>}
          </>}
        </section>
      </>}
      {section === "Activity log" && <section className="panel stack">
        <h2>Recent account activity</h2>
        {audit.error && <p role="alert">{audit.error} <button onClick={audit.reload}>Retry</button></p>}
        {!audit.data && !audit.error && <p role="status">Loading activity…</p>}
        {audit.data && <>
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Action</th><th scope="col">Account</th><th scope="col">Administrator</th><th scope="col">Time</th></tr></thead>
            <tbody>{audit.data.map((item) => <tr key={item.id}><td data-label="Action">{item.action.replaceAll("_", " ")}</td><td data-label="Account">{item.target_email}</td><td data-label="Administrator">{item.actor}</td><td data-label="Time">{date(item.created_at)}</td></tr>)}</tbody>
          </table></div>
          {!audit.data.length && <p className="admin-empty">No account activity yet.</p>}
        </>}
      </section>}
    </main>
  </div>;
}

export function invitationToken() {
  return new URLSearchParams(window.location.hash.slice(1)).get("teacher-invitation");
}

export function TeacherInvitation({ token, finish }: { token: string; finish: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  function clearInvite() {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }

  return <main className="solo-page">
    <section className="panel stack">
      <Aperture size={44} />
      <h1>{accepted ? "Registration received" : "Join Iris as a teacher"}</h1>
      {accepted ? <>
        <p role="status">Your account is awaiting administration approval. Once approved, sign in using the Teacher option and your new password.</p>
        <button className="primary" onClick={finish}>Return to sign in</button>
      </> : <>
        <p>Enter the email address where your invitation was received.</p>
        <form className="stack" onSubmit={async (event) => {
          event.preventDefault(); setBusy(true); setError("");
          try {
            await api("auth/teacher-invitation", { ...Object.fromEntries(new FormData(event.currentTarget)), token });
            clearInvite(); setAccepted(true);
          } catch (problem) {
            setError(problem instanceof Error ? problem.message : "Registration could not be completed.");
          } finally { setBusy(false); }
        }}>
          <label>Full name<input name="name" required autoComplete="name" maxLength={200} /></label>
          <label>Institutional email<input name="email" type="email" autoComplete="username" spellCheck={false} required maxLength={254} /></label>
          <PasswordField name="password" label="Password" autoComplete="new-password" placeholder="At least 12 characters" />
          {error && <div role="alert">{error}</div>}
          <button className="primary" disabled={busy}>{busy ? "Creating account…" : "Create teacher account"}</button>
          <button type="button" disabled={busy} onClick={() => { clearInvite(); finish(); }}>Return to sign in</button>
        </form>
      </>}
    </section>
  </main>;
}
