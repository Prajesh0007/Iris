import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, Plus, RefreshCw, Search } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, useData, usePaged, because } from "./api";
import { Empty, Loading } from "./ui";

export type Row = Record<string, any>;
export async function attachment(f: FormData, limit: number) {
  const file = f.get("file") as File;
  if (!file?.name) return null;
  if (!file.size || file.size > limit) throw Error(`Choose a file that isn’t empty, up to ${limit / 1_000_000} MB.`);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("Iris couldn’t read that file. Choose it again."));
    reader.readAsDataURL(file);
  });
  return { filename: file.name, data };
}
export const audience = (f: FormData) => (f.get("classId") === "all" ? null : f.get("classId"));
export const size = (bytes?: number) => (!bytes ? "" : bytes < 1_000_000 ? Math.max(1, Math.round(bytes / 1000)) + " KB" : (bytes / 1_000_000).toFixed(1) + " MB");
export const useLimit = () => useData<{ maxUploadBytes: number }>("config").data?.maxUploadBytes ?? 3_000_000;
export const sharedWith = (row: Row) => (row.audience?.length ? "For " + row.audience.join(", ") : "For everyone");
export const isPicture = (name?: string | null) => /\.(jpe?g|png|gif|webp)$/i.test(name ?? "");

/** Search, refresh, an optional add form and the records, shared by every list page. */
export function Records({ path, noun, Icon, teacher, form, body, text, children, extra, filters, keep, refresh, empty, loaded, paged }: {
  path: string;
  noun: string;
  Icon: LucideIcon;
  teacher: boolean;
  form: (row?: Row) => ReactNode;
  body: (f: FormData, row?: Row) => unknown | Promise<unknown>;
  text: (row: Row) => string;
  children: (rows: Row[], tools: { remove: (row: Row, question: string) => void; edit: (row: Row) => void; reload: () => void }) => ReactNode;
  extra?: ReactNode;
  /** Filter buttons, given everything that matches the search. */
  filters?: (rows: Row[]) => ReactNode;
  keep?: (row: Row) => boolean;
  refresh?: () => void;
  empty: string;
  loaded?: (rows: Row[]) => void;
  /** The server sends older records page by page. */
  paged?: boolean;
}) {
  const [query, search] = useState("");
  const { data, error, reload, more, busy: turning } = usePaged<Row & { id: string }>(path, query, paged ? 30 : Infinity);
  const [open, show] = useState<Row | "new">();
  const [failure, fail] = useState("");
  const [busy, wait] = useState(false);
  const editing = open && open !== "new" ? open : undefined;
  const plural = noun === "class" ? "classes" : noun + "s";
  const term = query.trim().toLowerCase();
  const found = data?.filter((row) => text(row).toLowerCase().includes(term));
  const rows = keep ? found?.filter(keep) : found;
  if (data) loaded?.(data);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    wait(true); fail("");
    try {
      await api(editing ? path + "/" + editing.id : path, await body(values, editing), editing ? "PUT" : "POST");
      show(undefined); reload(); refresh?.();
    } catch (problem) { fail(because(problem)); } finally { wait(false); }
  }
  async function remove(row: Row, question: string) {
    if (!confirm(question)) return;
    try { fail(""); await api(path + "/" + row.id, {}, "DELETE"); reload(); } catch (problem) { fail(because(problem)); }
  }
  if (open)
    return (
      <form key={editing?.id ?? "new"} className="stack record-form" onSubmit={save}>
        <div className="row composer-head">
          <button type="button" onClick={() => { show(undefined); fail(""); }}><ArrowLeft aria-hidden="true" />Cancel</button>
          <h2>{editing ? "Edit " : "New "}{noun}</h2>
        </div>
        {form(editing)}
        {failure && <div role="alert">{failure}</div>}
        <div className="row composer-footer"><small>{editing ? "Changes show straight away." : ""}</small><button className="primary" disabled={busy}>Save</button></div>
      </form>
    );
  return (
    <div className="stack">
      <div className="tools">
        <label className="search"><Search aria-hidden="true" /><input type="search" aria-label={"Search " + plural} placeholder={"Search " + plural} value={query} onChange={(e) => search(e.target.value)} /></label>
        {extra}
        <button className="icon-button" title="Refresh" aria-label="Refresh" onClick={() => { reload(); refresh?.(); }}><RefreshCw aria-hidden="true" /></button>
        {teacher && <button className="primary" onClick={() => { show("new"); fail(""); }}><Plus aria-hidden="true" />Add {noun}</button>}
      </div>
      {found && data!.length > 0 && filters?.(found)}
      {(error || failure) && <div role="alert">{error || failure}</div>}
      {!rows && !error && <Loading />}
      {data?.length === 0 && <Empty Icon={Icon} title={"No " + plural + " yet"}>{empty}</Empty>}
      {data && data.length > 0 && rows?.length === 0 && <p>{term ? `No ${plural} match “${query}”.` : `No ${plural} here.`}</p>}
      {rows && rows.length > 0 && children(rows, { remove, reload, edit: (row) => { show(row); fail(""); window.scrollTo({ top: 0 }); } })}
      {more && <div><button disabled={turning} onClick={() => void more()}>{turning ? "Loading…" : "Show older"}</button></div>}
    </div>
  );
}
