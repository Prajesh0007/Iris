import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const directory = path.dirname(fileURLToPath(import.meta.url));
const python = path.join(directory, ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
const [command, ...args] = process.argv.slice(2);
const options = { cwd: directory, stdio: "inherit", env: process.env };

if (command === "check" || command === "build") {
  if (command === "build") {
    const root = path.dirname(directory);
    const frontend = spawnSync(process.execPath, ["frontend/node_modules/vite/bin/vite.js", "build", "--config", "frontend/vite.config.ts"], {
      ...options,
      cwd: root,
    });
    if (frontend.error) console.error(frontend.error.message);
    if (frontend.status !== 0) process.exit(frontend.status ?? 1);
  }
  const syntax = spawnSync(python, ["-B", "-c", "import ast; from pathlib import Path; [ast.parse(p.read_text(encoding='utf-8-sig'), filename=str(p)) for p in Path('.').glob('*.py')]"], options);
  if (syntax.error) console.error(syntax.error.message);
  if (syntax.status !== 0) process.exit(syntax.status ?? 1);
  const dependencies = spawnSync(python, ["-m", "pip", "check"], options);
  if (dependencies.error) console.error(dependencies.error.message);
  process.exit(dependencies.status ?? 1);
}

const commands = {
  dev: ["-m", "uvicorn", "server:app", "--reload", "--reload-dir", ".", "--host", "127.0.0.1", "--port", process.env.PORT || "3001"],
  start: ["server.py"],
  approve: ["role.py", ...args],
  migrate: ["-B", "-c", "from db import migrate; migrate(); print('Schema migration complete.')"],
  "test:unit": ["-B", "-m", "unittest", "discover", "-p", "*_test.py"],
};
if (!Object.hasOwn(commands, command)) {
  console.error("Choose dev, start, check, build, approve, migrate or test:unit.");
  process.exit(1);
}
const child = spawn(python, commands[command], options);
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
