import { timingSafeEqual } from "node:crypto";
import { backupsEnabled } from "@bms-carvolf/core/env";
import { runScheduledBackups } from "@bms-carvolf/core/server/backup/service";
import { currentSurface, surfaceRoute } from "@bms-carvolf/core/server/surface";

/*
 * Daily job (vercel.json → crons, 02:30 India time): backs up every garage whose schedule (Daily or
 * Every 7 Days) says a backup is due, one garage at a time, and stops before the function's limit;
 * garages left over go first tomorrow. Called by Vercel Cron with "Authorization: Bearer <CRON_SECRET>"
 * and nothing else. Runs on the garage app only; the console answers without doing anything.
 */
export const maxDuration = 300;
const BUDGET_MS = 250_000;

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function get(request: Request) {
  if (!authorised(request)) return Response.json({ error: "Unauthorised" }, { status: 401 });
  if (currentSurface() === "console") return Response.json({ skipped: "Runs on the garage app." });
  if (!backupsEnabled()) return Response.json({ skipped: "BACKUP_ENCRYPTION_KEY is not set." });
  const result = await runScheduledBackups(Date.now() + BUDGET_MS);
  console.info("[garage-backups]", JSON.stringify(result));
  return Response.json(result, { status: result.failed ? 500 : 200 });
}

export const GET = surfaceRoute(get);
