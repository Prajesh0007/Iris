import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Download, Layers, NotebookPen, Pin, Plus, RotateCcw, Search, Shuffle, Trash2 } from "lucide-react";
import { api, useData, when, because } from "./api";
import TiltedCard from "./vendor/react-bits/TiltedCard";
import { Chips, Empty, Loading, Modal, Stat, Switch, Tilt } from "./ui";

const colors = { plain: "Plain", mist: "Light grey", stone: "Grey", iris: "Light blue", sky: "Blue" } as const;
type Note = { id: string; title: string; body: string; color: keyof typeof colors; pinned: boolean; updatedAt: string; subject: string; known: number; missed: number; lastKnown: boolean | null };

/** Cards never tried, or missed last time. */
const needsPractice = (note: Note) => note.lastKnown !== true;
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

function Editor({ note, subjects, close, saved }: { note?: Note; subjects: string[]; close: () => void; saved: () => void }) {
  const [length, count] = useState(words(note?.body ?? ""));
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const changed = () => {
    if (!form.current) return false;
    const data = new FormData(form.current);
    return data.get("title") !== (note?.title ?? "") || data.get("body") !== (note?.body ?? "");
  };
  const leave = () => { if (!changed() || confirm("Discard your changes to this note?")) close(); };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    wait(true); fail("");
    try {
      await api(note ? "notebook/" + note.id : "notebook", {
        title: data.get("title"), body: data.get("body"), color: data.get("color"), pinned: data.has("pinned"), subject: data.get("subject"),
      }, note ? "PUT" : "POST");
      saved();
    } catch (problem) {
      fail(because(problem)); wait(false);
    }
  }
  return (
    <Modal title={note ? "Edit note" : "New note"} busy={busy} close={leave}>
      <form className="stack" ref={form} onSubmit={save}>
        <h2>{note ? "Edit note" : "New note"}</h2>
        <label>Title or question<input name="title" required maxLength={200} defaultValue={note?.title} autoFocus /></label>
        <label>Note or answer<textarea name="body" rows={9} maxLength={20000} defaultValue={note?.body} onChange={(e) => count(words(e.target.value))} /><small>{length} {length === 1 ? "word" : "words"}</small></label>
        <label>Subject (optional)<input name="subject" maxLength={80} list="note-subjects" defaultValue={note?.subject} /><datalist id="note-subjects">{subjects.map((name) => <option key={name} value={name} />)}</datalist></label>
        <fieldset className="swatches">
          <legend>Colour</legend>
          {Object.entries(colors).map(([value, name]) => (
            <label key={value} className={"swatch note-" + value}>
              <input type="radio" name="color" value={value} defaultChecked={value === (note?.color ?? "plain")} />{name}
            </label>
          ))}
        </fieldset>
        <Switch name="pinned" title="Keep at the top" defaultChecked={note?.pinned} />
        {error && <div role="alert">{error}</div>}
        <div className="row"><button type="button" onClick={leave} disabled={busy}>Cancel</button><button className="primary" disabled={busy}>Save note</button></div>
      </form>
    </Modal>
  );
}

function Study({ notes, close }: { notes: Note[]; close: () => void }) {
  const [index, move] = useState(0);
  const [flipped, flip] = useState(false);
  const [results, record] = useState<Record<string, boolean>>({});
  const [error, fail] = useState("");
  const turn = (next: number) => { flip(false); move(next); };
  const right = Object.values(results).filter(Boolean).length;
  const note = notes[index];
  async function answer(known: boolean) {
    record({ ...results, [note.id]: known });
    api("notebook/" + note.id + "/recall", { known }).catch((problem) => fail(problem.message));
    turn(index + 1);
  }
  if (!note)
    return (
      <section className="panel stack study-end" aria-live="polite">
        <h2>{right === notes.length ? "You knew every card" : `You knew ${right} of ${notes.length}`}</h2>
        <p>{right === notes.length ? "Come back in a few days to check they’ve stuck." : "Iris will put the ones you missed first next time."}</p>
        <div className="tools"><button onClick={() => { record({}); turn(0); }}><RotateCcw aria-hidden="true" />Go again</button><button className="primary" onClick={close}>Back to notes</button></div>
      </section>
    );
  return (
    <section className="study stack" aria-label="Revision cards">
      <div className="row">
        <button onClick={close}><ArrowLeft />Back to notes</button>
        <strong>Card {index + 1} of {notes.length}</strong>
      </div>
      <TiltedCard
        key={note.id}
        className={"study-card note-" + note.color}
        containerHeight="min(420px, 58vh)" containerWidth="100%" imageHeight="100%" imageWidth="min(680px, 100%)"
        rotateAmplitude={7} scaleOnHover={1.01} radius={22} perspective={1200} glare={0.2} gyroscope={false} intro={false} showTooltip={false}
        flipped={flipped} onFlip={flip}
        altText={flipped ? "Showing the answer. Turn back to the question." : "Showing the question. Turn over for the answer."}
        backContent={<div className="study-face"><p>{note.body || "This note has no answer yet."}</p></div>}
      >
        <div className="study-face"><h2>{note.title}</h2><small>Select the card to turn it over</small></div>
      </TiltedCard>
      <p className="sr-only" aria-live="polite">{flipped ? note.body || "This note has no answer yet." : note.title}</p>
      <div className="row">
        <button disabled={index === 0} onClick={() => turn(index - 1)}><ArrowLeft />Previous card</button>
        <button className="primary" onClick={() => flip(!flipped)}>{flipped ? "Show question" : "Show answer"}</button>
        <button disabled={index === notes.length - 1} onClick={() => turn(index + 1)}>Next card<ArrowRight /></button>
      </div>
      {flipped && <div className="recall"><button onClick={() => void answer(false)}><RotateCcw aria-hidden="true" />Still learning</button><button className="primary" onClick={() => void answer(true)}><Check aria-hidden="true" />I knew it</button></div>}
      <progress aria-label="Cards answered" max={notes.length} value={Object.keys(results).length} />
      {error && <div role="alert">{error}</div>}
    </section>
  );
}

export default function Notebook() {
  const { data, error, reload } = useData<Note[]>("notebook");
  const [query, search] = useState("");
  const [editing, edit] = useState<Note | "new">();
  const [deck, study] = useState<Note[]>();
  const [filter, choose] = useState("all");
  const [subject, setSubject] = useState("");
  const [failure, fail] = useState("");
  const term = query.trim().toLowerCase();
  const found = data?.filter((note) => (!subject || note.subject === subject) && (note.title + " " + note.body + " " + note.subject).toLowerCase().includes(term));
  const notes = found?.filter((note) => filter === "all" || (filter === "practice" ? needsPractice(note) : note.pinned));
  const subjects = [...new Set<string>((data ?? []).map((note) => note.subject).filter(Boolean))].sort();
  /** Missed cards first, then new ones, then the ones already known. */
  const start = (shuffled: boolean) => study(shuffled ? [...notes!].sort(() => Math.random() - 0.5) : [...notes!].sort((a, b) => Number(a.lastKnown ?? 0.5) - Number(b.lastKnown ?? 0.5)));
  function save() {
    const text = notes!.map((note) => [note.title, note.subject && "Subject: " + note.subject, "", note.body].filter((line) => line !== "").join("\n")).join("\n\n----\n\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    link.download = "Iris notebook.txt";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  if (error) return <div role="alert">{error}</div>;
  if (deck) return <Study notes={deck} close={() => { study(undefined); reload(); }} />;
  return (
    <div className="stack">
      <div className="tools">
        <label className="search"><Search aria-hidden="true" /><input type="search" aria-label="Search notes" placeholder="Search notes" value={query} onChange={(e) => search(e.target.value)} /></label>
        {subjects.length > 0 && <select className="catalog-filter" aria-label="Filter by subject" value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">All subjects</option>{subjects.map((name) => <option key={name}>{name}</option>)}</select>}
        <button disabled={!notes?.length} onClick={() => start(false)}><Layers />Revise as cards</button>
        <button className="icon-button" disabled={!notes?.length} aria-label="Revise in random order" title="Revise in random order" onClick={() => start(true)}><Shuffle aria-hidden="true" /></button>
        <button className="icon-button" disabled={!notes?.length} aria-label="Download notes" title="Download notes" onClick={save}><Download aria-hidden="true" /></button>
        <button className="primary" onClick={() => edit("new")}><Plus />New note</button>
      </div>
      {failure && <div role="alert">{failure}</div>}
      {data && data.length > 0 && <>
        <div className="stats"><Stat label="Notes" value={data.length} /><Stat label="Cards you know" value={data.filter((note) => note.lastKnown).length} /><Stat label="To practise" value={data.filter(needsPractice).length} /></div>
        <Chips label="Filter notes" value={filter} choose={choose} options={[{ value: "all", name: "All", count: found!.length }, { value: "practice", name: "To practise", count: found!.filter(needsPractice).length }, { value: "pinned", name: "Pinned", count: found!.filter((note) => note.pinned).length }]} />
      </>}
      {!notes ? <Loading /> : !notes.length ? (
        data?.length ? <Empty title="No matching notes">Try a different word or filter.</Empty>
          : <Empty Icon={NotebookPen} title="Your notebook is empty">Write a question and its answer, then revise them as cards. Only you can see your notes.</Empty>
      ) : (
        <div className="cards">
          {notes.map((note) => (
            <Tilt key={note.id} className={"note note-" + note.color}>
              <div className="row"><h2>{note.title}</h2>{note.pinned && <Pin aria-label="Kept at the top" />}</div>
              {note.subject && <small>{note.subject}</small>}
              <p className="clamp">{note.body}</p>
              <small>{note.known + note.missed > 0 ? `Knew it ${note.known} of ${note.known + note.missed} times. ` : ""}Edited {when(note.updatedAt)}</small>
              <div className="row">
                <button aria-label={"Open " + note.title} onClick={() => edit(note)}>Open</button>
                <button className="icon-button" aria-label={"Delete " + note.title} onClick={async () => {
                  if (!confirm("Delete this note? This can’t be undone.")) return;
                  try { fail(""); await api("notebook/" + note.id, {}, "DELETE"); reload(); } catch (problem) { fail(because(problem)); }
                }}><Trash2 aria-hidden="true" /></button>
              </div>
            </Tilt>
          ))}
        </div>
      )}
      {editing && <Editor subjects={subjects} note={editing === "new" ? undefined : editing} close={() => edit(undefined)} saved={() => { edit(undefined); reload(); }} />}
    </div>
  );
}
