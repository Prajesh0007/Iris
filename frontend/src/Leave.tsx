import { locale } from "./language";
import { useState } from "react";
import { CalendarOff, ImagePlus, Trash2 } from "lucide-react";
import { api, useData, because } from "./api";
import { Avatar, shrink } from "./photos";
import { Chips, Empty, Hold, Loading } from "./ui";

type Request = { id: string; name: string; email: string; startsOn: string; endsOn: string; reason: string; hasImage: boolean; state: "pending" | "approved" | "declined"; decidedBy: string; note: string };
const states = { pending: "Waiting", approved: "Approved", declined: "Not approved" };
const day = (value: string) => new Date(value + "T00:00").toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const dates = (r: Request) => (r.startsOn === r.endsOn ? day(r.startsOn) : `${day(r.startsOn)} to ${day(r.endsOn)}`);

function Letter({ request }: { request: Request }) {
  if (!request.hasImage) return null;
  const source = `/api/leave/${request.id}/image`;
  return <a href={source} target="_blank" rel="noreferrer"><img className="attached" src={source} alt={"Letter from " + request.name} loading="lazy" /></a>;
}

/** A student asks for leave and follows the answer. */
export function MyLeave() {
  const { data, error, reload } = useData<Request[]>("leave");
  const [asking, ask] = useState(false);
  const [image, setImage] = useState("");
  const [from, setFrom] = useState("");
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  return (
    <section className="panel stack">
      <div className="row"><h2>Leave</h2>{!asking && <button onClick={() => { ask(true); fail(""); }}><CalendarOff aria-hidden="true" />Ask for leave</button>}</div>
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {asking && (
        <form className="stack" onSubmit={async (event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          wait(true); fail("");
          try {
            await api("leave", { startsOn: from, endsOn: f.get("to") || from, reason: f.get("reason"), ...(image ? { image } : {}) });
            ask(false); setImage(""); setFrom(""); reload();
          } catch (problem) { fail(because(problem)); } finally { wait(false); }
        }}>
          <p>It covers all your classes on these days. Any of your teachers can answer.</p>
          <div className="split">
            <label>First day<input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>Last day (optional)<input type="date" name="to" min={from} /><small>Leave empty for one day.</small></label>
          </div>
          <label>Reason<textarea name="reason" required minLength={3} maxLength={1000} rows={3} /></label>
          {image && <img className="attached" src={image} alt="The letter you’re adding" />}
          <div className="tools">
            <label className="button file-button"><ImagePlus aria-hidden="true" />{image ? "Change photo" : "Add a photo of a letter"}<input type="file" accept="image/*" className="sr-only" onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              try { fail(""); setImage(await shrink(file, 1600, 650_000)); } catch (problem) { fail(because(problem)); }
            }} /></label>
            {image && <button type="button" onClick={() => setImage("")}><Trash2 aria-hidden="true" />Remove photo</button>}
          </div>
          <div className="row"><button type="button" disabled={busy} onClick={() => { ask(false); setImage(""); fail(""); }}>Cancel</button><button className="primary" disabled={busy}>Send request</button></div>
        </form>
      )}
      {data?.length === 0 && !asking && <small>You haven’t asked for leave.</small>}
      {data && data.length > 0 && <ul className="plain-list">{data.map((r) => (
        <li key={r.id}>
          <span><strong>{dates(r)}</strong><small>{r.reason}{r.decidedBy && `. ${r.decidedBy}${r.note ? ": " + r.note : ""}`}</small></span>
          <span className={"pill" + (r.state === "approved" ? " good" : r.state === "declined" ? " danger" : "")}>{states[r.state]}</span>
          {r.state === "pending" && <Hold className="icon-button" aria-label={"Cancel request for " + dates(r)} hint="Hold to cancel" ask="Cancel this request?" act={async () => {
            try { fail(""); await api("leave/" + r.id, {}, "DELETE"); reload(); } catch (problem) { fail(because(problem)); }
          }}><Trash2 aria-hidden="true" /></Hold>}
        </li>
      ))}</ul>}
    </section>
  );
}

/** Requests from students in the classes this teacher manages. */
export function LeaveRequests({ answered }: { answered: () => void }) {
  const { data, error, reload } = useData<Request[]>("leave");
  const [show, choose] = useState<Request["state"]>("pending");
  const [notes, note] = useState<Record<string, string>>({});
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  async function decide(request: Request, approve: boolean) {
    wait(true); fail("");
    try { await api(`leave/${request.id}/decision`, { approve, note: notes[request.id] ?? "" }); reload(); answered(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
  }
  const shown = data?.filter((r) => r.state === show) ?? [];
  return (
    <div className="stack">
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {!data && !error && <Loading />}
      {data && <Chips<Request["state"]> label="Show requests" value={show} choose={choose} options={(Object.keys(states) as Request["state"][]).map((state) => ({ value: state, name: states[state], count: data.filter((r) => r.state === state).length }))} />}
      {data && !shown.length && <Empty Icon={CalendarOff} title={show === "pending" ? "No requests waiting" : "Nothing here"}>Students ask for leave on their own Attendance page.</Empty>}
      {shown.map((r) => (
        <article className="panel stack" key={r.id}>
          <div className="row"><span className="person"><Avatar email={r.email} name={r.name} size={42} /><span><strong>{r.name}</strong><small>{r.email}</small></span></span><strong>{dates(r)}</strong></div>
          <p>{r.reason}</p>
          <Letter request={r} />
          {r.state === "pending" ? <>
            <label>Note to the student (optional)<input maxLength={500} value={notes[r.id] ?? ""} onChange={(e) => note({ ...notes, [r.id]: e.target.value })} /></label>
            <div className="tools">
              <button className="primary" disabled={busy} aria-label={"Approve leave for " + r.name} onClick={() => void decide(r, true)}>Approve</button>
              <button disabled={busy} aria-label={"Decline leave for " + r.name} onClick={() => void decide(r, false)}>Don’t approve</button>
            </div>
            <small>Approving marks absences on these days as excused in every class, including rolls you’ve already taken.</small>
          </> : <small>{states[r.state]} by {r.decidedBy}{r.note && ": " + r.note}</small>}
        </article>
      ))}
    </div>
  );
}
