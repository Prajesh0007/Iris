import { PhoneAlerts } from "./PhoneAlerts";
import { PhotoField } from "./photos";
import { useState } from "react";
import { Laptop, Monitor, Moon, Smartphone, Sun } from "lucide-react";
import { api, useData, when, type User, because } from "./api";
import GoogleLogin from "./GoogleLogin";
import { LanguagePicker } from "./language";
import { MyData, TwoStep } from "./Security";
import { Aperture, Loading, PasswordField, useTheme, type Theme } from "./ui";

type Device = { id: string; device: string; createdAt: string | null; current: boolean };
const themes: [Theme, string, typeof Sun][] = [["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "Match device", Monitor]];

export function ChangePassword({ changed }: { changed: () => void }) {
  const [message, say] = useState("");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <section className="panel">
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget, data = new FormData(form);
        say(""); fail("");
        if (data.get("password") !== data.get("repeat")) return fail("The new passwords don’t match.");
        wait(true);
        try {
          await api("auth/password", { current: data.get("current"), password: data.get("password") });
          form.reset();
          say("Password changed. Your other devices have been signed out.");
          changed();
        } catch (problem) { fail(because(problem)); } finally { wait(false); }
      }}>
        <h2>Change password</h2>
        <PasswordField name="current" label="Current password" autoComplete="current-password" minLength={1} />
        <PasswordField name="password" label="New password" autoComplete="new-password" placeholder="At least 12 characters" />
        <PasswordField name="repeat" label="New password again" autoComplete="new-password" />
        {error && <div role="alert">{error}</div>}
        {message && <p role="status" className="success">{message}</p>}
        <button className="primary" disabled={busy}>Change password</button>
      </form>
    </section>
  );
}

export function Devices({ hours = 8 }: { hours?: number }) {
  const { data, error, reload } = useData<Device[]>("auth/sessions");
  const [failure, fail] = useState("");
  const revoke = async (id?: string) => {
    fail("");
    try { await api("auth/sessions/revoke", id ? { id } : {}); reload(); } catch (problem) { fail(because(problem)); }
  };
  return (
    <section className="panel stack">
      <div className="row">
        <h2>Signed-in devices</h2>
        {data && data.length > 1 && <button onClick={() => revoke()}>Sign out all others</button>}
      </div>
      <p>Sessions end by themselves after {hours} hours.</p>
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {!data && !error && <Loading />}
      <ul className="plain-list">
        {data?.map((item) => {
          const Icon = /Android|iPhone|iPad/.test(item.device) ? Smartphone : Laptop;
          return (
            <li key={item.id}>
              <Icon aria-hidden="true" />
              <span><strong>{item.device}</strong><small>{item.createdAt ? "Signed in " + when(item.createdAt) : "Sign-in time not recorded"}</small></span>
              {item.current ? <span className="pill">This device</span> : <button onClick={() => revoke(item.id)} aria-label={"Sign out " + item.device}>Sign out</button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function Account({ user }: { user: User }) {
  const [theme, setTheme] = useTheme();
  const [changes, count] = useState(0);
  return (
    <div className="account-grid">
      <section className="panel stack">
        <h2>{user.name}</h2>
        <p>{user.email}</p>
        <PhotoField email={user.email} name={user.name} />
        <p>Signed in as a {user.role}. Ask an administrator to change your name, email or role.</p>
        <fieldset className="segmented">
          <legend>Appearance</legend>
          {themes.map(([value, name, Icon]) => (
            <label key={value}><input type="radio" name="theme" value={value} checked={theme === value} onChange={(event) => setTheme(value, event.currentTarget)} /><Icon aria-hidden="true" />{name}</label>
          ))}
        </fieldset>
        <LanguagePicker />
        <GoogleLogin role={user.role} link complete={() => {}} />
      </section>
      {user.role !== "admin" && <PhoneAlerts />}
      <ChangePassword changed={() => count(changes + 1)} />
      <TwoStep urge={user.role === "teacher"} />
      <Devices key={changes} />
      <MyData role={user.role} />
    </div>
  );
}

export function resetToken() {
  return new URLSearchParams(window.location.hash.slice(1)).get("password-reset");
}

/** Redeems the private link emailed or sent by an administrator to someone who is locked out. */
export function PasswordReset({ token, finish }: { token: string; finish: () => void }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [done, complete] = useState(false);
  const clear = () => window.history.replaceState(null, "", window.location.pathname);
  return (
    <main className="solo-page">
      <section className="panel stack">
        <Aperture size={44} />
        <h1>{done ? "Password changed" : "Choose a new password"}</h1>
        {done ? <>
          <p role="status">Sign in with your new password. Every device that was signed in has been signed out.</p>
          <button className="primary" onClick={finish}>Go to sign in</button>
        </> : (
          <form className="stack" onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            fail("");
            if (data.get("password") !== data.get("repeat")) return fail("The passwords don’t match.");
            wait(true);
            try {
              await api("auth/reset", { token, email: data.get("email"), password: data.get("password") });
              clear(); complete(true);
            } catch (problem) { fail(because(problem)); } finally { wait(false); }
          }}>
            <p>This link works once, for 24 hours.</p>
            <label>Email address<input name="email" type="email" autoComplete="username" spellCheck={false} required maxLength={254} /></label>
            <PasswordField name="password" label="New password" autoComplete="new-password" placeholder="At least 12 characters" />
            <PasswordField name="repeat" label="New password again" autoComplete="new-password" />
            {error && <div role="alert">{error}</div>}
            <button className="primary" disabled={busy}>Change password</button>
            <button type="button" onClick={() => { clear(); finish(); }}>Return to sign in</button>
          </form>
        )}
      </section>
    </main>
  );
}
