import { useEffect, useState } from "react";
import { Bell, BellOff, Smartphone } from "lucide-react";
import { api, because } from "./api";
import { useFeatures } from "./features";

const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
/** Chrome and Edge offer to install the site once. The offer is kept for the button on the Account page. */
type Offer = Event & { prompt: () => Promise<{ outcome: string }> };
let offer: Offer | undefined;
const waiting = new Set<() => void>();
window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); offer = event as Offer; waiting.forEach((tell) => tell()); });

async function subscription() {
  const registration = supported ? await navigator.serviceWorker.getRegistration("/alerts.js") : undefined;
  return registration?.pushManager.getSubscription();
}

async function turnOn() {
  if ((await Notification.requestPermission()) !== "granted") throw Error("Your browser blocked alerts. Allow notifications for this site in its settings, then try again.");
  const registration = await navigator.serviceWorker.register("/alerts.js");
  await navigator.serviceWorker.ready;
  const { key } = await api<{ key: string }>("push");
  const made = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch((problem) => {
    // The browser's own service refused, before Iris was asked. Brave turns that service off by default.
    if (problem?.name !== "AbortError") throw problem;
    throw Error("brave" in navigator
      ? "Brave turns alerts off by default. Open brave://settings/privacy, turn on “Use Google services for push messaging”, restart Brave and try again."
      : "Your browser couldn’t reach its alert service. Check your connection, or try Chrome or Edge.");
  });
  await api("push", { endpoint: made.endpoint });
}

/** Also called when someone signs out, so a shared device stops showing alerts. */
export async function turnOffAlerts() {
  const made = await subscription();
  if (!made) return;
  await api("push/remove", { endpoint: made.endpoint }).catch(() => {});
  await made.unsubscribe();
}

export function PhoneAlerts() {
  const ready = useFeatures();
  const [on, set] = useState<boolean>();
  const [installable, allow] = useState(Boolean(offer));
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  useEffect(() => {
    subscription().then(async (made) => {
      // Someone else may have used this device since, so say again whose it is.
      if (made && ready) await api("push", { endpoint: made.endpoint });
      set(Boolean(made));
    }).catch(() => set(false));
  }, [ready]);
  useEffect(() => { const tell = () => allow(true); waiting.add(tell); return () => { waiting.delete(tell); }; }, []);
  const installed = matchMedia("(display-mode: standalone)").matches;
  const apple = /iPhone|iPad/.test(navigator.userAgent);
  return (
    <section className="panel stack">
      <h2>Iris on this device</h2>
      {installed ? <p>Iris is installed here.</p> : installable ? (
        <div><button onClick={async () => { await offer?.prompt(); offer = undefined; allow(false); }}><Smartphone aria-hidden="true" />Install Iris</button></div>
      ) : <p>{apple ? "To install Iris, open it in Safari, tap Share, then “Add to Home Screen”." : "To install Iris like an app, open your browser’s menu and choose “Install” or “Add to Home screen”."}</p>}
      {!ready ? null : !supported ? <p>{apple ? "Alerts work after you add Iris to your Home Screen and open it from there." : "This browser can’t show alerts while Iris is closed."}</p> : <>
        <p>{on ? "Alerts are on. This device tells you about new exams, deadlines, grades and answers, even when Iris is closed." : "Get an alert here when something new happens, even when Iris is closed."}</p>
        <div><button className={on ? "" : "primary"} disabled={busy || on === undefined} onClick={async () => {
          wait(true); fail("");
          try { await (on ? turnOffAlerts() : turnOn()); set(!on); } catch (problem) { fail(because(problem)); } finally { wait(false); }
        }}>{on ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}{on ? "Turn off alerts" : "Turn on alerts"}</button></div>
        <small>Alerts stop when you sign out on this device.</small>
      </>}
      {error && <div role="alert">{error}</div>}
    </section>
  );
}
