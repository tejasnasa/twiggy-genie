#!/usr/bin/env node
/**
 * Starts the production build with the eval-only endpoints enabled:
 *   EVAL_MODE=1 EVAL_SECRET=<from env, default local-eval> pnpm start:eval
 *
 * Use this only on your machine (or a trusted CI runner). Never set EVAL_MODE
 * on the public deployment — without it every /api/eval/* route returns 404.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
if (!existsSync(nextBin)) {
  console.error("[start:eval] next is not installed — run `pnpm install` first.");
  process.exit(1);
}

const secret = process.env.EVAL_SECRET?.trim() || "local-eval";
const args = [nextBin, "start", ...process.argv.slice(2)];
console.log(`[start:eval] starting production server with eval endpoints enabled (secret: ${secret === "local-eval" ? "default local-eval" : "from EVAL_SECRET"})`);

const child = spawn(process.execPath, args, {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, EVAL_MODE: "1", EVAL_SECRET: secret },
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
