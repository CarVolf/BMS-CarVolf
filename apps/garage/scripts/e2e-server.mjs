#!/usr/bin/env node
/*
 * Starts the isolated E2E stack, used as Playwright's webServer command:
 *
 *   1. a fresh PGlite server on E2E_DB_PORT (default 5434), data in .data/e2e/pglite, wiped
 *      on every run;
 *   2. migrations (drizzle-kit), the seed with demo logins, and E2E fixtures
 *      (scripts/e2e-fixtures.ts: customers and vehicles for the tests);
 *   3. a snapshot of CarVolf-API, which lives in its own repository (CarVolf/API-CarVolf), in that
 *      checkout's apps/api-carvolf/.data/e2e/app, served by `next dev` on E2E_API_PORT (default 3101):
 *      every /api/* endpoint lives there. The checkout is API_CARVOLF_DIR (the repository or its
 *      apps/api-carvolf), else an API-CarVolf folder beside this repository; it needs `pnpm install`;
 *   4. a snapshot of this app in .data/e2e/app, served by `next dev` on E2E_APP_PORT
 *      (default 3100), forwarding /api/* to the API snapshot (API_ORIGIN).
 *
 * Why a snapshot: Next 16 holds a lock on <distDir>/dev, so a second `next dev` in the project
 * folder exits while the developer's server runs, and distDir lives in next.config.ts. The copy
 * has its own .next (kept between runs as a compile cache) and resolves node_modules from the
 * project root. `next dev` keeps the copy fast to start between runs (no production build).
 * Server output goes to .data/e2e/server.log for debugging failed runs.
 *
 * Secrets come from .env.local at runtime and are passed to children through the environment
 * only; nothing here prints or writes them. The developer's :6006 database and :6002 server
 * are never touched.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const E2E_DIR = path.join(ROOT, ".data", "e2e");
const APP_DIR = path.join(E2E_DIR, "app");
const DB_DIR = path.join(E2E_DIR, "pglite");
const LOG = path.join(E2E_DIR, "server.log");
const PIDS = path.join(E2E_DIR, "pids.json");
const DB_PORT = Number(process.env.E2E_DB_PORT ?? 5434);
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3100);
/**
 * CarVolf-API's apps/api-carvolf: API_CARVOLF_DIR (the repository or the app folder), else
 * API-CarVolf beside this repository (…/CarVolf Code/API-CarVolf next to …/BMS-CarVolf).
 */
function apiAppDir() {
  const repoRoot = path.resolve(ROOT, "..", "..");
  const given = process.env.API_CARVOLF_DIR?.trim();
  const base = given ? path.resolve(given) : path.resolve(repoRoot, "..", "API-CarVolf");
  const app = path.join(base, "apps", "api-carvolf");
  return existsSync(app) ? app : base;
}
const API_ROOT = apiAppDir();
const API_APP_DIR = path.join(API_ROOT, ".data", "e2e", "app");
const API_PORT = Number(process.env.E2E_API_PORT ?? 3101);
const API_LOG = path.join(E2E_DIR, "api-server.log");
const BIN = path.join(ROOT, "node_modules", ".bin");

// .env.local supplies BETTER_AUTH_SECRET and the SEED_* values; the overrides below win.
config({ path: [path.join(ROOT, ".env.local"), path.join(ROOT, ".env")], quiet: true });
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres`,
  // Keep both snapshots and fixtures on the disposable DB even when a runtime URL is configured.
  DATABASE_APP_URL: "",
  // Backups on (e2e/flows/backup.spec.ts) with a throwaway key; Google Drive off.
  BACKUP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  GOOGLE_OAUTH_CLIENT_ID: "",
  GOOGLE_OAUTH_CLIENT_SECRET: "",
  // PGlite shares one backend. Avoid interleaving parallel queries on separate pool connections.
  DB_POOL_MAX: "1",
  BETTER_AUTH_URL: `http://localhost:${APP_PORT}`,
  SEED_DEMO_USERS: "true",
  DEV_LOGIN_AUTOFILL: "false",
  NEXT_TELEMETRY_DISABLED: "1",
  PORT: String(APP_PORT),
  // This app forwards /api/* to the API snapshot; BETTER_AUTH_URL stays this app's origin for both.
  API_ORIGIN: `http://localhost:${API_PORT}`,
  // The API saves email attachments; this app serves /uploads, so both use its folder.
  LOCAL_UPLOAD_DIR: path.join(APP_DIR, "public", "uploads"),
  // The console's customer directory is off by default everywhere; the E2E stack tests it.
  CONSOLE_DIRECTORY_ENABLED: "true",
};
delete env.NODE_ENV; // let each tool pick its own (next dev → development)

const children = [];
let stopping = false;

function log(msg) {
  process.stdout.write(`[e2e] ${msg}\n`);
}

async function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

async function waitForPort(port, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await portInUse(port)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Nothing listening on :${port} after ${ms} ms`);
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], ...opts });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} ${args.join(" ")} exited ${code}\n${out}`))));
  });
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  // Let Next close its database connections before terminating PGlite.
  const [db, ...servers] = children;
  const closed = servers.map((server) => new Promise((resolve) => {
    if (server.exitCode !== null || server.signalCode !== null) return resolve();
    server.once("exit", resolve);
    server.kill("SIGTERM");
  }));
  await Promise.race([Promise.all(closed), new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
  if (db && db.exitCode === null && db.signalCode === null) db.kill("SIGTERM");
  setTimeout(() => process.exit(code), 1500).unref();
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

/** Copy an app's sources the dev server needs (this app or CarVolf-API's apps/api-carvolf). Keeps .next (the compile cache) between runs. */
function snapshotApp(root = ROOT, dir = APP_DIR) {
  mkdirSync(dir, { recursive: true });
  for (const entry of ["src", "public"]) {
    rmSync(path.join(dir, entry), { recursive: true, force: true });
    if (existsSync(path.join(root, entry))) cpSync(path.join(root, entry), path.join(dir, entry), { recursive: true });
  }
  for (const file of ["next.config.ts", "tsconfig.json", "package.json", "components.json"]) {
    if (existsSync(path.join(root, file))) cpSync(path.join(root, file), path.join(dir, file));
  }
  // Instrumentation and other root-level Next files, if present.
  for (const f of readdirSync(root)) {
    if (/^(instrumentation|instrumentation-client|sentry\.[a-z]+\.config)\.(ts|js|mjs)$/.test(f)) cpSync(path.join(root, f), path.join(dir, f));
  }
}

/** `next dev` for one snapshot, its output in a log file (and echoed). */
function startNext(label, cwd, port, logFile) {
  const out = createWriteStream(logFile, { flags: "w" });
  const child = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "dev", "--port", String(port)], {
    cwd,
    env: { ...env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout.on("data", (d) => (out.write(d), process.stdout.write(d)));
  child.stderr.on("data", (d) => (out.write(d), process.stderr.write(d)));
  child.on("exit", (code) => !stopping && (log(`${label} next dev exited (${code})`), stop(1)));
  return child;
}

async function main() {
  for (const [port, what] of [[DB_PORT, "E2E database"], [API_PORT, "E2E API"], [APP_PORT, "E2E app"]]) {
    if (await portInUse(port)) throw new Error(`Port ${port} (${what}) is already in use. Stop the old E2E run or set E2E_DB_PORT / E2E_API_PORT / E2E_APP_PORT.`);
  }
  mkdirSync(E2E_DIR, { recursive: true });
  rmSync(DB_DIR, { recursive: true, force: true });

  log(`starting PGlite on :${DB_PORT}`);
  const db = spawn(path.join(BIN, "pglite-server"), [`--db=${DB_DIR}`, `--port=${DB_PORT}`, "--max-connections=20"], { cwd: ROOT, env, stdio: ["ignore", "ignore", "inherit"] });
  children.push(db);
  db.on("exit", (code) => !stopping && (log(`PGlite exited (${code})`), stop(1)));
  await waitForPort(DB_PORT, 30_000);

  log("migrating");
  await run(path.join(BIN, "drizzle-kit"), ["migrate"]);
  log("seeding");
  await run(path.join(BIN, "tsx"), ["--conditions=react-server", "scripts/seed.ts"]);
  await run(path.join(BIN, "tsx"), ["--conditions=react-server", "scripts/e2e-fixtures.ts"]);

  // The API snapshot sits under the API checkout's apps/api-carvolf so it resolves that checkout's node_modules.
  if (!existsSync(path.join(API_ROOT, "package.json"))) {
    throw new Error(`CarVolf-API not found at ${API_ROOT}. Clone CarVolf/API-CarVolf beside this repository, or set API_CARVOLF_DIR to its folder.`);
  }
  if (!existsSync(path.join(API_ROOT, "node_modules", "next"))) {
    throw new Error(`CarVolf-API at ${API_ROOT} has no node_modules. Run \`pnpm install\` in that repository first.`);
  }
  snapshotApp(API_ROOT, API_APP_DIR);
  log(`starting the API's next dev on :${API_PORT} (log: .data/e2e/api-server.log)`);
  const api = startNext("API", API_APP_DIR, API_PORT, API_LOG);
  await waitForPort(API_PORT, 60_000);

  snapshotApp();
  log(`starting next dev on :${APP_PORT} (log: .data/e2e/server.log)`);
  const next = startNext("app", APP_DIR, APP_PORT, LOG);
  // Global teardown stops these if Playwright's own shutdown missed them.
  writeFileSync(PIDS, JSON.stringify([process.pid, db.pid, api.pid, next.pid]));
}

main().catch((err) => {
  console.error(`[e2e] ${err instanceof Error ? err.message : err}`);
  stop(1);
});
