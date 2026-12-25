import { locale } from "./language";
import { useEffect, useState } from "react";
export type User = { id: string; name: string; email: string; role: "student" | "teacher" | "admin" | "parent" };
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
/** What to tell the person. Anything can be thrown, not only an Error. */
export const because = (problem: unknown) => (problem instanceof Error ? problem.message : "Something went wrong. Try again.");
/** Set by the administrator's screen. Asks for the password again, and fails when the person cancels. */
export const identity: { confirm?: () => Promise<void> } = {};
const tooSlow = "The server took too long to respond. Try again.";
export async function api<T = any>(
  path: string,
  data?: unknown,
  method = data === undefined ? "GET" : "POST",
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    headers: {
      "X-Iris": "1",
      ...(data !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: JSON.stringify(data),
    cache: "no-store",
    signal,
  }).catch(() => {
    throw Error(
      signal?.aborted
        ? tooSlow
        : "Iris could not reach the server. Check your connection and try again.",
    );
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => {
    // The time limit also covers reading the body, after the status has arrived.
    if (signal?.aborted) throw Error(tooSlow);
    if (response.status === 413)
      throw new ApiError(413, "The request is too large for this deployment. Choose a smaller attachment or shorten the content.");
    throw Error(
      response.status >= 500
        ? "The Iris account service is unavailable. Please contact your Iris administrator."
        : "The Iris API returned an unexpected response. Please contact your Iris administrator.",
    );
  });
  if (!response.ok) {
    if (response.status === 428 && identity.confirm) {
      await identity.confirm();
      return api(path, data, method, signal);
    }
    if (response.status === 401 && !path.startsWith("auth/"))
      window.dispatchEvent(new Event("signed-out"));
    throw new ApiError(response.status, result?.error || "Request failed");
  }
  return result;
}
export function useData<T = any[]>(path: string) {
  const [revision, refresh] = useState(0);
  const [state, set] = useState<{ path: string; data?: T; error?: string }>({
    path,
  });
  useEffect(() => {
    let active = true;
    if (!path) return;
    // Keep showing the current records while the same list is refreshed.
    set((current) => (current.path === path ? { path, data: current.data } : { path }));
    api<T>(path).then(
      (data) => {
        if (active) set({ path, data });
      },
      (e) => {
        if (active) set({ path, error: e.message });
      },
    );
    return () => {
      active = false;
    };
  }, [path, revision]);
  return {
    ...(state.path === path ? state : { data: undefined, error: undefined }),
    reload: () => refresh((v) => v + 1),
  };
}
/** A list that arrives with everything current. Older records are added page by page, or found by name on the server. */
export function usePaged<T extends { id: string }>(path: string, query = "", size = 30) {
  const base = useData<T[]>(path);
  const [older, add] = useState<T[]>([]);
  const [found, find] = useState<T[]>([]);
  const [pages, turn] = useState(0);
  const [ended, end] = useState(false);
  const [busy, wait] = useState(false);
  const [failure, fail] = useState("");
  const term = query.trim();
  useEffect(() => {
    find([]);
    // Fewer records than one page means that the browser already has them all.
    if (term.length < 2 || !base.data || base.data.length < size || ended) return;
    const timer = setTimeout(() => { api<T[]>(path + "?search=" + encodeURIComponent(term)).then(find, () => {}); }, 350);
    return () => clearTimeout(timer);
  }, [term, path, base.data, ended]);
  const seen = new Set<string>();
  return {
    data: base.data && [...base.data, ...older, ...found].filter((row) => !seen.has(row.id) && seen.add(row.id)),
    error: base.error ?? (failure || undefined),
    reload: () => { add([]); turn(0); end(false); fail(""); base.reload(); },
    busy,
    more: !base.data || base.data.length < size || ended ? undefined : async () => {
      wait(true); fail("");
      try {
        const rows = await api<T[]>(`${path}?older=${(pages + 1) * size}`);
        add([...older, ...rows]); turn(pages + 1); end(rows.length < size);
      } catch (problem) { fail(because(problem)); } finally { wait(false); }
    },
  };
}
export async function download(path: string) {
  // The browser sends the session cookie and streams the file straight to disk.
  const link = document.createElement("a");
  link.href = "/api/" + path;
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}
export const percent = (score: number, maximum: number) => Math.round((score * 100) / maximum);
export const when = (value: string) =>
  new Date(value).toLocaleString(locale(), {
    dateStyle: "medium",
    timeStyle: "short",
  });
