import { LanguagePicker, t } from "./language";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowRight, BookOpen, GraduationCap, LogOut, Menu, Search, X } from "lucide-react";
import { api, ApiError, useData, type User, because } from "./api";
import GoogleLogin from "./GoogleLogin";
import { LandingHero, WorkspaceGuide } from "./Landing";
import Account, { PasswordReset, resetToken } from "./Account";
import Administration, { invitationToken, TeacherInvitation } from "./Administration";
import { Catalog, Results } from "./Assessments";
import { CheckedIn, checkInCode } from "./Activities";
import Dashboard from "./Dashboard";
import Family, { FamilyInvitation, familyToken } from "./Family";
import InitialAdminSetup from "./InitialAdminSetup";
import NotificationCentre, { NotificationBell, useInbox } from "./Notifications";
import { address, groups, pageFromAddress, pages, primary, type Page } from "./pages";
import { turnOffAlerts } from "./PhoneAlerts";
import { Avatar, PhotoProvider } from "./photos";
import Scene from "./Scene";
import { Aperture, Loading, Modal, PasswordField } from "./ui";
import "./experience.css";
import "./studio.css";
const Campus = lazy(() => import("./Campus"));
const Notebook = lazy(() => import("./Notebook"));

function Brand() {
  return <div className="brand"><Aperture size={34} />Iris</div>;
}
/** Moves focus without touching the address, which the page router owns. */
function SkipLink({ to, children }: { to: string; children: ReactNode }) {
  return <a className="skip-link" href={"#" + to} onClick={(event) => {
    event.preventDefault();
    const target = document.getElementById(to);
    target?.focus();
    target?.scrollIntoView();
  }}>{children}</a>;
}
function Auth({ done }: { done: (u: User) => void }) {
  const [role, choose] = useState<"student" | "teacher">("student"),
    [create, signup] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [invite, setInvite] = useState(invitationToken);
  const [reset, setReset] = useState(resetToken);
  const [sentTo, setSentTo] = useState("");
  const [family, setFamily] = useState(familyToken);
  const [codeNeeded, askCode] = useState(false);
  const { data: config } = useData<{ email: boolean }>("config");
  if (reset) return <PasswordReset token={reset} finish={() => setReset(null)} />;
  if (family) return <FamilyInvitation token={family} done={done} cancel={() => setFamily(null)} />;
  if (invite) return <TeacherInvitation token={invite} finish={() => { setInvite(null); choose("teacher"); }} />;
  return (
    <main className="access">
      <SkipLink to="sign-in">Skip to sign in</SkipLink>
      <LandingHero brand={<Brand />} />
      <section className="login" id="sign-in" tabIndex={-1}>
        <Brand />
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const data = Object.fromEntries(new FormData(e.currentTarget));
              const result = await api(
                "auth/" + (create ? "register" : "login"),
                { ...data, role },
              );
              if (result.codeNeeded) return askCode(true);
              if (result.pending) {
                signup(false);
                setError(
                  "Registration received. Ask your administrator to approve your account before signing in.",
                );
                return;
              }
              done(result.user);
            } catch (e) {
              setError(because(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div>
            <h1>{create ? "Create an account" : "Welcome back"}</h1>
            <p>
              {create
                ? "Register as a student to get started."
                : "Sign in to your Iris workspace."}
            </p>
          </div>
          {!create && (
            <div className="switch">
              {(["student", "teacher"] as const).map((r) => (
                <button
                  type="button"
                  key={r}
                  aria-pressed={role === r}
                  onClick={() => {
                    choose(r);
                    setError("");
                  }}
                >
                  {r === "student" ? <GraduationCap /> : <BookOpen />}
                  {r}
                </button>
              ))}
            </div>
          )}
          {create && (
            <label>
              Full name
              <input name="name" required maxLength={200} autoComplete="name" />
            </label>
          )}
          <label>
            Email address
            <input
              name="email"
              type="email"
              autoComplete="username"
              spellCheck={false}
              required
            />
          </label>
          <PasswordField
            key={String(create)}
            name="password"
            label="Password"
            autoComplete={create ? "new-password" : "current-password"}
            minLength={create ? 12 : 1}
            placeholder={create ? "At least 12 characters" : undefined}
          />
          {codeNeeded && !create && <CodeField />}
          {error && <div role="alert">{error}</div>}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Please wait…" : create ? "Create account" : "Sign in"}
            <ArrowRight />
          </button>
          {role === "student" ? (
            <button
              className="link"
              type="button"
              onClick={() => {
                signup(!create);
                setError("");
              }}
            >
              {create
                ? "Already registered? Sign in"
                : "New to Iris? Create a student account"}
            </button>
          ) : (
            <small>Teacher access is granted by your administrator.</small>
          )}
          {!create && (
            <details className="forgot">
              <summary>Forgot your password?</summary>
              {config?.email ? <>
                <p role="status">{sentTo ? `If ${sentTo} has an Iris account, a link is on its way. It works once, for 24 hours. If nothing arrives, check your spam folder or ask your administrator.` : "Type your email address above and Iris will send you a link to choose a new password."}</p>
                <button type="button" disabled={busy} onClick={async (event) => {
                  const field = event.currentTarget.form!.elements.namedItem("email") as HTMLInputElement;
                  if (!field.reportValidity()) return;
                  setBusy(true); setError("");
                  try { await api("auth/forgot", { email: field.value }); setSentTo(field.value); }
                  catch (problem) { setError(because(problem)); }
                  finally { setBusy(false); }
                }}>Email me a link</button>
              </> : <p>Ask your Iris administrator for a password link. It lets you choose a new password and works once.</p>}
            </details>
          )}
        </form>
        {!create && (
          <GoogleLogin
            key={role}
            role={role}
            complete={(result) => {
              if (result.pending)
                setError(
                  "Ask your administrator to approve your account before signing in.",
                );
              else if (result.user) done(result.user);
            }}
          />
        )}
      </section>
      <WorkspaceGuide />
    </main>
  );
}
/** Shown once the password was right and the account also asks for a code. */
function CodeField() {
  return <label>Code from your authenticator app<input name="code" autoComplete="one-time-code" autoFocus required minLength={6} maxLength={12} /><small>You can also use one of your backup codes.</small></label>;
}
function AdminAuth({ done }: { done: (u: User) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [codeNeeded, askCode] = useState(false);
  return (
    <main className="solo-page">
      <section className="panel stack">
        <Aperture size={44} />
        <h1>Administrator sign in</h1>
        <p>Student and teacher accounts can’t sign in here.</p>
        <form className="stack" onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            const data = Object.fromEntries(new FormData(event.currentTarget));
            const result = await api<{ user: User; codeNeeded?: boolean }>("auth/login", { ...data, role: "admin" });
            if (result.codeNeeded) askCode(true);
            else done(result.user);
          } catch (problem) {
            setError(because(problem));
          } finally {
            setBusy(false);
          }
        }}>
          <label>Email address<input name="email" type="email" autoComplete="username" spellCheck={false} required /></label>
          <PasswordField name="password" label="Password" autoComplete="current-password" minLength={1} />
          {codeNeeded && <CodeField />}
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in as administrator"}</button>
        </form>
        <a href="/admin/setup">Set up the first administrator</a>
        <a href="/">Go to student and teacher sign in</a>
      </section>
    </main>
  );
}
function notifyTabs() {
  // Only share a change signal. Session credentials remain in the HttpOnly cookie.
  try {
    localStorage.setItem("iris-session-change", String(Date.now()));
  } catch {
    // Storage restrictions should not interrupt sign-in or sign-out.
  }
}

function QuickFind({ go, close, teacher }: { go: (page: Page) => void; close: () => void; teacher: boolean }) {
  const [query, search] = useState("");
  const exams = useData("exams"), tasks = useData("tasks"), notes = useData("notes");
  const term = query.trim().toLowerCase();
  const places = (Object.keys(pages) as Page[]).map((page) => ({ title: page as string, kind: "Page", page }));
  const records = [
    ...(exams.data ?? []).map((e) => ({ title: e.title, kind: e.kind === "exam" ? "Exam" : "Interview", page: (e.kind === "exam" ? "Exams" : "Interviews") as Page })),
    ...(tasks.data ?? []).map((t) => ({ title: t.title, kind: "Assignment", page: "Assignments" as Page })),
    ...(notes.data ?? []).map((n) => ({ title: n.title, kind: "Resource", page: "Library" as Page })),
  ];
  const found = (term ? [...places, ...records].filter((item) => (item.title + " " + item.kind).toLowerCase().includes(term)) : places).slice(0, 9);
  return (
    <Modal title="Find in Iris" close={close} className="quick-find">
      <form className="stack" onSubmit={(event) => { event.preventDefault(); if (found[0]) go(found[0].page); }}>
        <label className="search"><Search aria-hidden="true" /><input autoFocus type="search" aria-label="Find a page, assessment or resource" placeholder={teacher ? "Find a page, paper or resource" : "Find a page, exam or resource"} value={query} onChange={(event) => search(event.target.value)} /></label>
        <ul className="plain-list">
          {found.map((item, i) => <li key={i}><button type="button" onClick={() => go(item.page)}><span>{item.title}</span><small>{item.kind}</small></button></li>)}
        </ul>
        {!found.length && <p>Nothing matches “{query}”.</p>}
      </form>
    </Modal>
  );
}
export default function App() {
  const [user, set] = useState<User | null>(),
    [page, setPage] = useState<Page>(pageFromAddress),
    [locked, lock] = useState(false),
    [error, message] = useState("");
  const [menu, showMenu] = useState(false);
  const [finding, find] = useState(false);
  const [visit, setVisit] = useState(0);
  const [scanned, scan] = useState(checkInCode);
  const held = useRef(false);
  held.current = locked;
  const [sessionError, setSessionError] = useState("");
  const [sessionCheck, retrySession] = useState(0);
  useEffect(() => {
    let active = true;
    const reset = () => {
      active = false;
      message("");
      setSessionError("");
      set(null);
      lock(false);
      showMenu(false);
      find(false);
    };
    const signedOut = () => {
      reset();
      setPage("Overview");
      // Keep invitation and password links, which also live in the address.
      if (window.location.hash.startsWith("#/")) window.history.replaceState(null, "", window.location.pathname);
    };
    window.addEventListener("signed-out", signedOut);
    function onChange(event: StorageEvent) {
      if (event.key === "iris-session-change") reset();
    }
    function onRestore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("storage", onChange);
    window.addEventListener("pageshow", onRestore);
    api<{ user: User }>(
      "auth/me",
      undefined,
      "GET",
      AbortSignal.timeout(10000),
    ).then(
      (r) => {
        if (active) set(r.user);
      },
      (error: Error) => {
        if (!active) return;
        if (error instanceof ApiError && error.status === 401) reset();
        else setSessionError(error.message);
      },
    );
    return () => {
      active = false;
      window.removeEventListener("signed-out", signedOut);
      window.removeEventListener("storage", onChange);
      window.removeEventListener("pageshow", onRestore);
    };
  }, [sessionCheck]);
  const academic = user?.role === "student" || user?.role === "teacher";
  const inbox = useInbox(academic && !locked);
  useEffect(() => {
    function follow() {
      const { hash } = window.location;
      // Skip links use plain fragments. No fragment is the page shown after signing in.
      if (hash && !hash.startsWith("#/")) return;
      // Browser Back must not drop someone out of a running exam or an open editor.
      if (held.current) window.history.pushState(null, "", address(pageRef.current));
      else setPage(pageFromAddress(hash));
    }
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !held.current) {
        event.preventDefault();
        find(true);
      }
    }
    window.addEventListener("hashchange", follow);
    window.addEventListener("keydown", shortcut);
    return () => {
      window.removeEventListener("hashchange", follow);
      window.removeEventListener("keydown", shortcut);
    };
  }, []);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const chosen = nav.current?.querySelector<HTMLElement>("[aria-current=page]");
    nav.current?.style.setProperty("--marker-top", (chosen?.offsetTop ?? 0) + "px");
    nav.current?.style.setProperty("--marker-height", (chosen?.offsetHeight ?? 0) + "px");
  }, [page, user, locked]);
  const pageRef = useRef(page);
  pageRef.current = page;
  useEffect(() => {
    document.title = academic ? t(page) + " | Iris" : "Iris";
  }, [page, academic]);
  if (window.location.pathname === "/admin/setup") return <><InitialAdminSetup /><LanguagePicker corner /></>;
  if (user === undefined && sessionError)
    return (
      <main className="center stack">
        <Aperture size={64} open={0.12} />
        <h1>Couldn’t check your session</h1>
        <p role="alert">{sessionError}</p>
        <button
          onClick={() => {
            setSessionError("");
            retrySession((check) => check + 1);
          }}
        >
          Retry connection
        </button>
      </main>
    );
  if (user === undefined) return <div className="center"><Loading>Opening Iris…</Loading></div>;
  if (!user)
    return (
      <>{window.location.pathname === "/admin" ? <AdminAuth
        done={(account) => {
          set(account);
          notifyTabs();
        }}
      /> : <Auth
        done={(account) => {
          set(account);
          notifyTabs();
        }}
      />}<LanguagePicker corner /></>
    );
  const signOut = async () => {
    // Before the session ends, because removing this device needs it.
    await turnOffAlerts().catch(() => {});
    await api("auth/logout", {});
    window.dispatchEvent(new Event("signed-out"));
    notifyTabs();
  };
  if (invitationToken() || resetToken() || familyToken()) return <main className="center stack"><h1>{resetToken() ? "Password link" : familyToken() ? "Parent invitation" : "Teacher invitation"}</h1><p>Sign out of your current account before using this link.</p>{error && <p role="alert">{error}</p>}<button onClick={() => signOut().catch((problem) => message(problem.message))}>Sign out and continue</button></main>;
  if (window.location.pathname === "/admin" && user.role !== "admin") return <main className="solo-page"><section className="panel stack"><h1>Administrator sign in</h1><p>You are signed in as a {user.role}. Sign out to use an administrator account.</p><button onClick={() => signOut().catch((problem) => message(problem.message))}>Sign out</button><a href="/">Return to Iris</a></section></main>;
  if (user.role === "admin") return window.location.pathname === "/admin" ? <PhotoProvider><Administration user={user} signOut={signOut} /></PhotoProvider> : <main className="solo-page"><section className="panel stack"><h1>Iris administration</h1><p>Your administrator workspace is at its own address.</p><a href="/admin">Open administration</a></section></main>;
  if (user.role === "parent") return <Family user={user} signOut={signOut} />;
  const teacher = user.role === "teacher";
  function go(next: Page) {
    showMenu(false);
    find(false);
    setPage(next);
    setVisit((count) => count + 1);
    if (window.location.hash !== address(next)) window.history.pushState(null, "", address(next));
    window.scrollTo({ top: 0 });
  }
  const { about, teacher: aboutForTeachers } = pages[page];
  return (
    <PhotoProvider>
    <div className={"workspace" + (locked ? " focus" : "")}>
      {!locked && <SkipLink to="workspace-main">Skip to main content</SkipLink>}
      {!locked && (
        <aside className={menu ? "menu-open" : ""}>
          <Brand />
          <nav aria-label="Workspace sections" ref={nav}>
            {groups.map((group) => (
              <div className="nav-group" key={group.name} role="group" aria-label={group.name}>
                <span className="nav-title" aria-hidden="true">{group.name}</span>
                {group.pages.map((p) => {
                  const { Icon } = pages[p];
                  return (
                    <button key={p} className={primary.includes(p) ? "nav-primary" : undefined} aria-current={page === p ? "page" : undefined} onClick={() => go(p)}>
                      <Icon aria-hidden="true" />{p}
                    </button>
                  );
                })}
              </div>
            ))}
            <button className="nav-more" aria-expanded={menu} onClick={() => showMenu(!menu)}>{menu ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}{menu ? "Close" : "More"}</button>
          </nav>
          <div className="account">
            <button className="account-link" aria-label={`Account, ${user.name}`} aria-current={page === "Account" ? "page" : undefined} onClick={() => go("Account")}>
              <Avatar email={user.email} name={user.name} />
              <span><strong>{user.name}</strong><small>{user.role}</small></span>
            </button>
            <button className="icon-button" title="Sign out" aria-label="Sign out" onClick={() => signOut().catch((problem) => message(problem.message))}><LogOut aria-hidden="true" /></button>
          </div>
        </aside>
      )}
      <main className="content" id="workspace-main" tabIndex={-1}>
        <div className="inner">
          {error && <div role="alert">{error}</div>}
          {!locked && (
            <header className={page === "Overview" ? "page-heading overview-heading" : "page-heading"}>
              <div>
                <h1>{page}</h1>
                <p>{(teacher && aboutForTeachers) || about}</p>
              </div>
              {page !== "Overview" && <div className="page-object"><Scene section={page} /></div>}
              <div className="page-tools">
                <button className="icon-button" aria-label="Find in Iris" title="Find in Iris (Ctrl K)" onClick={() => find(true)}><Search aria-hidden="true" /></button>
                <NotificationBell controls={inbox} go={go} />
              </div>
            </header>
          )}
          <Suspense fallback={<Loading />}>
            <div key={page + visit} className={locked ? "view-surface" : "view-surface is-entering"}>
              {page === "Overview" ? <Dashboard user={user} go={go} />
                : page === "Exams" || page === "Interviews" ? <Catalog kind={page === "Exams" ? "exam" : "interview"} teacher={teacher} lock={lock} results={() => { lock(false); go("Results"); }} />
                : page === "Results" ? <Results teacher={teacher} />
                : page === "Notebook" ? <Notebook />
                : page === "Notifications" ? <NotificationCentre controls={inbox} go={go} />
                : page === "Account" ? <Account user={user} />
                : <Campus page={page} teacher={teacher} />}
            </div>
          </Suspense>
        </div>
      </main>
      {scanned && user.role === "student" && <CheckedIn code={scanned} close={() => scan(null)} />}
      {finding && !locked && <QuickFind go={go} close={() => find(false)} teacher={teacher} />}
    </div>
    </PhotoProvider>
  );
}
