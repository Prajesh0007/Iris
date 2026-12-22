import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Aperture, ClipboardList, Copy, LogOut, MailPlus, ShieldCheck, Users, Search } from "lucide-react";
import { api, useData, type User } from "./api";
import "./administration.css";

type Account = User & { approved: boolean; suspended: boolean };
type Accounts = { accounts: Account[]; total: number; counts: Record<"total" | "teachers" | "students" | "pending" | "suspended", number> };
type Invitation = { id: string; email: string; status: "Pending" | "Accepted" | "Revoked" | "Expired"; expires_at: string };
type Audit = { id: string; actor: string; target_email: string; action: string; created_at: string };
type Action = "approve" | "suspend" | "restore" | "promote_teacher" | "demote_student";
const actionLabels: Record<Action, string> = { approve: "Approve", suspend: "Suspend", restore: "Restore", promote_teacher: "Make teacher", demote_student: "Make student" };
const sections = { Accounts: Users, Invitations: MailPlus, "Activity log": ClipboardList };
type Section = keyof typeof sections;

function Status({ value }: { value: string }) {
  return <span className={`admin-status status-${value.toLowerCase()}`}>{value}</span>;
}

function date(value: string) {
  const stamp = new Date(value + (value.endsWith("Z") ? "" : "Z"));
  return Number.isNaN(stamp.valueOf()) ? value : stamp.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function Administration({ user, signOut }: { user: User; signOut: () => Promise<void> }) {
  const [section, setSection] = useState<Section>("Accounts");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [link, setLink] = useState("");
  const [confirmation, setConfirmation] = useState<{ account: Account; action: Action }>();
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirmation) confirmButton.current?.focus(); }, [confirmation]);
  const accounts = useData<Accounts>(`admin/accounts?search=${encodeURIComponent(query)}&page=${page}`);
  const invitations = useData<Invitation[]>(section === "Invitations" ? "admin/invitations" : "");
  const audit = useData<Audit[]>(section === "Activity log" ? "admin/audit" : "");

  async function perform(task: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await task(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "Unable to complete the request."); }
    finally { setBusy(false); }
  }

  function changeSection(next: Section) {
    setSection(next); setConfirmation(undefined); setError(""); setNotice(""); setLink("");
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const email = new FormData(form).get("email");
    setLink("");
    void perform(async () => {
      const result = await api<{ token: string }>("admin/invitations", { email });
      const url = new URL("/", window.location.origin);
      url.hash = `teacher-invitation=${result.token}`;
      setLink(url.toString());
      setNotice("Invitation created. Share its private link with the teacher at their verified email address.");
      form.reset(); invitations.reload();
    });
  }

  function accountAction(account: Account, action: Action) {
    setConfirmation({ account, action }); setNotice(""); setError("");
  }

  return <div className="admin-shell">
    <a className="skip-link" href="#admin-main">Skip to main content</a>
    <aside className="admin-sidebar">
      <div className="admin-brand">
        <Aperture size={31} aria-hidden="true" /> Iris<span>Administration</span>
      </div>
      <nav aria-label="Administration sections">
        {(Object.entries(sections) as [Section, typeof Users][]).map(([name, Icon]) => (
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
          <p>{section === "Accounts" ? "Manage student and teacher access to Iris." : section === "Invitations" ? "Invite verified educators to create a teacher account." : "Review the latest account administration actions."}</p>
        </div>
        <ShieldCheck size={40} aria-hidden="true" />
      </header>
      {error && <div role="alert" className="admin-message">{error}</div>}
      {notice && <p role="status" className="admin-message admin-success">{notice}</p>}
      {section === "Accounts" && <>
        {accounts.data && <div className="admin-metrics" aria-label="Account totals">
          {([ ["total", "All accounts"], ["teachers", "Approved teachers"], ["students", "Approved students"], ["pending", "Awaiting approval"], ["suspended", "Suspended"] ] as const).map(([key, label]) => (
            <article key={key}><span>{label}</span><strong>{accounts.data!.counts[key]}</strong></article>
          ))}
        </div>}
        <section className="admin-panel">
          <form className="admin-search" onSubmit={(e) => { e.preventDefault(); setPage(1); setQuery(search.trim()); accounts.reload(); }}>
            <label>
              <Search size={18} aria-hidden="true" />
              <input name="search" type="search" aria-label="Search accounts" placeholder="Search by name or email…" autoComplete="off" spellCheck={false} value={search} onChange={(e) => setSearch(e.target.value)} maxLength={200} />
            </label>
            <button type="submit">Search</button>
            <button type="button" className="admin-primary" onClick={() => changeSection("Invitations")}><MailPlus size={18} aria-hidden="true" />Invite teacher</button>
          </form>
          {accounts.error && <p role="alert">{accounts.error} <button onClick={accounts.reload}>Retry</button></p>}
          {!accounts.data && !accounts.error && <p role="status">Loading accounts…</p>}
          {confirmation && <div className="admin-confirm" role="group" aria-label="Confirm account change">
            <p><strong>{actionLabels[confirmation.action]} {confirmation.account.name}?</strong> Existing sessions will be ended.</p>
            <button ref={confirmButton} disabled={busy} className="admin-primary" onClick={() => void perform(async () => {
              await api(`admin/accounts/${confirmation.account.id}`, { action: confirmation.action });
              setNotice("Account access updated."); setConfirmation(undefined); accounts.reload();
            })}>Confirm {actionLabels[confirmation.action].toLowerCase()}</button>
            <button disabled={busy} onClick={() => setConfirmation(undefined)}>Cancel</button>
          </div>}
          {accounts.data && <>
            <div className="admin-table-wrap">
              <table>
                <thead><tr><th scope="col">Name / email</th><th scope="col">Role</th><th scope="col">Access</th><th scope="col">Actions</th></tr></thead>
                <tbody>{accounts.data.accounts.map((account) => {
                  const actions: Action[] = account.suspended ? ["restore"] : [
                    ...(!account.approved ? ["approve" as const] : []),
                    account.role === "student" ? "promote_teacher" : "demote_student", "suspend",
                  ];
                  return <tr key={account.id}>
                    <td data-label="Account"><strong>{account.name}</strong><small>{account.email}</small></td>
                    <td data-label="Role" className="admin-role">{account.role}</td>
                    <td data-label="Access"><Status value={account.suspended ? "Suspended" : account.approved ? "Active" : "Pending"} /></td>
                    <td data-label="Actions"><div className="admin-actions">
                      {account.role === "admin" ? <small>Operator managed</small> : actions.map((action) => (
                        <button key={action} disabled={busy} className={action === "approve" ? "admin-primary" : undefined} onClick={() => accountAction(account, action)} aria-label={`${actionLabels[action]} ${account.name}`}>{actionLabels[action]}</button>
                      ))}
                    </div></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
            {!accounts.data.accounts.length && <p className="admin-empty">No accounts match your search.</p>}
            <div className="admin-paging"><small>Page {page} · {accounts.data.total} accounts</small><button disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button><button disabled={page * 50 >= accounts.data.total} onClick={() => setPage(page + 1)}>Next</button></div>
          </>}
        </section>
      </>}
      {section === "Invitations" && <>
        <section className="admin-panel admin-invite">
          <h2>New teacher invitation</h2>
          <p>Links are valid for 72 hours and can be used once. The teacher's account will await your approval after registration.</p>
          <form onSubmit={invite}>
            <label>Institutional email<input name="email" type="email" autoComplete="email" placeholder="teacher@school.edu" spellCheck={false} required maxLength={254} /></label>
            <button className="admin-primary" disabled={busy}><MailPlus size={19} aria-hidden="true" />Create invitation</button>
          </form>
          {link && <div className="admin-link">
            <label>Private invitation link<input name="invitation" readOnly value={link} onFocus={(e) => e.target.select()} /></label>
            <button disabled={busy} onClick={() => void perform(async () => { await navigator.clipboard.writeText(link); setNotice("Invitation link copied."); })}><Copy size={19} aria-hidden="true" />Copy link</button>
            <small>The link is shown once. Send it through your trusted communication channel.</small>
          </div>}
        </section>
        <section className="admin-panel">
          <h2>Recent invitations</h2>
          {invitations.error && <p role="alert">{invitations.error} <button onClick={invitations.reload}>Retry</button></p>}
          {!invitations.data && !invitations.error && <p role="status">Loading invitations…</p>}
          {invitations.data && <>
            <div className="admin-table-wrap"><table>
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
      {section === "Activity log" && <section className="admin-panel">
        <h2>Recent account activity</h2>
        {audit.error && <p role="alert">{audit.error} <button onClick={audit.reload}>Retry</button></p>}
        {!audit.data && !audit.error && <p role="status">Loading activity…</p>}
        {audit.data && <>
          <div className="admin-table-wrap"><table>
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

  return <main className="admin-invitation-page">
    <section className="admin-panel">
      <Aperture size={36} aria-hidden="true" />
      <h1>{accepted ? "Registration received" : "Join Iris as a teacher"}</h1>
      {accepted ? <>
        <p role="status">Your account is awaiting administration approval. Once approved, sign in using the Teacher option and your new password.</p>
        <button className="admin-primary" onClick={finish}>Return to sign in</button>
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
          <label>Password<input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={72} placeholder="At least 12 characters" /></label>
          {error && <div role="alert">{error}</div>}
          <button className="admin-primary" disabled={busy}>{busy ? "Creating account…" : "Create teacher account"}</button>
          <button type="button" disabled={busy} onClick={() => { clearInvite(); finish(); }}>Return to sign in</button>
        </form>
      </>}
    </section>
  </main>;
}
