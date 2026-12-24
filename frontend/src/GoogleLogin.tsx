import { useEffect, useRef, useState } from "react";
import { api, type User, because } from "./api";

type GoogleIdentity = {
  initialize(settings: {
    client_id: string;
    nonce: string;
    callback: (result: { credential: string }) => void;
  }): void;
  renderButton(
    target: HTMLElement,
    options: Record<string, string | number>,
  ): void;
};
declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}
let loading: Promise<GoogleIdentity> | undefined;
function loadGoogle() {
  if (window.google) return Promise.resolve(window.google.accounts.id);
  if (!loading) {
    loading = new Promise<GoogleIdentity>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      const fail = () => {
        script.remove();
        reject(Error("Google sign-in could not load. Try again."));
      };
      const timer = window.setTimeout(fail, 12000);
      script.onload = () => {
        window.clearTimeout(timer);
        if (window.google) resolve(window.google.accounts.id);
        else fail();
      };
      script.onerror = () => {
        window.clearTimeout(timer);
        fail();
      };
      document.head.append(script);
    }).catch((error) => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}

export default function GoogleLogin({
  role,
  link = false,
  complete,
}: {
  role: User["role"];
  link?: boolean;
  complete: (result: { user?: User; pending?: boolean }) => void;
}) {
  const target = useRef<HTMLDivElement>(null);
  const [enabled, setEnabled] = useState<boolean | undefined>();
  const [configError, setConfigError] = useState(false);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    let active = true;
    api("auth/google/config").then(
      (r) => {
        if (active) setEnabled(r.enabled);
      },
      () => { if (active) setConfigError(true); },
    );
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled || !attempt || linked) return;
    let active = true;
    const mount = target.current;
    setError("");
    setBusy(true);
    Promise.all([loadGoogle(), api("auth/google/challenge", {})])
      .then(([google, challenge]) => {
        if (!active || !mount) return;
        google.initialize({
          client_id: challenge.clientId,
          nonce: challenge.nonce,
          callback: async ({ credential }) => {
            if (!active) return;
            setBusy(true);
            try {
              const result = await api(
                "auth/google/" + (link ? "link" : "login"),
                { credential, role },
              );
              if (!active) return;
              if (link) setLinked(true);
              else complete(result);
            } catch (error) {
              if (active) setError(because(error));
            } finally {
              if (active) setBusy(false);
            }
          },
        });
        google.renderButton(mount, {
          theme: "outline",
          size: "large",
          text: "continue_with",
          width: Math.min(380, mount.clientWidth || 280),
        });
        setBusy(false);
      })
      .catch((error) => {
        if (active) {
          setError(error.message);
          setBusy(false);
        }
      });
    return () => {
      active = false;
      mount?.replaceChildren();
    };
  }, [enabled, attempt, role, link, linked]);

  if (!enabled) {
    if (!link) return null;
    return (
      <small role="status">
        {configError
          ? "Could not check Google sign-in availability."
          : enabled === undefined
            ? "Checking available connections…"
            : "Google sign-in is not enabled for this workspace."}
      </small>
    );
  }
  if (linked) return <small role="status">Google account linked.</small>;
  return (
    <div className="google-control">
      <div ref={target} hidden={busy || Boolean(error)} />
      {busy && <small role="status">Connecting to Google…</small>}
      {error && <div role="alert">{error}</div>}
      {(!attempt || error) && (
        <button type="button" onClick={() => retry(attempt + 1)}>
          {error
            ? "Try Google again"
            : link
              ? "Link Google account"
              : "Continue with Google"}
        </button>
      )}
    </div>
  );
}
