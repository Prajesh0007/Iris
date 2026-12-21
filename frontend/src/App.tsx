import { lazy, Suspense, useState, useEffect } from "react";
import {
  Aperture,
  ArrowRight,
  ArrowUpRight,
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
} from "lucide-react";
import { api, User } from "./api";
import { RadialGlowButton } from "./vendor/vengeance/RadialGlowButton";
import GoogleLogin from "./GoogleLogin";
import { LandingHero, WorkspaceGuide } from "./Landing";
import "./experience.css";
import { Catalog, Results } from "./Assessments";
const Campus = lazy(() => import("./Campus"));
const pages = {
  Exams: LayoutGrid,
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
function Brand() {
  return (
    <div className="brand">
      <Aperture size={32} strokeWidth={2.25} />
      Iris
    </div>
  );
}
function Auth({ done }: { done: (u: User) => void }) {
  const [role, choose] = useState<User["role"]>("student"),
    [create, signup] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [show, reveal] = useState(false);
  return (
    <main className="access">
      <LandingHero brand={<Brand />} />
      <section className="login">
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
          <RadialGlowButton type="submit" className="primary" disabled={busy}>
            {busy ? "Please wait…" : create ? "Create account" : "Sign in"}
            <ArrowRight />
          </RadialGlowButton>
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
function notifyTabs() {
  // Only share a change signal. Session credentials remain in the HttpOnly cookie.
  localStorage.setItem("iris-session-change", String(Date.now()));
}
export default function App() {
  const [user, set] = useState<User | null>(),
    [page, go] = useState<Page>("Exams"),
    [locked, lock] = useState(false),
    [error, message] = useState("");
  const [connections, showConnections] = useState(false);
  useEffect(() => {
    let active = true;
    const reset = () => {
      active = false;
      message("");
      set(null);
      go("Exams");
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
    api("auth/me").then(
      (r) => {
        if (active) set(r.user);
      },
      () => {
        if (active) reset();
      },
    );
    return () => {
      active = false;
      window.removeEventListener("signed-out", reset);
      window.removeEventListener("storage", onChange);
      window.removeEventListener("pageshow", onRestore);
    };
  }, []);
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
  const teacher = user.role === "teacher";
  return (
    <div className={"workspace " + (locked ? "focus" : "")}>
      {!locked && (
        <aside>
          <Brand />
          <nav>
            {Object.entries(pages).map(([p, Icon]) => (
              <button
                key={p}
                aria-current={page === p ? "page" : undefined}
                onClick={() => go(p as Page)}
              >
                <Icon />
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
      <main className="content">
        <div className="inner">
          {error && <div role="alert">{error}</div>}
          {!locked && (
            <header>
              <div className="kicker">
                {teacher ? "Teacher" : "Student"} workspace <ArrowUpRight />
              </div>
              <h1>{page}</h1>
            </header>
          )}
          <Suspense fallback={<p>Loading…</p>}>
            <div className="view-surface" key={page}>
              {page === "Exams" || page === "Interviews" ? (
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
                <Campus key={page} page={page} teacher={teacher} />
              )}
            </div>
          </Suspense>
        </div>
      </main>
    </div>
  );
}
