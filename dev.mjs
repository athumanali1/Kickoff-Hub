import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDirectory = path.dirname(fileURLToPath(import.meta.url));
const children = [
  spawn(process.execPath, [path.join(rootDirectory, "server.mjs")], {
    stdio: "inherit",
  }),
  spawn(
    process.execPath,
    [path.join(rootDirectory, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1"],
    { stdio: "inherit" },
  ),
];

let stopping = false;
function stopChildren(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  for (const child of children) {
    if (child.exitCode === null) child.kill();
  }
}

for (const child of children) {
  child.on("error", (error) => {
    console.error("Could not start the development service.", error);
    stopChildren(1);
  });
  child.on("exit", (code) => {
    if (!stopping) stopChildren(code ?? 1);
  });
}

process.on("SIGINT", () => stopChildren(0));
process.on("SIGTERM", () => stopChildren(0));
