import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { E2E_DIR } from "./config";

/**
 * Playwright stops the webServer (scripts/e2e-server.mjs), which stops PGlite and Next. This is
 * the safety net: any E2E process still alive is stopped. A reused server (E2E_REUSE_SERVER=1)
 * is left running. Only pids the E2E script recorded are touched.
 */
export default async function globalTeardown() {
  if (process.env.E2E_REUSE_SERVER === "1") return;
  const file = path.join(E2E_DIR, "pids.json");
  if (!existsSync(file)) return;
  const pids = JSON.parse(readFileSync(file, "utf8")) as number[];
  // Give the stack supervisor time to stop both Next servers before PGlite.
  for (const [index, pid] of pids.entries()) {
    if (index === 1) await new Promise((r) => setTimeout(r, 2_000));
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  rmSync(file, { force: true });
}
