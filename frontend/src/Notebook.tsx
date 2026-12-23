import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Layers, NotebookPen, Pin, Plus, Search, Trash2 } from "lucide-react";
import { api, useData, when } from "./api";
import TiltedCard from "./vendor/react-bits/TiltedCard";
import { Empty, Loading, Modal, Tilt } from "./ui";

const colors = { plain: "Plain", mist: "Light grey", stone: "Grey", iris: "Light blue", sky: "Blue" } as const;
type Note = { id: string; title: string; body: string; color: keyof typeof colors; pinned: boolean; updatedAt: string };

function Editor({ note, close, saved }: { note?: Note; close: () => void; saved: () => void }) {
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
        title: data.get("title"), body: data.get("body"), color: data.get("color"), pinned: data.has("pinned"),
      }, note ? "PUT" : "POST");
      saved();
    } catch (problem) {
      fail(problem.message); wait(false);
    }
  }
  return (
    <Modal title={note ? "Edit note" : "New note"} busy={busy} close={leave}>
      <form className="stack" ref={form} onSubmit={save}>
        <h2>{note ? "Edit note" : "New note"}</h2>
        <label>Title or question<input name="title" required maxLength={200} defaultValue={note?.title} autoFocus /></label>
        <label>Note or answer<textarea name="body" rows={9} maxLength={20000} defaultValue={note?.body} /></label>
        <fieldset className="swatches">
          <legend>Colour</legend>
          {Object.entries(colors).map(([value, name]) => (
            <label key={value} className={"swatch note-" + value}>
              <input type="radio" name="color" value={value} defaultChecked={value === (note?.color ?? "plain")} />{name}
            </label>
          ))}
        </fieldset>
        <label className="option"><input type="checkbox" name="pinned" defaultChecked={note?.pinned} />Keep at the top</label>
        {error && <div role="alert">{error}</div>}
        <div className="row"><button type="button" onClick={leave} disabled={busy}>Cancel</button><button className="primary" disabled={busy}>Save note</button></div>
      </form>
    </Modal>
  );
}

function Study({ notes, close }: { notes: Note[]; close: () => void }) {
  const [index, move] = useState(0);
  const [flipped, flip] = useState(false);
  const note = notes[index];
  const turn = (next: number) => { flip(false); move(next); };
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
    </section>
  );
}

export default function Notebook() {
  const { data, error, reload } = useData<Note[]>("notebook");
  const [query, search] = useState("");
  const [editing, edit] = useState<Note | "new">();
  const [studying, study] = useState(false);
  const [failure, fail] = useState("");
  const term = query.trim().toLowerCase();
  const notes = data?.filter((note) => (note.title + " " + note.body).toLowerCase().includes(term));
  if (error) return <div role="alert">{error}</div>;
  if (studying && notes?.length) return <Study notes={notes} close={() => study(false)} />;
  return (
    <div className="stack">
      <div className="tools">
        <label className="search"><Search aria-hidden="true" /><input type="search" aria-label="Search notes" placeholder="Search notes" value={query} onChange={(e) => search(e.target.value)} /></label>
        <button disabled={!notes?.length} onClick={() => study(true)}><Layers />Revise as cards</button>
        <button className="primary" onClick={() => edit("new")}><Plus />New note</button>
      </div>
      {failure && <div role="alert">{failure}</div>}
      {!notes ? <Loading /> : !notes.length ? (
        term ? <Empty title="No matching notes">Try a different word.</Empty>
          : <Empty Icon={NotebookPen} title="Your notebook is empty">Write a question and its answer, then revise them as cards. Only you can see your notes.</Empty>
      ) : (
        <div className="cards">
          {notes.map((note) => (
            <Tilt key={note.id} className={"note note-" + note.color}>
              <div className="row"><h2>{note.title}</h2>{note.pinned && <Pin aria-label="Kept at the top" />}</div>
              <p className="clamp">{note.body}</p>
              <small>Edited {when(note.updatedAt)}</small>
              <div className="row">
                <button aria-label={"Open " + note.title} onClick={() => edit(note)}>Open</button>
                <button className="icon-button" aria-label={"Delete " + note.title} onClick={async () => {
                  if (!confirm("Delete this note? This can’t be undone.")) return;
                  try { fail(""); await api("notebook/" + note.id, {}, "DELETE"); reload(); } catch (problem) { fail(problem.message); }
                }}><Trash2 aria-hidden="true" /></button>
              </div>
            </Tilt>
          ))}
        </div>
      )}
      {editing && <Editor note={editing === "new" ? undefined : editing} close={() => edit(undefined)} saved={() => { edit(undefined); reload(); }} />}
    </div>
  );
}
