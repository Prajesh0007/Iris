// Compiles C and C++ to WebAssembly with Clang, then runs the result with only a
// clock, random numbers, input and output. There is no file system or network.
import { runClang } from "./clang/bundle.js";

const HEADERS = "algorithm array bitset cassert cctype climits cmath complex cstdint cstdio cstdlib cstring ctime deque functional iomanip iostream iterator limits list map memory numeric optional queue random set sstream stack string tuple unordered_map unordered_set utility vector";
const SUPPORT = `#include <stdio.h>
#include <stdlib.h>
void *__cxa_allocate_exception(size_t size) { return malloc(size); }
void __cxa_throw(void *a, void *b, void *c) { fputs("The program threw an exception. Exceptions can't be caught here.\\n", stderr); exit(1); }
`;

let support, last = {};
/** Every test of an answer runs the same program, so the latest one is kept. */
export async function compile(language, code) {
  if (last.language !== language || last.code !== code) last = { language, code, ...(await build(language, code)) };
  return last;
}

async function build(language, code) {
  const cpp = language === "cpp", main = cpp ? "main.cpp" : "main.c";
  let log = "";
  const print = (bytes) => { if (bytes) log += new TextDecoder().decode(bytes); };
  const files = { [main]: code };
  if (cpp) Object.assign(files, { "support.c": SUPPORT, bits: { "stdc++.h": HEADERS.split(" ").map((name) => `#include <${name}>`).join("\n") } });
  const clang = (args) => runClang(args, files, { stdout: print, stderr: print });
  try {
    if (cpp) files["support.o"] = support ??= (await clang(["clang", "-O1", "-c", "support.c", "-o", "support.o"]))["support.o"];
    // The usual 64 KB stack is too small for ordinary recursion.
    const made = await clang([cpp ? "clang++" : "clang", "-O1", cpp ? "-std=c++20" : "-std=c17", "-I", ".", main, ...(cpp ? ["support.o"] : ["-lm"]), "-Wl,-z,stack-size=8388608", "-o", "program"]);
    return { program: await WebAssembly.compile(made.program) };
  } catch (problem) {
    return { error: log.replaceAll("wasm-ld: ", "") || String(problem) };
  }
}

class Exit extends Error {
  constructor(code) { super(); this.code = code; }
}

export async function execute(program, input, limit) {
  const stdin = new TextEncoder().encode(input);
  const decoder = new TextDecoder();
  let at = 0, output = "", memory;
  const view = () => new DataView(memory.buffer);
  const parts = (list, count) => Array.from({ length: count }, (_, n) => new Uint8Array(memory.buffer, view().getUint32(list + n * 8, true), view().getUint32(list + n * 8 + 4, true)));
  const calls = {
    fd_write(_, list, count, done) {
      let size = 0;
      for (const part of parts(list, count)) { output += decoder.decode(part, { stream: true }); size += part.length; }
      if (output.length > limit) throw Error("Too much output");
      view().setUint32(done, size, true);
      return 0;
    },
    fd_read(_, list, count, done) {
      let size = 0;
      for (const part of parts(list, count)) {
        const next = stdin.subarray(at, at + part.length);
        part.set(next); at += next.length; size += next.length;
      }
      view().setUint32(done, size, true);
      return 0;
    },
    fd_fdstat_get(_, to) { new Uint8Array(memory.buffer, to, 24).fill(0); view().setUint8(to, 2); view().setBigUint64(to + 8, 0xffffffffffffffffn, true); return 0; },
    clock_time_get(_, __, to) { view().setBigUint64(to, BigInt(Math.round(Date.now() * 1e6)), true); return 0; },
    random_get(to, size) { for (let n = 0; n < size; n += 65536) crypto.getRandomValues(new Uint8Array(memory.buffer, to + n, Math.min(65536, size - n))); return 0; },
    args_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0; },
    environ_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return 0; },
    args_get: () => 0, environ_get: () => 0, fd_close: () => 0, sched_yield: () => 0,
    fd_seek: () => 70,
    proc_exit(code) { throw new Exit(code); },
  };
  // Anything else, such as opening a file, reports "bad file" to the program.
  const wasi = new Proxy(calls, { get: (target, name) => target[name] ?? (() => 8) });
  const imports = {};
  for (const { module, name } of WebAssembly.Module.imports(program)) (imports[module] ??= {})[name] = wasi[name];
  let error = "";
  try {
    const instance = await WebAssembly.instantiate(program, imports);
    memory = instance.exports.memory;
    instance.exports._start();
  } catch (problem) {
    if (!(problem instanceof Exit)) error = problem instanceof WebAssembly.RuntimeError || problem instanceof RangeError ? `The program crashed: ${problem.message}. Check array indexes, pointers and endless recursion.` : String(problem.message);
    else if (problem.code) error = `The program ended with exit code ${problem.code}.`;
  }
  return [output, error];
}
