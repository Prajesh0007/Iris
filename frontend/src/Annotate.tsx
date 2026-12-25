import { useEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { ArrowLeft, Download, MessageSquarePlus, Trash2 } from "lucide-react";
import { api, because, useData } from "./api";
import { isPicture } from "./records";
import type { Row } from "./records";
import { Hold, Loading } from "./ui";

type Note = { id: string; page: number; x: number; y: number; body: string; author: string; mine: number };
type Spot = { page: number; x: number; y: number };

/** Draws each page once it is near the screen, so a long file opens quickly. */
function PdfPage({ file, number }: { file: any; number: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let task: any, stopped = false;
    const watcher = new IntersectionObserver(async ([entry]) => {
      if (!entry.isIntersecting) return;
      watcher.disconnect();
      const page = await file.getPage(number), ink = canvas.current;
      if (stopped || !ink) return;
      const base = page.getViewport({ scale: 1 });
      const view = page.getViewport({ scale: Math.min(3, (ink.parentElement!.clientWidth / base.width) * Math.min(2, devicePixelRatio)) });
      ink.width = view.width; ink.height = view.height;
      ink.style.aspectRatio = `${view.width} / ${view.height}`;
      task = page.render({ canvas: ink, viewport: view });
      task.promise.catch(() => {});
    }, { rootMargin: "600px" });
    watcher.observe(canvas.current!);
    return () => { stopped = true; watcher.disconnect(); task?.cancel(); };
  }, [file, number]);
  return <canvas ref={canvas} role="img" aria-label={"Page " + number} />;
}

/** A handed-in PDF or picture with comments pinned to it. */
export default function Annotate({ work, teacher, back }: { work: Row; teacher: boolean; back: () => void }) {
  const { data: notes = [], error, reload } = useData<Note[]>(`task-submissions/${work.id}/comments`);
  const [file, open] = useState<any>();
  const [failure, fail] = useState("");
  const [spot, place] = useState<Spot>();
  const [text, write] = useState("");
  const [chosen, choose] = useState("");
  const [busy, wait] = useState(false);
  const pdf = !isPicture(work.filename);
  useEffect(() => {
    if (!pdf) return;
    let active = true, task: any;
    (async () => {
      const library = await import("pdfjs-dist");
      library.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      const response = await fetch(`/api/task-submissions/${work.id}/download`);
      if (!response.ok) throw Error("Iris couldn’t open this file.");
      if (!active) return;
      task = library.getDocument({ data: await response.arrayBuffer(), useSystemFonts: true });
      const opened = await task.promise;
      if (active) open(opened);
    })().catch(() => { if (active) fail("This file couldn’t be shown here. Download it instead."); });
    return () => { active = false; void task?.destroy(); };
  }, [work.id, pdf]);
  const point = (page: number) => (event: MouseEvent<HTMLElement>) => {
    if (!teacher || (event.target as HTMLElement).closest("button")) return;
    const box = event.currentTarget.getBoundingClientRect();
    place({ page, x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) });
  };
  const sheet = (page: number, content: ReactNode) => (
    <div className={"sheet" + (teacher ? " pointing" : "")} key={page} onClick={point(page)}>
      {content}
      {notes.map((note, n) => note.page === page && <button key={note.id} className="pin" aria-pressed={chosen === note.id} aria-label={`Comment ${n + 1}: ${note.body}`} style={{ left: note.x * 100 + "%", top: note.y * 100 + "%" }} onClick={() => { choose(note.id); document.getElementById("note-" + note.id)?.scrollIntoView({ block: "nearest" }); }}>{n + 1}</button>)}
      {spot?.page === page && <i className="pin new" aria-hidden="true" style={{ left: spot.x * 100 + "%", top: spot.y * 100 + "%" }}>+</i>}
    </div>
  );
  const pages = pdf ? (file?.numPages ?? 0) : 1;
  return (
    <div className="stack annotate">
      <div className="tools"><button onClick={back}><ArrowLeft aria-hidden="true" />Assignments</button><a className="button" href={`/api/task-submissions/${work.id}/download`} download><Download aria-hidden="true" />{work.filename}</a></div>
      <h2>{work.name || work.email}</h2>
      {(error || failure) && <div role="alert">{error || failure}</div>}
      <div className="annotate-grid">
        <div className="sheets">
          {pdf ? !file && !failure ? <Loading>Opening the file…</Loading> : Array.from({ length: pages }, (_, n) => sheet(n + 1, <PdfPage file={file} number={n + 1} />))
            : sheet(1, <img src={`/api/task-submissions/${work.id}/picture`} alt={work.filename} />)}
        </div>
        <aside className="panel stack" aria-label="Comments">
          <h3>Comments</h3>
          {teacher && !spot && <p>Click the place you want to comment on.</p>}
          {/* The same thing without pointing at the page. */}
          {teacher && !spot && pages > 0 && <label>Or comment on a whole page<select value="" onChange={(e) => place({ page: Number(e.target.value), x: 0.03, y: 0.03 })}><option value="" disabled>Choose a page</option>{Array.from({ length: pages }, (_, n) => <option key={n} value={n + 1}>Page {n + 1}</option>)}</select></label>}
          {spot && <form className="stack" onSubmit={async (event) => {
            event.preventDefault();
            wait(true); fail("");
            try { await api(`task-submissions/${work.id}/comments`, { ...spot, body: text }); place(undefined); write(""); reload(); } catch (problem) { fail(because(problem)); } finally { wait(false); }
          }}>
            <label>Comment on page {spot.page}<textarea autoFocus required rows={3} maxLength={1000} value={text} onChange={(e) => write(e.target.value)} /></label>
            <div className="row"><button type="button" onClick={() => place(undefined)}>Cancel</button><button className="primary" disabled={busy}><MessageSquarePlus aria-hidden="true" />Add comment</button></div>
          </form>}
          {!notes.length && !teacher && <p>No comments yet.</p>}
          <ol className="notes">{notes.map((note, n) => (
            <li key={note.id} id={"note-" + note.id} className={chosen === note.id ? "is-chosen" : ""}><b aria-hidden="true">{n + 1}</b><span>{note.body}<small>{note.author}{pages > 1 && ", page " + note.page}</small></span>
              {teacher && Boolean(note.mine) && <Hold className="icon-button" aria-label={"Delete comment " + (n + 1)} ask="Delete this comment?" act={async () => { try { fail(""); await api("file-comments/" + note.id, {}, "DELETE"); reload(); } catch (problem) { fail(because(problem)); } }}><Trash2 aria-hidden="true" /></Hold>}
            </li>
          ))}</ol>
        </aside>
      </div>
    </div>
  );
}
