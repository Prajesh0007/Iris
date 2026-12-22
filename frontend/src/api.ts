import { useEffect, useState } from "react";
export type User = { id: string; name: string; email: string; role: "student" | "teacher" | "admin" };
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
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
        ? "The server took too long to respond. Try again."
        : "Iris could not reach the server. Check your connection and try again.",
    );
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => {
    if (response.status === 413)
      throw new ApiError(413, "The request is too large for this deployment. Choose a smaller attachment or shorten the content.");
    throw Error(
      response.status >= 500
        ? "The Iris account service is unavailable. Please contact your Iris administrator."
        : "The Iris API returned an unexpected response. Please contact your Iris administrator.",
    );
  });
  if (!response.ok) {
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
    set({ path });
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
export const when = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
