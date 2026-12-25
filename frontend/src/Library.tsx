import { useState } from "react";
import { BookOpen, Download, ExternalLink, FileText, Image, Link2, Star, Trash2, Video } from "lucide-react";
import { api, useData, when, because } from "./api";
import { Audience } from "./Composer";
import { Discussion } from "./Discussion";
import { useFeatures } from "./features";
import { shrink } from "./photos";
import { attachment, audience, isPicture, Records, sharedWith, size, useLimit } from "./records";
import type { Row } from "./records";
import { Chips, Hold, Section, Tilt } from "./ui";

const kindOf = (row: Row) => (row.url ? "link" : isPicture(row.filename) ? "picture" : "document");
const icons = { link: Link2, picture: Image, document: FileText };
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

function ResourceForm({ limit, known }: { limit: number; known: string[] }) {
  const upgraded = useFeatures();
  const [source, choose] = useState<"file" | "link">("file");
  return (
    <>
      <Section title="What you’re sharing" about="Notes, slides, a worksheet, a picture or a link to a video.">
        {upgraded && <Chips<"file" | "link"> label="Kind of resource" value={source} choose={choose} options={[{ value: "file", name: "File or picture" }, { value: "link", name: "Link" }]} />}
        {source === "file"
          ? <label>File, up to {limit / 1_000_000} MB<input type="file" required name="file" /><small>Large photos are made smaller automatically.</small></label>
          : <label>Web address<input type="url" name="url" required pattern="https?://.*" maxLength={1000} placeholder="https://…" /></label>}
        <label>Title<input name="title" required maxLength={200} /></label>
        <label>Description (optional)<textarea name="description" maxLength={8000} rows={3} /></label>
      </Section>
      <Section title="Where it goes" about="Resources with the same topic sit together on one shelf.">
        <div className="split">
          <Audience />
          <label>Topic (optional)<input name="topic" maxLength={80} list="known-topics" placeholder="Unit 3" /><datalist id="known-topics">{known.map((topic) => <option key={topic} value={topic} />)}</datalist></label>
        </div>
      </Section>
    </>
  );
}

/** A photo from a phone is often over the limit, so pictures are redrawn smaller first. */
export async function fileOrPhoto(f: FormData, limit: number) {
  const file = f.get("file") as File;
  if (file?.type.startsWith("image/") && file.type !== "image/gif" && file.size > Math.min(limit, 1_200_000))
    return { filename: file.name.replace(/\.\w+$/, "") + ".jpg", data: await shrink(file, 2200, Math.min(limit, 1_200_000)) };
  return attachment(f, limit);
}

export default function Library({ teacher }: { teacher: boolean }) {
  const limit = useLimit();
  const upgraded = useFeatures();
  const topics = useData<Row[]>("notes");
  const [filter, choose] = useState("all");
  const [order, sort] = useState("newest");
  const [stars, setStars] = useState<Record<string, boolean>>({});
  const [error, fail] = useState("");
  const known = [...new Set((topics.data ?? []).map((row) => row.topic).filter(Boolean))] as string[];
  const saved = (row: Row) => stars[row.id] ?? row.saved;
  const keep = (row: Row) => filter === "all" || (filter === "saved" ? saved(row) : kindOf(row) === filter);
  async function star(row: Row) {
    const next = !saved(row);
    setStars((current) => ({ ...current, [row.id]: next }));
    try { fail(""); await api(`notes/${row.id}/saved`, { saved: next }, "PUT"); }
    catch (problem) { setStars((current) => ({ ...current, [row.id]: !next })); fail(because(problem)); }
  }
  return (
    <>
      {error && <div role="alert">{error}</div>}
      <Records
        path="notes" noun="resource" Icon={BookOpen} teacher={teacher} refresh={topics.reload}
        empty={teacher ? "Upload a file or add a link to share it with a class." : "Materials your teachers share will appear here."}
        text={(row) => [row.title, row.description, row.filename, row.url, row.topic, row.author].join(" ")}
        extra={<select className="catalog-filter" aria-label="Sort resources" value={order} onChange={(e) => sort(e.target.value)}><option value="newest">Newest first</option><option value="title">By title</option></select>}
        form={() => <ResourceForm limit={limit} known={known} />}
        body={async (f) => ({ title: f.get("title"), description: f.get("description"), topic: f.get("topic"), classId: audience(f), ...(f.has("url") ? { url: String(f.get("url")).trim() } : { file: await fileOrPhoto(f, limit) }) })}
        keep={keep}
        filters={(rows) => <Chips label="Filter resources" value={filter} choose={choose} options={[
          { value: "all", name: "All", count: rows.length },
          ...(["document", "picture", "link"] as const).map((kind) => ({ value: kind, name: { document: "Documents", picture: "Pictures", link: "Links" }[kind], count: rows.filter((row) => kindOf(row) === kind).length })).filter((option) => option.count || option.value === filter),
          ...(upgraded ? [{ value: "saved", name: "Starred", count: rows.filter(saved).length }] : []),
        ]} />}
      >
        {(all, { remove }) => {
          const rows = order === "title" ? [...all].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })) : all;
          const groups = [...new Set(rows.map((row) => row.topic || ""))].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b, undefined, { numeric: true }));
          return groups.map((topic) => (
            <section key={topic} className="shelf">
              <h2>{topic || (groups.length > 1 ? "Other materials" : "Materials")}</h2>
              <div className="cards">
                {rows.filter((row) => (row.topic || "") === topic).map((row) => {
                  const kind = kindOf(row);
                  const Icon = row.url && /youtu|vimeo/.test(row.url) ? Video : icons[kind];
                  return (
                    <Tilt key={row.id} className="resource">
                      {kind === "picture" ? <a href={`/api/notes/${row.id}/picture`} target="_blank" rel="noreferrer"><img className="cover-picture" src={`/api/notes/${row.id}/picture`} alt={row.title} loading="lazy" /></a> : <span className="cover-icon" aria-hidden="true"><Icon /></span>}
                      <div className="row"><h3>{row.title}</h3>{upgraded && <button className="icon-button star" aria-pressed={Boolean(saved(row))} aria-label={"Star " + row.title} onClick={() => void star(row)}><Star aria-hidden="true" /></button>}</div>
                      {row.description && <p className="clamp">{row.description}</p>}
                      <small>{[row.author, size(row.size), row.date && when(row.date), teacher && sharedWith(row)].filter(Boolean).join(", ")}</small>
                      <div className="row">
                        {row.url ? <a className="button" href={row.url} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />{host(row.url)}</a>
                          : <a className="button" href={"/api/notes/" + row.id + "/download"} download><Download aria-hidden="true" />{row.filename}</a>}
                        {teacher && !row.locked && <Hold className="icon-button" aria-label={"Delete " + row.title} ask="Delete this resource for everyone?" act={() => remove(row)}><Trash2 aria-hidden="true" /></Hold>}
                      </div>
                      <Discussion topic="note" id={row.id} count={row.messages} />
                    </Tilt>
                  );
                })}
              </div>
            </section>
          ));
        }}
      </Records>
    </>
  );
}
