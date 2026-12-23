// Lives in a sandboxed frame with no origin of its own, so the programs it runs
// cannot read Iris, its cookies or the page around it.
const LIMIT = 10000;
const base = new URL(".", location.href).href;
let python;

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

addEventListener("message", async (event) => {
  if (event.source !== parent) return;
  const { id, language, code, input } = event.data;
  const answer = (result) => parent.postMessage({ id, ...result }, "*");
  // Python takes a few seconds to load, so its worker is kept. JavaScript starts fresh each time.
  const worker = language === "python" ? (python ??= start(language)) : start(language);
  const stop = () => {
    worker.terminate();
    if (worker === python) python = undefined;
  };
  try {
    await worker.ready;
    answer({ running: true });
    const began = performance.now();
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        stop();
        resolve({ output: "", error: `Stopped after ${LIMIT / 1000} seconds. Check for a loop that never ends.` });
      }, LIMIT);
      worker.addEventListener("message", function done({ data }) {
        if (data.id !== id) return;
        clearTimeout(timer);
        worker.removeEventListener("message", done);
        resolve({ output: String(data.output), error: String(data.error) });
      });
      worker.postMessage({ id, language, code, input });
    });
    answer({ done: true, ...result, seconds: (performance.now() - began) / 1000 });
    if (language !== "python") stop();
  } catch (problem) {
    stop();
    answer({ done: true, output: "", error: String(problem.message ?? problem), seconds: 0 });
  }
});
parent.postMessage({ loaded: true }, "*");
