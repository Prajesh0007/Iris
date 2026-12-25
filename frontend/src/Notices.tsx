import { useEffect, useRef, useState } from "react";
import { Eye, ImagePlus, PanelTop, Pencil, Pin, Trash2 } from "lucide-react";
import { api, when, because } from "./api";
import { Audience } from "./Composer";
import { useFeatures } from "./features";
import { shrink } from "./photos";
import { audience, Records, sharedWith } from "./records";
import type { Row } from "./records";
import { Chips, Hold, Section, Switch } from "./ui";

function NoticeForm({ row, picture, setPicture }: { row?: Row; picture?: string | null; setPicture: (value?: string | null) => void }) {
  const upgraded = useFeatures();
  const [error, fail] = useState("");
  useEffect(() => setPicture(undefined), []);
  const shown = picture === undefined ? (row?.hasImage ? `/api/notices/${row.id}/image` : "") : picture;
  return (
    <>
      <Section title="Message" about="Everyone you choose gets a notification.">
        <label>Title<input name="title" required maxLength={200} defaultValue={row?.title} /></label>
        <label>Message<textarea name="description" required maxLength={8000} rows={6} defaultValue={row?.description} /></label>
      </Section>
      <Section title="Who sees it" about="Urgent notices stand out in red, important ones in amber.">
        <div className="split">
          <Audience value={row ? (row.classIds?.[0] ?? "all") : ""} />
          <label>Importance<select name="priority" defaultValue={row?.priority ?? "normal"}><option value="normal">Normal</option><option value="important">Important</option><option value="urgent">Urgent</option></select></label>
        </div>
      </Section>
      {upgraded && <>
        <Section title="Picture" about="A poster, a map or a photo. It’s made smaller automatically.">
          {shown && <img className="attached" src={shown} alt="Picture for this notice" />}
          <div className="tools">
            <label className="button file-button"><ImagePlus aria-hidden="true" />{shown ? "Change picture" : "Add picture"}<input type="file" accept="image/*" className="sr-only" onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              try { fail(""); setPicture(await shrink(file, 1600, 650_000)); } catch (problem) { fail(because(problem)); }
            }} /></label>
            {shown && <button type="button" onClick={() => setPicture("")}><Trash2 aria-hidden="true" />Remove picture</button>}
          </div>
          {error && <div role="alert">{error}</div>}
        </Section>
        <Section title="How long it stays" about="Tidy notices are read more often.">
          <Switch name="pinned" title="Keep at the top" defaultChecked={row?.pinned}>Pinned notices show before newer ones.</Switch>
          <label>Hide after (optional)<input type="date" name="expiresOn" defaultValue={row?.expiresOn ?? ""} /><small>Students stop seeing it after this day. You still can.</small></label>
        </Section>
      </>}
    </>
  );
}

export default function Notices({ teacher }: { teacher: boolean }) {
  const [filter, choose] = useState("all");
  const [picture, setPicture] = useState<string | null>();
  // Notices count as read once they have been on screen for a moment.
  const [fresh, setFresh] = useState<string[]>([]);
  const reported = useRef(new Set<string>());
  const pending = useRef<string[]>([]);
  useEffect(() => {
    if (teacher) return;
    const timer = setInterval(() => {
      const onScreen = (id: string) => {
        const box = document.getElementById("notice-" + id)?.getBoundingClientRect();
        return Boolean(box && box.top < innerHeight && box.bottom > 0);
      };
      const ids = pending.current.filter((id) => !reported.current.has(id) && onScreen(id)).slice(0, 200);
      if (!ids.length || document.hidden) return;
      ids.forEach((id) => reported.current.add(id));
      setFresh((current) => [...current, ...ids]);
      api("notices/read", { ids }).catch(() => ids.forEach((id) => reported.current.delete(id)));
    }, 1500);
    return () => clearInterval(timer);
  }, [teacher]);
  const unread = (row: Row) => !teacher && (row.read === false || fresh.includes(row.id));
  const kinds: Record<string, (row: Row) => boolean> = {
    all: () => true, unread, pinned: (row) => row.pinned, important: (row) => row.priority !== "normal",
  };
  return (
    <Records
      path="notices" noun="notice" Icon={PanelTop} teacher={teacher}
      empty={teacher ? "Post a notice to everyone or to one class." : "Announcements from your school will appear here."}
      text={(row) => [row.title, row.description, row.author, row.priority].join(" ")}
      loaded={(rows) => { pending.current = rows.filter((row) => row.read === false).map((row) => row.id); }}
      form={(row) => <NoticeForm row={row} picture={picture} setPicture={setPicture} />}
      body={(f, row) => {
        const image = picture === undefined ? (row ? null : undefined) : picture;
        return {
          title: f.get("title"), description: f.get("description"), classId: audience(f), priority: f.get("priority"), pinned: f.has("pinned"),
          expiresOn: f.get("expiresOn") || null, ...(image === undefined ? {} : { image }),
        };
      }}
      keep={kinds[filter]}
      filters={(rows) => <Chips label="Filter notices" value={filter} choose={choose} options={[
        { value: "all", name: "All", count: rows.length },
        ...(teacher ? [] : [{ value: "unread", name: "New", count: rows.filter(unread).length }]),
        { value: "important", name: "Important and urgent", count: rows.filter(kinds.important).length },
        { value: "pinned", name: "Pinned", count: rows.filter(kinds.pinned).length },
      ]} />}
    >
      {(rows, { remove, edit }) => rows.map((row) => (
        <article id={"notice-" + row.id} className={"panel stack notice priority-" + row.priority} key={row.id}>
          <div className="row">
            <h2>{row.pinned && <Pin aria-label="Pinned" />}{row.title}</h2>
            {unread(row) && <span className="pill good">New</span>}
            {row.priority !== "normal" && <span className={"pill " + (row.priority === "urgent" ? "danger" : "warning")}>{row.priority === "urgent" ? "Urgent" : "Important"}</span>}
            {teacher && !row.locked && <span className="editor-tools">
              <button className="icon-button" aria-label={"Edit " + row.title} onClick={() => edit(row)}><Pencil aria-hidden="true" /></button>
              <Hold className="icon-button" aria-label={"Delete " + row.title} ask="Delete this notice for everyone?" act={() => remove(row)}><Trash2 aria-hidden="true" /></Hold>
            </span>}
          </div>
          <p>{row.description}</p>
          {row.hasImage && <a href={`/api/notices/${row.id}/image`} target="_blank" rel="noreferrer"><img className="attached" src={`/api/notices/${row.id}/image`} alt={"Picture for " + row.title} loading="lazy" /></a>}
          <div className="row">
            <small>{[row.author, row.date && when(row.date), teacher && sharedWith(row), row.expiresOn && "until " + new Date(row.expiresOn + "T00:00").toLocaleDateString()].filter(Boolean).join(", ")}</small>
            {teacher && row.readers !== undefined && <small className="timing"><Eye aria-hidden="true" />Seen by {row.readers}</small>}
          </div>
        </article>
      ))}
    </Records>
  );
}
