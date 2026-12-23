import { useEffect, useRef } from "react";
import { api, useData } from "./api";

export const languages = { python: "Python", javascript: "JavaScript", java: "Java", cpp: "C++", c: "C" } as const;
export type Language = keyof typeof languages;
export type Outcome = { output: string; error: string; seconds: number };
export type CodeTest = { input: string; output: string; hidden?: boolean };

/** The languages this Iris can run. C, C++ and Java need a compiler service. */
export function useLanguages() {
  return useData<{ languages: Language[] }>("compiler").data?.languages ?? ["python", "javascript"];
}

/** Spaces at line ends and a final blank line never decide a mark. */
const tidy = (text: string) => text.replace(/\r/g, "").split("\n").map((line) => line.trimEnd()).join("\n").trimEnd();
export const passes = (test: CodeTest, result: Outcome) => !result.error && tidy(result.output) === tidy(test.output);

/** A sandboxed frame without an origin, so programs in it cannot read Iris or act as the person signed in. */
function openFrame() {
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts");
  frame.hidden = true;
  frame.title = "Code runner";
  frame.src = "/runner/index.html";
  const waiting = new Map<number, { settle: (result: Outcome) => void; started?: () => void }>();
  let next = 0;
  let loaded!: () => void;
  const ready = new Promise<void>((resolve, reject) => {
    loaded = resolve;
    setTimeout(() => reject(Error("The code runner couldn’t load. Check your connection, then reload the page.")), 20000);
  });
  // Reported when a program is run, not as an unhandled error on the page.
  ready.catch(() => {});
  const listen = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    if (event.data.loaded) return loaded();
    const job = waiting.get(event.data.id);
    if (event.data.running) job?.started?.();
    if (event.data.done) {
      waiting.delete(event.data.id);
      job?.settle({ output: event.data.output, error: event.data.error, seconds: event.data.seconds });
    }
  };
  window.addEventListener("message", listen);
  document.body.append(frame);
  return {
    async run(language: Language, code: string, input: string, started?: () => void) {
      await ready;
      const id = ++next;
      return new Promise<Outcome>((settle) => {
        waiting.set(id, { settle, started });
        frame.contentWindow!.postMessage({ id, language, code, input }, "*");
      });
    },
    close() {
      window.removeEventListener("message", listen);
      frame.remove();
    },
  };
}

async function compile(language: Language, code: string, input: string): Promise<Outcome> {
  const { id } = await api<{ id: string }>("compiler/run", { language, code, input });
  for (let wait = 0; wait < 30; wait++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const result = await api<Outcome & { done: boolean }>("compiler/run/" + id);
    if (result.done) return result;
  }
  throw Error("The compiler took too long. Try again.");
}

export function useRunner() {
  const frame = useRef<ReturnType<typeof openFrame>>(undefined);
  useEffect(() => () => { frame.current?.close(); frame.current = undefined; }, []);
  return async (language: Language, code: string, input: string, started?: () => void) => {
    if (language !== "python" && language !== "javascript") return compile(language, code, input);
    return (frame.current ??= openFrame()).run(language, code, input, started);
  };
}
