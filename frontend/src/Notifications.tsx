import { useCallback, useEffect, useRef, useState } from "react";
import { AlarmClock, Bell, CalendarDays, CheckCheck, ClipboardList, FileText, GraduationCap, Library, Megaphone, MessageCircle, PanelTop, UserRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, when } from "./api";
import { pages, type Page } from "./pages";
import { Chips, Empty, Loading } from "./ui";

type Item = { id: string; kind: string; title: string; body: string; link: string; createdAt: string; read: boolean };
export type Inbox = { available: boolean; unread: number; items: Item[] };
const icons: Record<string, LucideIcon> = {
  assessment: FileText, result: CheckCheck, review: CheckCheck, notice: PanelTop, resource: Library,
  assignment: ClipboardList, attendance: GraduationCap, event: CalendarDays, announcement: Megaphone, account: UserRound,
  discussion: MessageCircle, reminder: AlarmClock,
};

/** Refresh every 45 seconds, but only while someone is looking at the page. */
export function useInbox(enabled: boolean) {
  const [inbox, set] = useState<Inbox>();
  const [error, fail] = useState("");
  const load = useCallback(() => {
    if (document.hidden) return;
    api<Inbox>("notifications").then((data) => { set(data); fail(""); }, (problem) => fail(problem.message));
  }, []);
  useEffect(() => {
    if (!enabled) return;
    load();
    const timer = setInterval(load, 45000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [enabled, load]);
  async function read(ids?: string[]) {
    await api("notifications/read", ids ? { ids } : {});
    load();
  }
  async function clear() {
    await api("notifications/clear", {});
    load();
  }
  return { inbox, error, read, clear };
}
type Controls = ReturnType<typeof useInbox>;

function List({ items, read, go }: { items: Item[]; read: Controls["read"]; go: (page: Page) => void }) {
  return (
    <ul className="notification-list">
      {items.map((item) => {
        const Icon = icons[item.kind] ?? Bell;
        return (
          <li key={item.id}>
            <button className={item.read ? "" : "unread"} onClick={() => {
              if (!item.read) read([item.id]).catch(() => {});
              if (item.link in pages) go(item.link as Page);
            }}>
              <Icon aria-hidden="true" />
              <span>
                <strong>{item.title}</strong>
                {item.body && <span>{item.body}</span>}
                <small>{!item.read && <em>New. </em>}{when(item.createdAt)}</small>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function NotificationBell({ controls, go }: { controls: Controls; go: (page: Page) => void }) {
  const [open, show] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const { inbox } = controls;
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) show(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      show(false);
      root.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  if (!inbox?.available) return null;
  const visit = (page: Page) => { show(false); go(page); };
  return (
    <div className="bell" ref={root}>
      <button className="icon-button" aria-expanded={open} aria-label={inbox.unread ? `Notifications, ${inbox.unread} unread` : "Notifications, none unread"} onClick={() => show(!open)}>
        <Bell aria-hidden="true" />
        {inbox.unread > 0 && <b aria-hidden="true">{inbox.unread > 99 ? "99+" : inbox.unread}</b>}
      </button>
      <span className="sr-only" role="status">{inbox.unread ? `${inbox.unread} unread notifications` : ""}</span>
      {open && (
        <section className="bell-panel" aria-label="Latest notifications">
          <div className="row">
            <h2>Notifications</h2>
            {inbox.unread > 0 && <button className="link" onClick={() => controls.read().catch(() => {})}>Mark all as read</button>}
          </div>
          {inbox.items.length ? <List items={inbox.items.slice(0, 6)} read={controls.read} go={visit} /> : <p>You’re up to date.</p>}
          <button onClick={() => visit("Notifications")}>See all notifications</button>
        </section>
      )}
    </div>
  );
}

const kindNames = { assessment: "Exams and interviews", result: "Results", assignment: "Assignments", attendance: "Attendance", notice: "Notices", resource: "Library", review: "To mark", announcement: "Announcements", discussion: "Questions", reminder: "Reminders", account: "Accounts" };

export default function NotificationCentre({ controls, go }: { controls: Controls; go: (page: Page) => void }) {
  const { inbox, error } = controls;
  const [failure, fail] = useState("");
  const [kind, choose] = useState("all");
  const run = (task: Promise<void>) => { fail(""); task.catch((problem) => fail(problem.message)); };
  if (!inbox) return error ? <div role="alert">{error}</div> : <Loading />;
  if (!inbox.available) return <Empty title="Notifications aren’t switched on yet">An Iris administrator needs to apply the latest database update.</Empty>;
  return (
    <div className="stack">
      {(failure || error) && <div role="alert">{failure || error}</div>}
      {inbox.items.length > 0 && (
        <div className="tools">
          <button disabled={!inbox.unread} onClick={() => run(controls.read())}>Mark all as read</button>
          <button disabled={inbox.unread === inbox.items.length} onClick={() => run(controls.clear())}>Clear read notifications</button>
        </div>
      )}
      {inbox.items.length > 0 && <Chips label="Filter notifications" value={kind} choose={choose} options={[
        { value: "all", name: "All", count: inbox.items.length }, { value: "unread", name: "Unread", count: inbox.items.filter((item) => !item.read).length },
        ...Object.entries(kindNames).map(([value, name]) => ({ value, name, count: inbox.items.filter((item) => item.kind === value).length })).filter((option) => option.count || option.value === kind),
      ]} />}
      {inbox.items.length ? <section className="panel"><List items={inbox.items.filter((item) => kind === "all" || (kind === "unread" ? !item.read : item.kind === kind))} read={controls.read} go={go} /></section>
        : <Empty Icon={Bell} title="You’re up to date">New exams, grades and notices will appear here.</Empty>}
    </div>
  );
}
