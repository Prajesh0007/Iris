import { locale } from "./language";
import { useState } from "react";
import type { FormEvent } from "react";
import { CalendarClock, Pencil, Plus, Trash2 } from "lucide-react";
import { api, useData, because } from "./api";
import { Chips, Empty, Loading, Section } from "./ui";

type Slot = { weekday: number; period: number; starts: string; ends: string; room: string };
type Entry = Slot & { classId: string; name: string; subject: string; mine?: boolean };
type Class = { id: string; name: string; locked?: boolean };
// 1 January 2024 was a Monday.
const days = Array.from({ length: 7 }, (_, n) => new Date(2024, 0, 1 + n).toLocaleDateString(locale(), { weekday: "long" }));
const today = () => (new Date().getDay() + 6) % 7;
const later = (time: string, minutes: number) => {
  const total = Math.min(23 * 60 + 59, Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + minutes);
  return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
};

function Editor({ group, initial, close, saved }: { group: Class; initial: Slot[]; close: () => void; saved: () => void }) {
  const [slots, set] = useState(() => initial.map((slot, id) => ({ ...slot, id })));
  const [next, setNext] = useState(initial.length);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const patch = (id: number, changes: Partial<Slot>) => set(slots.map((slot) => (slot.id === id ? { ...slot, ...changes } : slot)));
  function add() {
    // Most classes meet at the same time on another day, or in the next period.
    const last = slots.at(-1);
    set([...slots, { id: next, weekday: last ? (last.weekday + 1) % 7 : 0, period: last?.period ?? 1, starts: last?.starts ?? "09:00", ends: last?.ends ?? later("09:00", 45), room: last?.room ?? "" }]);
    setNext(next + 1);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    wait(true); fail("");
    try { await api(`classes/${group.id}/timetable`, { slots: slots.map(({ id: _, ...slot }) => slot) }, "PUT"); saved(); }
    catch (problem) { fail(because(problem)); wait(false); }
  }
  return (
    <form className="stack record-form" onSubmit={save}>
      <div className="row composer-head"><button type="button" onClick={() => { if (confirm("Discard unsaved changes?")) close(); }}>Cancel</button><h2>Timetable for {group.name}</h2></div>
      <Section title="When it meets" about="Use the same period numbers as on your attendance roll. Leave the room empty to use the class’s own.">
        {!slots.length && <p>This class has no times yet.</p>}
        {slots.map((slot) => (
          <div className="slot-row" key={slot.id}>
            <label>Day<select value={slot.weekday} onChange={(e) => patch(slot.id, { weekday: Number(e.target.value) })}>{days.map((name, n) => <option key={n} value={n}>{name}</option>)}</select></label>
            <label>Period<input type="number" min="1" max="24" required value={slot.period} onChange={(e) => patch(slot.id, { period: Number(e.target.value) })} /></label>
            <label>Starts<input type="time" required value={slot.starts} onChange={(e) => patch(slot.id, { starts: e.target.value })} /></label>
            <label>Ends<input type="time" required value={slot.ends} onChange={(e) => patch(slot.id, { ends: e.target.value })} /></label>
            <label>Room (optional)<input maxLength={80} value={slot.room} onChange={(e) => patch(slot.id, { room: e.target.value })} /></label>
            <button type="button" className="icon-button" aria-label={`Remove ${days[slot.weekday]}, period ${slot.period}`} onClick={() => set(slots.filter((s) => s.id !== slot.id))}><Trash2 aria-hidden="true" /></button>
          </div>
        ))}
        <div><button type="button" disabled={slots.length >= 80} onClick={add}><Plus aria-hidden="true" />Add a time</button></div>
      </Section>
      {error && <div role="alert">{error}</div>}
      <div className="row composer-footer"><small>Students see changes straight away.</small><button className="primary" disabled={busy}>Save timetable</button></div>
    </form>
  );
}

export default function Timetable({ teacher }: { teacher: boolean }) {
  const { data, error, reload } = useData<Entry[]>("timetable");
  const classes = useData<Class[]>(teacher ? "classes" : "");
  const [whose, choose] = useState<"mine" | "all">("mine");
  const [picked, pick] = useState("");
  const [editing, edit] = useState<Class>();
  if (error || classes.error) return <div role="alert">{error || classes.error}</div>;
  if (!data || (teacher && !classes.data)) return <Loading />;
  if (editing) return <Editor group={editing} initial={data.filter((e) => e.classId === editing.id).map(({ weekday, period, starts, ends, room }) => ({ weekday, period, starts, ends, room }))} close={() => edit(undefined)} saved={() => { edit(undefined); reload(); }} />;
  const own = classes.data?.filter((c) => !c.locked) ?? [];
  const chosen = own.find((c) => c.id === picked) ?? own[0];
  const shown = teacher && whose === "mine" ? data.filter((e) => e.mine) : data;
  // Weekends appear only when something is on.
  const week = days.map((name, n) => ({ name, n, entries: shown.filter((e) => e.weekday === n) })).filter((d) => d.n < 5 || d.entries.length);
  return (
    <div className="stack">
      {teacher && <div className="tools">
        <Chips<"mine" | "all"> label="Whose timetable" value={whose} choose={choose} options={[{ value: "mine", name: "Classes I manage" }, { value: "all", name: "Whole school" }]} />
        {chosen && <>
          <select className="catalog-filter" aria-label="Class to edit" value={chosen.id} onChange={(e) => pick(e.target.value)}>{own.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <button className="primary" onClick={() => edit(chosen)}><Pencil aria-hidden="true" />Edit timetable</button>
        </>}
      </div>}
      {!shown.length ? <Empty Icon={CalendarClock} title="No timetable yet">{teacher ? (own.length ? "Choose a class and add the times it meets." : "Add a class first, then set the times it meets.") : "Your week appears here once a teacher adds the times for your classes."}</Empty> : (
        <div className="week">
          {week.map((day) => (
            <section key={day.n} className={"panel" + (day.n === today() ? " is-today" : "")} aria-label={day.name + (day.n === today() ? ", today" : "")}>
              <h2>{day.name}{day.n === today() && <span className="pill good">Today</span>}</h2>
              {!day.entries.length ? <small>No classes</small> : <ol>{day.entries.map((e) => (
                <li key={e.classId + e.period}>
                  <small>{e.starts} to {e.ends}, period {e.period}</small>
                  <strong>{e.name}</strong>
                  <small>{[e.subject, e.room].filter(Boolean).join(", ")}</small>
                </li>
              ))}</ol>}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
