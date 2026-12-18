import { connection } from "next/server";
import { probeAuthSchema, type SchemaProbe } from "@bms-carvolf/database/health";
import { db } from "@bms-carvolf/core/server/db";
import { log } from "@bms-carvolf/core/server/observability/logger";
import { version as packageVersion } from "../../../../package.json";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

/**
 * GET /api/health: liveness plus a database round trip, for uptime checks and load balancers.
 * The round trip is the auth schema probe (@bms-carvolf/database/health): it selects every column
 * this build declares on the sign-in tables, so code running ahead of its migrations reports
 * schema "mismatch" and 503 instead of a green check over a site that 500s for everyone signed in.
 * Public (excluded from the auth proxy) and never cached. Returns no configuration, hostnames
 * or error details; failures go to the server log.
 */

// Neon's Free plan suspends the compute after 5 idle minutes; waking it took ~2 s (measured
// 15 Dec 2026), which a 2 s budget reported as a 503. 5 s covers the wake-up.
const DB_TIMEOUT_MS = 5000;
// Deployed commit on Vercel, else the package version.
const version = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? packageVersion;

async function checkDb(): Promise<{ db: "ok" | "down"; schema: SchemaProbe | "unknown" }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const schema = await Promise.race([
      probeAuthSchema(db),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${DB_TIMEOUT_MS} ms`)), DB_TIMEOUT_MS);
      }),
    ]);
    if (schema === "mismatch") log.error("health.schema_mismatch", { detail: "an auth table lacks a column this build declares; migrations are behind" });
    return { db: "ok", schema };
  } catch (err) {
    log.error("health.db_down", { error: err instanceof Error ? err.message : String(err) });
    return { db: "down", schema: "unknown" };
  } finally {
    clearTimeout(timer);
  }
}

async function get() {
  await connection();
  const { db: dbStatus, schema } = await checkDb();
  const ok = dbStatus === "ok" && schema === "ok";
  return Response.json(
    { status: ok ? "ok" : "degraded", db: dbStatus, schema, version },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}

export const GET = surfaceRoute(get);
