import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Aperture } from "lucide-react";
import { api } from "./api";
import "./administration.css";

export default function InitialAdminSetup() {
  const [available, setAvailable] = useState<boolean>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);

  useEffect(() => {
    api<{ available: boolean }>("auth/admin-setup").then(
      (result) => setAvailable(result.available),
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
      setAvailable(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Setup could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="admin-invitation-page">
    <section className="admin-panel">
      <Aperture size={36} aria-hidden="true" />
      <h1>Set up Iris administration</h1>
      {error && <p role="alert" className="admin-message">{error}</p>}
      {created ? <p role="status">Administrator account created. Sign in to continue.</p>
        : available === false ? <p>Initial setup is closed. Sign in with your administrator account.</p>
        : available === undefined ? <p role="status">Checking setup…</p>
        : <form className="stack" onSubmit={submit}>
          <p>Use the setup key stored in your deployment settings to create the first administrator.</p>
          <label>Full name<input name="name" autoComplete="name" required maxLength={200} /></label>
          <label>Email<input name="email" type="email" autoComplete="username" spellCheck={false} required maxLength={254} /></label>
          <label>Password<input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={72} /></label>
          <label>Setup key<input name="setup_key" type="password" autoComplete="off" spellCheck={false} required minLength={32} maxLength={256} /></label>
          <button className="admin-primary" disabled={busy}>{busy ? "Creating account…" : "Create administrator"}</button>
        </form>}
      <a href="/admin">Go to administrator sign in</a>
    </section>
  </main>;
}
