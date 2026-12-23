import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api } from "./api";
import { Aperture, PasswordField } from "./ui";
import "./administration.css";

export default function InitialAdminSetup() {
  const [state, setState] = useState<"open" | "unconfigured" | "complete">();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);

  useEffect(() => {
    api("auth/admin-setup").then(
      (result) => setState(result.state),
      (problem) => setError(problem.message),
    );
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("auth/admin-setup", Object.fromEntries(new FormData(event.currentTarget)));
      setCreated(true);
      setState("complete");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Setup could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="solo-page">
    <section className="panel stack">
      <Aperture size={44} />
      <h1>Set up Iris administration</h1>
      {error && <p role="alert" className="admin-message">{error}</p>}
      {created ? <p role="status">Administrator account created. Sign in to continue.</p>
        : state === "complete" ? <p>An administrator already exists. Sign in with that account.</p>
        : state === "unconfigured" ? <>
          <p>Iris has no administrator yet, and the setup key is missing or too short.</p>
          <p>In your deployment settings, set <strong>IRIS_ADMIN_SETUP_KEY</strong> to at least 32 random characters, redeploy, then reload this page.</p>
        </>
        : state === undefined ? !error && <p role="status">Checking setup…</p>
        : <form className="stack" onSubmit={submit}>
          <p>Use the setup key stored in your deployment settings to create the first administrator.</p>
          <label>Full name<input name="name" autoComplete="name" required maxLength={200} /></label>
          <label>Email<input name="email" type="email" autoComplete="username" spellCheck={false} required maxLength={254} /></label>
          <PasswordField name="password" label="Password" autoComplete="new-password" placeholder="At least 12 characters" />
          <label>Setup key<input name="setup_key" type="password" autoComplete="off" spellCheck={false} required minLength={32} maxLength={256} /></label>
          <button className="primary" disabled={busy}>{busy ? "Creating account…" : "Create administrator"}</button>
        </form>}
      <a href="/admin">Go to administrator sign in</a>
    </section>
  </main>;
}
