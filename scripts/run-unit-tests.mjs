#!/usr/bin/env node
/**
 * Compiles TypeScript unit tests with esbuild and executes them via Node's built-in test runner.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const ROOT = process.cwd();
const TEST_SRC_DIR = path.join(ROOT, "tests", "unit");
const OUT_DIR = path.join(ROOT, "tests", "e2e", ".tmp", "unit");

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const testFiles = fs
  .readdirSync(TEST_SRC_DIR)
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => path.join(TEST_SRC_DIR, f));

if (testFiles.length === 0) {
  console.error("No unit test files found in tests/unit/");
  process.exit(1);
}

await esbuild.build({
  entryPoints: testFiles,
  outdir: OUT_DIR,
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node20"],
  outExtension: { ".js": ".mjs" },
  external: ["acorn"]
});

const builtFiles = fs
  .readdirSync(OUT_DIR)
  .filter((f) => f.endsWith(".mjs"))
  .map((f) => path.join(OUT_DIR, f));

const res = spawnSync(process.execPath, ["--test", ...builtFiles], {
  stdio: "inherit",
  cwd: ROOT
});

process.exit(res.status ?? 1);
