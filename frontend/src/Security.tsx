import { useState } from "react";
import type { ReactNode } from "react";
import { Download, ShieldCheck, UserX } from "lucide-react";
import { api, because, download, useData, when } from "./api";
import { useFeatures } from "./features";
import { Qr } from "./Qr";
import { Modal, PasswordField } from "./ui";

/** Codes from an authenticator app, asked for after the password. */
export function TwoStep({ urge, changed }: { urge?: boolean; changed?: () => void }) {
  const { data, reload } = useData<{ on: boolean; backupCodes: number; required?: boolean }>("auth/two-step");
  const [step, go] = useState<"" | "password" | "scan" | "codes" | "off">("");
  const [setup, set] = useState({ secret: "", address: "" });
  const [codes, keep] = useState<string[]>([]);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const close = () => { go(""); fail(""); set({ secret: "", address: "" }); keep([]); };
  const form = (submit: (f: FormData) => Promise<void>, children: ReactNode, action: string) => (
    <form className="stack" onSubmit={async (event) => {
      event.preventDefault();
      wait(true); fail("");
      try { await submit(new FormData(event.currentTarget)); } catch (problem) { fail(because(problem)); } finally { wait(false); }
    }}>
      {children}
      {error && <div role="alert">{error}</div>}
      <div className="row"><button type="button" disabled={busy} onClick={close}>Cancel</button><button className="primary" disabled={busy}>{action}</button></div>
    </form>
  );
  if (!data) return null;
  return (
    <section className="panel stack">
      <div className="row"><h2>Two-step sign-in</h2><span className={"pill" + (data.on ? " good" : "")}>{data.on ? "On" : "Off"}</span></div>
      <p>{data.on ? "Iris asks for a code from your phone after your password." : "Even someone who knows your password can’t get in without your phone."}{!data.on && urge && <strong>{data.required ? " Administrators must turn this on before they can open anything else." : " Recommended for your account, because you can see other people’s records."}</strong>}</p>
      {data.on && data.backupCodes < 3 && <p className="notice-line warn">You have {data.backupCodes} backup codes left. Turn two-step sign-in off and on again to get new ones.</p>}
      <div><button className={data.on ? "" : "primary"} onClick={() => go(data.on ? "off" : "password")}><ShieldCheck aria-hidden="true" />{data.on ? "Turn off two-step sign-in" : "Turn on two-step sign-in"}</button></div>
      {step && (
        <Modal title="Two-step sign-in" busy={busy || step === "codes"} close={close}>
          {step === "password" && form(async (f) => { set(await api("auth/two-step/start", { password: f.get("password") })); go("scan"); }, <>
            <h2>Turn on two-step sign-in</h2>
            <p>You need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or 2FAS.</p>
            <PasswordField key="password" name="password" label="Your password" autoComplete="current-password" minLength={1} />
          </>, "Continue")}
          {step === "scan" && form(async (f) => { keep((await api("auth/two-step/confirm", { code: f.get("code") })).backupCodes); go("codes"); reload(); changed?.(); }, <>
            <h2>Scan this with your app</h2>
            <Qr text={setup.address} label="Code for your authenticator app" />
            <details><summary>I can’t scan it</summary><p>Type this key into the app: <code className="setup-key">{setup.secret.match(/.{4}/g)?.join(" ")}</code></p></details>
            <label key="code">Code from the app<input name="code" inputMode="numeric" autoComplete="one-time-code" required minLength={6} maxLength={8} autoFocus /></label>
          </>, "Turn on")}
          {step === "codes" && <>
            <h2>Save your backup codes</h2>
            <p>If you lose your phone, each of these signs you in once. They are shown only now, so write them down or save them somewhere safe.</p>
            <ul className="backup-codes">{codes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
            <div className="row">
              <a className="button" href={"data:text/plain;charset=utf-8," + encodeURIComponent("Iris backup codes. Each works once.\n\n" + codes.join("\n"))} download="iris-backup-codes.txt"><Download aria-hidden="true" />Save as a file</a>
              <button className="primary" onClick={close}>I’ve saved them</button>
            </div>
          </>}
          {step === "off" && form(async (f) => { await api("auth/two-step/off", { password: f.get("password"), code: f.get("code") }); close(); reload(); changed?.(); }, <>
            <h2>Turn off two-step sign-in</h2>
            <PasswordField name="password" label="Your password" autoComplete="current-password" minLength={1} />
            <label>Code from the app, or a backup code<input name="code" autoComplete="one-time-code" required minLength={6} maxLength={12} /></label>
          </>, "Turn off")}
        </Modal>
      )}
    </section>
  );
}

/** A copy of everything Iris holds about you, and asking to be removed. */
export function MyData({ role }: { role: string }) {
  const upgraded = useFeatures();
  const { data, reload } = useData<{ asked: string | null }>(upgraded ? "account/removal" : "");
  const [open, show] = useState(false);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  if (!upgraded || !data) return null;
  return (
    <section className="panel stack">
      <h2>Your data</h2>
      <p>Download a copy of your profile, results, attendance, notes and messages. Files you handed in can be downloaded from each assignment.</p>
      <div><button onClick={() => void download("account/data")}><Download aria-hidden="true" />Download my data</button></div>
      {data.asked ? <>
        <p className="notice-line">You asked on {when(data.asked)} for your account to be removed. An administrator decides.</p>
        <div><button onClick={async () => { try { fail(""); await api("account/removal/cancel", {}); reload(); } catch (problem) { fail(because(problem)); } }}>Keep my account</button></div>
      </> : <div><button className="danger" onClick={() => { show(true); fail(""); }}><UserX aria-hidden="true" />Remove my account</button></div>}
      {error && !open && <div role="alert">{error}</div>}
      {open && (
        <Modal title="Remove my account" busy={busy} close={() => show(false)}>
          <form className="stack" onSubmit={async (event) => {
            event.preventDefault();
            const f = new FormData(event.currentTarget);
            wait(true); fail("");
            try { await api("account/removal", { password: f.get("password") ?? "", reason: f.get("reason") }); show(false); reload(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
          }}>
            <h2>Remove my account?</h2>
            <p>If an administrator agrees, this can’t be undone:</p>
            <ul className="rules">
              <li>Your name, email, photo, notes, messages and files are deleted.</li>
              <li>You can’t sign in again.</li>
              <li>Marks and attendance stay without your name, so class averages don’t change.</li>
              {role === "teacher" && <li>Your classes and papers must be handed to a colleague first.</li>}
            </ul>
            <p>Download your data first if you may need it.</p>
            <label>Reason (optional)<textarea name="reason" rows={2} maxLength={500} /></label>
            <PasswordField name="password" label="Your password" autoComplete="current-password" minLength={1} />
            {error && <div role="alert">{error}</div>}
            <div className="row"><button type="button" disabled={busy} onClick={() => show(false)}>Cancel</button><button className="danger" disabled={busy}>Ask to remove my account</button></div>
          </form>
        </Modal>
      )}
    </section>
  );
}
