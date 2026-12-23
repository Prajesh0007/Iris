// Runs one program at a time and reports what it printed.
const LIMIT = 100000;
let python, clang;

const HARNESS = `
import io, sys, traceback
def iris_run(code, text):
    class Output(io.StringIO):
        def write(self, value):
            if self.tell() > ${LIMIT}:
                raise RuntimeError("Too much output")
            return super().write(value)
    out, error, streams = Output(), "", (sys.stdin, sys.stdout, sys.stderr)
    sys.stdin, sys.stdout, sys.stderr = io.StringIO(text), out, out
    try:
        exec(compile(code, "main.py", "exec"), {"__name__": "__main__"})
    except SystemExit:
        pass
    except BaseException as problem:
        # Leave out the frame that belongs to this harness.
        error = "".join(traceback.format_exception(type(problem), problem, problem.__traceback__.tb_next))
    finally:
        sys.stdin, sys.stdout, sys.stderr = streams
    return [out.getvalue(), error]
iris_run
`;

async function loadPython() {
  // Pyodide turns away classic workers, which it recognises by this function. Everything
  // it needs is loaded with import(), so it runs here once the function is gone.
  self.importScripts = undefined;
  const { loadPyodide } = await import("./pyodide.mjs");
  const runtime = await loadPyodide({ indexURL: new URL(".", import.meta.url).href });
  return runtime.runPython(HARNESS);
}

const show = (value) => {
  if (typeof value === "string") return value;
  if (value instanceof Error) return String(value);
  try { return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value); } catch { return String(value); }
};

async function runJavaScript(code, input) {
  let output = "";
  const write = (text) => {
    if (output.length > LIMIT) throw Error("Too much output");
    output += text;
  };
  const print = (...values) => write(values.map(show).join(" ") + "\n");
  const lines = input.split("\n");
  const readline = () => lines.shift() ?? "";
  // Enough of Node for the usual ways of reading input.
  const listen = (parts) => {
    const target = { on(event, act) { if (event in parts) queueMicrotask(() => parts[event](act)); return target; }, close() {}, setEncoding() {}, resume() {} };
    return target;
  };
  const stdin = listen({ data: (act) => act(input), end: (act) => queueMicrotask(act) });
  const all = input.replace(/\n$/, "").split("\n");
  const modules = {
    fs: { readFileSync: () => input },
    readline: { createInterface: () => listen({ line: (act) => all.forEach((line) => act(line)), close: (act) => queueMicrotask(act) }) },
  };
  const require = (name) => modules[name.replace("node:", "")] ?? (() => { throw Error(`"${name}" is not available here.`); })();
  const process = { stdin, stdout: { write }, argv: [], env: {} };
  const console = { log: print, info: print, error: print, warn: print, debug: print, table: print };
  let error = "";
  try {
    const Program = Object.getPrototypeOf(async function () {}).constructor;
    await new Program("console", "require", "process", "prompt", "readline", code)(console, require, process, readline, readline);
    await new Promise((resolve) => setTimeout(resolve, 0));
  } catch (problem) {
    error = String(problem);
  }
  return [output, error];
}

self.onmessage = async ({ data }) => {
  if (data.prepare) {
    try {
      if (data.prepare === "python") await (python ??= loadPython());
      else if (data.prepare !== "javascript") {
        // Compiling anything downloads the compiler, so the first real program doesn't wait for it on the clock.
        const { program, error } = await (await (clang ??= import("./clang.js"))).compile("c", "int main(void) { return 0; }");
        if (!program) throw Error(error);
      }
      self.postMessage({ ready: true });
    } catch (problem) {
      setTimeout(() => { throw problem; });
    }
    return;
  }
  const { id, language, code, input } = data;
  let result;
  // Compiling has its own, longer limit. The program's time starts here.
  const running = () => self.postMessage({ id, running: true });
  if (language === "c" || language === "cpp") {
    const { compile, execute } = await clang;
    const built = await compile(language, code);
    if (!built.program) result = ["", built.error];
    else {
      running();
      result = await execute(built.program, input, LIMIT);
    }
  } else if (language === "python") {
    running();
    const proxy = (await python)(code, input);
    result = proxy.toJs();
    proxy.destroy();
  } else {
    running();
    result = await runJavaScript(code, input);
  }
  self.postMessage({ id, output: result[0], error: result[1] });
};
