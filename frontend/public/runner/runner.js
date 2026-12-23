// Lives in a sandboxed frame with no origin of its own, so the programs it runs
// cannot read Iris, its cookies or the page around it.
const LIMIT = 10000, BUILD = 60000;
const base = new URL(".", location.href).href;

function start(language) {
  // A frame without an origin may only start a classic worker, which then loads the module itself.
  const load = `import(${JSON.stringify(base + "worker.js")}).then(() => postMessage({ loaded: true }), (problem) => setTimeout(() => { throw problem; }));`;
  const address = URL.createObjectURL(new Blob([load], { type: "text/javascript" }));
  const worker = new Worker(address);
  URL.revokeObjectURL(address);
  worker.ready = new Promise((resolve, reject) => {
    worker.addEventListener("message", ({ data }) => {
      if (data.loaded) worker.postMessage({ prepare: language });
      if (data.ready) resolve();
    });
    worker.addEventListener("error", (event) => reject(Error("The code runner could not start. " + (event.message ?? ""))), { once: true });
  });
  return worker;
}

// Python and the C compiler take a while to load, so their workers are kept.
const kinds = { python: "python", c: "clang", cpp: "clang" };
const kept = {};
let owner;
function workerFor(language) {
  const kind = kinds[language];
  return kind ? (kept[kind] ??= start(language)) : start(language);
}
function stop(worker) {
  worker.terminate();
  for (const kind in kept) if (kept[kind] === worker) delete kept[kind];
}

let queue = Promise.resolve();
addEventListener("message", (event) => {
  // One at a time, so a program never spends its ten seconds waiting for another.
  if (event.source === parent) queue = queue.then(() => handle(event));
});
async function handle(event) {
  const { id, language, code, input, prepare } = event.data;
  // Whatever one student's Python changed must not reach the next student's program.
  if (event.data.owner !== owner && kept.python) stop(kept.python);
  owner = event.data.owner;
  if (prepare) {
    if (kinds[prepare]) {
      const worker = workerFor(prepare);
      worker.ready.catch(() => stop(worker));
    }
    return;
  }
  const answer = (result) => parent.postMessage({ id, ...result }, "*");
  const worker = workerFor(language);
  try {
    await worker.ready;
    let began = performance.now();
    const result = await new Promise((resolve) => {
      let timer = setTimeout(() => { stop(worker); resolve({ output: "", error: "Compiling took too long. Try again." }); }, BUILD);
      worker.addEventListener("message", function listen({ data }) {
        if (data.id !== id) return;
        clearTimeout(timer);
        if (data.running) {
          began = performance.now();
          answer({ running: true });
          timer = setTimeout(() => { stop(worker); resolve({ output: "", error: `Stopped after ${LIMIT / 1000} seconds. Check for a loop that never ends.` }); }, LIMIT);
          return;
        }
        worker.removeEventListener("message", listen);
        resolve({ output: String(data.output), error: String(data.error) });
      });
      worker.postMessage({ id, language, code, input });
    });
    answer({ done: true, ...result, seconds: (performance.now() - began) / 1000 });
    if (!kinds[language]) stop(worker);
  } catch (problem) {
    stop(worker);
    answer({ done: true, output: "", error: String(problem.message ?? problem), seconds: 0 });
  }
}
parent.postMessage({ loaded: true }, "*");
