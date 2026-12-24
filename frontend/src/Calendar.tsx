import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, ClipboardList, Download, FileText, Plus, Trash2, Video } from "lucide-react";
import { api, useData, when, because } from "./api";
import { useFeatures } from "./features";
import { Chips, Empty, Loading, until, useNow } from "./ui";

type Item = { id: string; title: string; description?: string; at: Date; kind: "event" | "deadline" | "exam" | "live"; minutes?: number; locked?: boolean };
const names = { event: "Event", deadline: "Assignment due", exam: "Opens", live: "Live interview" };
const icons = { event: CalendarDays, deadline: ClipboardList, exam: FileText, live: Video };
/** The standard calendar file, so everything here can be added to a phone. */
function calendarFile(items: Item[]) {
  const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const text = (value: string) => value.replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Iris//EN", ...items.flatMap((item) => ["BEGIN:VEVENT", `UID:${item.kind}-${item.id}@iris`, "DTSTAMP:" + stamp(new Date()), "DTSTART:" + stamp(item.at), "DTEND:" + stamp(new Date(item.at.getTime() + (item.minutes ?? 30) * 60000)), "SUMMARY:" + text(names[item.kind] + ": " + item.title), ...(item.description ? ["DESCRIPTION:" + text(item.description)] : []), "END:VEVENT"]), "END:VCALENDAR"];
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/calendar" }));
  link.download = "Iris calendar.ics";
  link.click();
  URL.revokeObjectURL(link.href);
}
const key = (date: Date) => date.getFullYear() + "-" + date.getMonth() + "-" + date.getDate();

export default function Calendar({ teacher }: { teacher: boolean }) {
  const events = useData("academic-events"), tasks = useData("tasks"), exams = useData("exams");
  const live = useData(useFeatures() ? "live" : "");
  const [shownKind, show] = useState<"all" | Item["kind"]>("all");
  const now = useNow();
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selected, select] = useState<Date>();
  const [adding, add] = useState(false);
  const [busy, wait] = useState(false);
  const [failure, fail] = useState("");
  const error = events.error || tasks.error || exams.error || failure;
  const everything: Item[] = [
    ...(live.data ?? []).filter((e) => e.state !== "ended").map((e) => ({ id: e.id, title: e.title, at: new Date(e.startsAt), kind: "live" as const, minutes: e.minutes })),
    ...(events.data ?? []).map((e) => ({ id: e.id, title: e.title, description: e.description, at: new Date(e.date), locked: e.locked, kind: "event" as const })),
    ...(tasks.data ?? []).map((t) => ({ id: t.id, title: t.title, at: new Date(t.deadline), kind: "deadline" as const })),
    ...(exams.data ?? []).filter((e) => e.startTime && e.publicationState === "published").map((e) => ({ id: e.id, title: e.title, at: new Date(e.startTime), kind: "exam" as const })),
  ].filter((item) => !Number.isNaN(item.at.getTime())).sort((a, b) => a.at.getTime() - b.at.getTime());
  const items = everything.filter((item) => shownKind === "all" || item.kind === shownKind);
  const byDay = new Map<string, Item[]>();
  for (const item of items) byDay.set(key(item.at), [...(byDay.get(key(item.at)) ?? []), item]);
  // Weeks start on Monday.
  const lead = (month.getDay() + 6) % 7;
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i - lead + 1));
  const weekdays = cells.slice(0, 7).map((date) => date.toLocaleDateString(undefined, { weekday: "short" }));
  const shown = selected ? byDay.get(key(selected)) ?? [] : items.filter((item) => item.at.getTime() > now);
  const turn = (step: number) => { select(undefined); setMonth(new Date(month.getFullYear(), month.getMonth() + step, 1)); };
  return (
    <div className="stack">
      <div className="tools">
        <Chips<"all" | Item["kind"]> label="Show in calendar" value={shownKind} choose={show} options={[{ value: "all", name: "Everything" }, { value: "event", name: "Events" }, { value: "deadline", name: "Assignments" }, { value: "exam", name: "Exams" }, { value: "live", name: "Live interviews" }]} />
        <button disabled={!items.some((item) => item.at.getTime() > now)} onClick={() => calendarFile(items.filter((item) => item.at.getTime() > now))}><Download aria-hidden="true" />Add to my calendar</button>
        {teacher && <button className={adding ? "" : "primary"} onClick={() => { add(!adding); fail(""); }}>{adding ? "Cancel" : <><Plus />Add event</>}</button>}
      </div>
      {adding && (
        <form className="panel stack" onSubmit={async (event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          wait(true); fail("");
          try {
            const date = new Date(String(data.get("date")));
            await api("academic-events", { title: data.get("title"), description: data.get("description"), date: date.toISOString() });
            add(false); events.reload(); select(undefined);
            setMonth(new Date(date.getFullYear(), date.getMonth(), 1));
          } catch (problem) { fail(because(problem)); } finally { wait(false); }
        }}>
          <h2>New event</h2>
          <div className="split">
            <label>Title<input name="title" required maxLength={200} /></label>
            <label>Date and time<input type="datetime-local" name="date" required /></label>
          </div>
          <label>Details (optional)<textarea name="description" maxLength={8000} rows={3} /></label>
          <div><button className="primary" disabled={busy}>Save</button></div>
        </form>
      )}
      {error && <div role="alert">{error}</div>}
      <div className="calendar">
        <section className="panel" aria-label="Month">
          <div className="row">
            <h2 aria-live="polite">{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h2>
            <div className="editor-tools">
              <button className="icon-button" aria-label="Previous month" onClick={() => turn(-1)}><ChevronLeft aria-hidden="true" /></button>
              <button onClick={() => { const date = new Date(); setMonth(new Date(date.getFullYear(), date.getMonth(), 1)); select(undefined); }}>Today</button>
              <button className="icon-button" aria-label="Next month" onClick={() => turn(1)}><ChevronRight aria-hidden="true" /></button>
            </div>
          </div>
          <div className="month" key={month.getTime()}>
            {weekdays.map((name) => <span key={name} className="weekday" aria-hidden="true">{name}</span>)}
            {cells.map((date) => {
              const list = byDay.get(key(date)) ?? [];
              const outside = date.getMonth() !== month.getMonth();
              const label = date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) + (list.length ? `, ${list.length} ${list.length === 1 ? "item" : "items"}` : "");
              const active = selected && key(selected) === key(date);
              return (
                <button key={date.getTime()} className={(outside ? "outside " : "") + (list.length ? "has-items" : "")} aria-label={label} aria-pressed={Boolean(active)} aria-current={key(date) === key(new Date(now)) ? "date" : undefined} onClick={() => select(active ? undefined : date)}>
                  {date.getDate()}
                  <span className="dots" aria-hidden="true">{list.slice(0, 3).map((item) => <i key={item.kind + item.id} className={"kind-" + item.kind} />)}</span>
                </button>
              );
            })}
          </div>
          <ul className="legend"><li><i className="kind-event" />Event</li><li><i className="kind-deadline" />Assignment due</li><li><i className="kind-exam" />Exam or interview opens</li><li><i className="kind-live" />Live interview</li></ul>
        </section>
        <section className="panel stack">
          <div className="row">
            <h2>{selected ? selected.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) : "Coming up"}</h2>
            {selected && <button className="link" onClick={() => select(undefined)}>Show all upcoming</button>}
          </div>
          {!events.data && !events.error ? <Loading /> : !shown.length ? (selected ? <p>Nothing on this day.</p> : <Empty Icon={CalendarDays} title="Nothing coming up">{teacher ? "Add an event to share it with everyone." : "Events and deadlines will appear here."}</Empty>) : (
            <ul className="plain-list agenda">
              {shown.slice(0, 30).map((item) => {
                const Icon = icons[item.kind];
                return (
                  <li key={item.kind + item.id}>
                    <Icon aria-hidden="true" />
                    <span>
                      <strong>{item.title}</strong>
                      <small>{names[item.kind]}, {when(item.at.toISOString())}{item.at.getTime() > now && ", in " + until(item.at.getTime(), now)}</small>
                      {item.description && <span className="details">{item.description}</span>}
                    </span>
                    {teacher && item.kind === "event" && !item.locked && <button className="icon-button" aria-label={"Delete " + item.title} onClick={async () => {
                      if (!confirm("Delete this event for everyone?")) return;
                      try { fail(""); await api("academic-events/" + item.id, {}, "DELETE"); events.reload(); } catch (problem) { fail(because(problem)); }
                    }}><Trash2 aria-hidden="true" /></button>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
