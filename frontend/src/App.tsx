import { lazy, Suspense, useState, useEffect } from "react";
import {
  Aperture,
  ArrowRight,
  FileText,
  BookOpen,
  CalendarDays,
  ClipboardList,
  GraduationCap,
  LayoutGrid,
  LogOut,
  MessagesSquare,
  PanelTop,
  Users,
  Eye,
  EyeOff,
  CheckCheck,
  ShieldCheck,
} from "lucide-react";
import { api, ApiError, User } from "./api";
import GoogleLogin from "./GoogleLogin";
import { LandingHero, WorkspaceGuide } from "./Landing";
import "./experience.css";
import Dashboard from "./Dashboard";
import WorkspaceMotion from "./WorkspaceMotion";
import { Catalog, Results } from "./Assessments";
import Administration, { invitationToken, TeacherInvitation } from "./Administration";
import InitialAdminSetup from "./InitialAdminSetup";
const Campus = lazy(() => import("./Campus"));
const IrisScene = lazy(() => import("./IrisScene"));
const pages = {
  Overview: LayoutGrid,
  Exams: FileText,
  Interviews: MessagesSquare,
  Results: CheckCheck,
  Assignments: ClipboardList,
  Library: BookOpen,
  Calendar: CalendarDays,
  Notices: PanelTop,
  Classes: Users,
  Attendance: GraduationCap,
};
type Page = keyof typeof pages;
const pageContext: Record<Page, string> = {
  Overview: "Your assessments, upcoming work and progress.",
  Exams: "Timed assessments and question-based practice.",
  Interviews: "Teacher-created interview prompts and feedback.",
  Results: "Submitted assessments, scores and feedback.",
  Assignments: "Coursework, submission files and deadlines.",
  Library: "Learning materials shared with your class.",
  Calendar: "Upcoming academic events and dates.",
  Notices: "Announcements from your institution.",
  Classes: "Class membership and student groups.",
  Attendance: "Class attendance and session records.",
};
function Brand() {
  return (
    <div className="brand">
      <Aperture size={32} strokeWidth={2.25} />
      Iris
    </div>
  );
}
function Auth({ done }: { done: (u: User) => void }) {
  const [role, choose] = useState<User["role"]>(window.location.pathname.startsWith("/admin") ? "admin" : "student"),
    [create, signup] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [show, reveal] = useState(false),
    [invite, setInvite] = useState(invitationToken);
  if (invite) return <TeacherInvitation token={invite} finish={() => { setInvite(null); choose("teacher"); }} />;
  return (
    <main className="access">
      <a className="skip-link" href="#sign-in">Skip to sign in</a>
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
              if (result.pending) {
                signup(false);
                setError(
                  "Registration received. Ask your administrator to approve your account before signing in.",
                );
                return;
              }
              done(result.user);
            } catch (e) {
              setError(e.message);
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
              {(["student", "teacher", "admin"] as const).map((r) => (
                <button
                  type="button"
                  key={r}
                  aria-pressed={role === r}
                  onClick={() => {
                    choose(r);
                    setError("");
                  }}
                >
                  {r === "student" ? <GraduationCap /> : r === "teacher" ? <BookOpen /> : <ShieldCheck />}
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
              placeholder="you@school.edu"
              required
            />
          </label>
          <label>
            Password
            <div className="password">
              <input
                type={show ? "text" : "password"}
                name="password"
                autoComplete={create ? "new-password" : "current-password"}
                placeholder={
                  create ? "At least 12 characters" : "Enter your password"
                }
                required
                minLength={create ? 12 : 1}
              />
              <button
                type="button"
                aria-label={show ? "Hide password" : "Show password"}
                onClick={() => reveal(!show)}
              >
                {show ? <EyeOff /> : <Eye />}
              </button>
            </div>
          </label>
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
            <small>{role === "teacher" ? "Teacher access is granted by your administrator." : "Administrator access is created by the Iris operator."}</small>
          )}
        </form>
        {!create && role !== "admin" && (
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
function notifyTabs() {
  // Only share a change signal. Session credentials remain in the HttpOnly cookie.
  try {
    localStorage.setItem("iris-session-change", String(Date.now()));
  } catch {
    // Storage restrictions should not interrupt sign-in or sign-out.
  }
}
export default function App() {
  const [user, set] = useState<User | null>(),
    [page, go] = useState<Page>("Overview"),
    [locked, lock] = useState(false),
    [error, message] = useState("");
  const [connections, showConnections] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [sessionCheck, retrySession] = useState(0);
  useEffect(() => {
    let active = true;
    const reset = () => {
      active = false;
      message("");
      setSessionError("");
      set(null);
      go("Overview");
      lock(false);
      showConnections(false);
    };
    window.addEventListener("signed-out", reset);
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
      window.removeEventListener("signed-out", reset);
      window.removeEventListener("storage", onChange);
      window.removeEventListener("pageshow", onRestore);
    };
  }, [sessionCheck]);
  if (window.location.pathname === "/admin/setup") return <InitialAdminSetup />;
  if (user === undefined && sessionError)
    return (
      <main className="center stack">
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
  if (user === undefined) return <div className="center">Opening Iris…</div>;
  if (!user)
    return (
      <Auth
        done={(account) => {
          set(account);
          notifyTabs();
        }}
      />
    );
  const signOut = async () => {
    await api("auth/logout", {});
    window.dispatchEvent(new Event("signed-out"));
    notifyTabs();
  };
  if (invitationToken()) return <main className="center stack"><h1>Teacher invitation</h1><p>Sign out of your current account before accepting this invitation.</p>{error && <p role="alert">{error}</p>}<button onClick={() => signOut().catch((problem) => message(problem.message))}>Sign out and continue</button></main>;
  if (user.role === "admin") return <Administration user={user} signOut={signOut} />;
  const teacher = user.role === "teacher";
  const PageIcon = pages[page];
  return (
    <div className={"workspace " + (locked ? "focus" : "")}>
      {!locked && <a className="skip-link" href="#workspace-main">Skip to main content</a>}
      {!locked && (
        <aside>
          <Brand />
          <nav aria-label="Workspace sections">
            {Object.entries(pages).map(([p, Icon]) => (
              <button
                key={p}
                aria-current={page === p ? "page" : undefined}
                onClick={() => go(p as Page)}
              >
                <span className="dock-icon" aria-hidden="true"><Icon /></span>
                {p}
              </button>
            ))}
          </nav>
          <div className="connections">
            <button
              type="button"
              aria-expanded={connections}
              onClick={() => showConnections(!connections)}
            >
              Account connections
            </button>
            {connections && (
              <GoogleLogin role={user.role} link complete={() => {}} />
            )}
          </div>
          <div className="account">
            <b>{user.name[0].toUpperCase()}</b>
            <div>
              <strong>{user.name}</strong>
              <small>{user.role}</small>
            </div>
            <button
              title="Sign out"
              aria-label="Sign out"
              onClick={async () => {
                try {
                  await api("auth/logout", {});
                  window.dispatchEvent(new Event("signed-out"));
                  notifyTabs();
                } catch (e) {
                  message(e.message);
                }
              }}
            >
              <LogOut />
            </button>
          </div>
        </aside>
      )}
      <main className="content" id="workspace-main" tabIndex={-1}>
        <div className="inner">
          {error && <div role="alert">{error}</div>}
          {!locked && (
            <header className={page === "Overview" ? "overview-heading" : "module-heading"}>
              <div>
                <div className="kicker">{teacher ? "Teacher" : "Student"} workspace</div>
                <h1>{page}</h1>
                <p className="page-context">{pageContext[page]}</p>
              </div>
              {page === "Overview" ? (
                <div className="page-icon" aria-hidden="true"><PageIcon size={30} strokeWidth={1.8} /></div>
              ) : (
                <div className="module-art">
                  <Suspense fallback={<div className="page-icon"><PageIcon size={30} /></div>}>
                    <IrisScene section={page} />
                  </Suspense>
                </div>
              )}
            </header>
          )}
          <Suspense fallback={<p>Loading…</p>}>
            <WorkspaceMotion key={page} enabled={!locked}>
              {page === "Overview" ? (
                <Dashboard user={user} go={go} />
              ) : page === "Exams" || page === "Interviews" ? (
                <Catalog
                  key={page}
                  kind={page === "Exams" ? "exam" : "interview"}
                  teacher={teacher}
                  lock={lock}
                  results={() => {
                    lock(false);
                    go("Results");
                  }}
                />
              ) : page === "Results" ? (
                <Results teacher={teacher} />
              ) : (
                <div className="campus-surface">
                  <Campus key={page} page={page} teacher={teacher} />
                </div>
              )}
            </WorkspaceMotion>
          </Suspense>
        </div>
      </main>
    </div>
  );
}
