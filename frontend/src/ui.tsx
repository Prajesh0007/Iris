import { Component, useEffect, useLayoutEffect, useRef, useState, useId } from "react";
import type { ChangeEvent, CSSProperties, PointerEvent, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import CountUp from "./vendor/react-bits/CountUp";

/**
 * A camera iris. Each blade starts at a corner of the opening, follows one edge
 * of it and runs on to the rim, so the blades always meet without overlapping.
 */
export function Aperture({ open = 0.42, blades = 7, size = 32, className = "", label }: {
  open?: number;
  blades?: number;
  size?: number;
  className?: string;
  label?: string;
}) {
  const rim = 46;
  const radius = Math.max(0.6, Math.min(1, open) * 40);
  // The opening rotates as it closes, like the blades of a real lens.
  const twist = (1 - open) * 0.9;
  const corner = (i: number) => {
    const angle = (i / blades) * Math.PI * 2 + twist;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius] as const;
  };
  const outer = (i: number) => {
    const [ax, ay] = corner(i);
    const [bx, by] = corner(i + 1);
    const length = Math.hypot(bx - ax, by - ay);
    const dx = (bx - ax) / length;
    const dy = (by - ay) / length;
    const along = ax * dx + ay * dy;
    const reach = -along + Math.sqrt(along * along - (ax * ax + ay * ay) + rim * rim);
    return [ax + dx * reach, ay + dy * reach] as const;
  };
  const f = (n: number) => n.toFixed(2);
  return (
    <svg className={"aperture " + className} width={size} height={size} viewBox="-50 -50 100 100" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle className="aperture-rim" r="48" />
      {Array.from({ length: blades }, (_, i) => {
        const a = corner(i), b = corner(i + 1), p = outer(i), q = outer(i - 1);
        return <path key={i} className={"aperture-blade" + (i % 2 ? " alternate" : "")} d={`M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}L${f(p[0])} ${f(p[1])}A${rim} ${rim} 0 0 0 ${f(q[0])} ${f(q[1])}Z`} />;
      })}
    </svg>
  );
}

export function Loading({ children = "Loading…" }: { children?: ReactNode }) {
  return <p className="loading" role="status"><Aperture size={20} className="aperture-pulse" />{children}</p>;
}

/** Leans a card towards the pointer. Touch and reduced-motion users get a still card. */
export function Tilt({ children, className = "", max = 5 }: { children: ReactNode; className?: string; max?: number }) {
  function lean(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width - 0.5;
    const y = (event.clientY - box.top) / box.height - 0.5;
    const { style } = event.currentTarget;
    style.setProperty("--lean-x", (-y * max).toFixed(2) + "deg");
    style.setProperty("--lean-y", (x * max).toFixed(2) + "deg");
  }
  function settle(event: PointerEvent<HTMLElement>) {
    event.currentTarget.style.removeProperty("--lean-x");
    event.currentTarget.style.removeProperty("--lean-y");
  }
  return <article className={"tilt " + className} onPointerMove={lean} onPointerLeave={settle}>{children}</article>;
}

export function Stat({ label, value, suffix = "", Icon, note }: {
  label: string;
  value?: number | null;
  suffix?: string;
  Icon?: LucideIcon;
  note?: string;
}) {
  return (
    <div className="stat">
      <span>{Icon && <Icon aria-hidden="true" />}{label}</span>
      <strong>{value == null ? "—" : <CountUp to={value} suffix={suffix} duration={0.9} />}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}

export function Empty({ Icon, title, children }: { Icon?: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {Icon ? <Icon aria-hidden="true" /> : <Aperture size={44} open={0.12} />}
      <h2>{title}</h2>
      {children && <p>{children}</p>}
    </div>
  );
}

/** One labelled group of settings: what it is on the left, the fields on the right. */
export function Section({ id, title, about, children }: { id?: string; title: string; about?: string; children: ReactNode }) {
  return (
    <section className="panel form-section" id={id}>
      <div><h2>{title}</h2>{about && <p>{about}</p>}</div>
      <div className="stack">{children}</div>
    </section>
  );
}

/** A setting that is on or off, with what it does written beside it. */
export function Switch({ name, title, children, ...rest }: { name?: string; title: string; children?: ReactNode; defaultChecked?: boolean; checked?: boolean; onChange?: (event: ChangeEvent<HTMLInputElement>) => void }) {
  return (
    <label className="option switch-row">
      <span>{title}{children && <small>{children}</small>}</span>
      <input type="checkbox" role="switch" name={name} {...rest} />
    </label>
  );
}

/** Filters shown as buttons, each with how many records it would show. */
export function Chips<T extends string>({ label, value, choose, options }: { label: string; value: T; choose: (value: T) => void; options: { value: T; name: string; count?: number }[] }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => choose(option.value)}>
          {option.name}{option.count !== undefined && <span>{option.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Modal that returns focus to whatever opened it. */
export function Modal({ title, busy = false, close, children, className = "" }: {
  title: string;
  busy?: boolean;
  close: () => void;
  children: ReactNode;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={"modal " + className}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
      onClick={(event) => {
        if (event.target === dialog.current && !busy) close();
      }}
    >
      <section className="stack">{children}</section>
    </dialog>
  );
}

export function PasswordField({ name, label, autoComplete, minLength = 12, placeholder }: {
  name: string;
  label: string;
  autoComplete: string;
  minLength?: number;
  placeholder?: string;
}) {
  const [show, reveal] = useState(false);
  const id = useId();
  // The button stays outside the label, so it is not read as part of the field's name.
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="password">
        <input id={id} name={name} type={show ? "text" : "password"} autoComplete={autoComplete} required minLength={minLength} maxLength={72} placeholder={placeholder} />
        <button type="button" onClick={() => reveal(!show)} aria-label={(show ? "Hide " : "Show ") + label.toLowerCase()}>{show ? "Hide" : "Show"}</button>
      </span>
    </div>
  );
}

export type Theme = "system" | "light" | "dark";
export function storedTheme(): Theme {
  try {
    const value = localStorage.getItem("iris-theme");
    return value === "system" || value === "dark" ? value : "light";
  } catch {
    return "light";
  }
}
export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  // Phones colour the bar above the page to match it.
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = getComputedStyle(document.documentElement).getPropertyValue("--ground");
}
export function useTheme() {
  const [theme, set] = useState<Theme>(storedTheme);
  return [theme, (next: Theme) => {
    set(next);
    applyTheme(next);
    try {
      localStorage.setItem("iris-theme", next);
    } catch {
      // The choice still applies until this tab closes.
    }
  }] as const;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  declare props: { children: ReactNode };
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="center stack">
        <Aperture size={64} open={0.1} />
        <h1>This page stopped working</h1>
        <p role="alert">Your saved work is safe on Iris. Reload the page to continue.</p>
        <button className="primary" onClick={() => window.location.reload()}>Reload Iris</button>
      </main>
    );
  }
}

/** Re-render on an interval so countdowns and "open now" labels stay correct. */
export function useNow(every = 30000) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

export function until(time: number, now: number) {
  const minutes = Math.round((time - now) / 60000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return minutes + " min";
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours + (hours === 1 ? " hour" : " hours");
  return Math.round(hours / 24) + " days";
}

export const cssVars = (vars: Record<string, string | number>) => vars as CSSProperties;
