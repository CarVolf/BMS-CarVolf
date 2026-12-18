import { timingSafeEqual } from "node:crypto";
import { archiveInspectionPhotos } from "@bms-carvolf/core/features/job-sheets/photo-archive";
import { currentSurface, surfaceRoute } from "@bms-carvolf/core/server/surface";

/*
 * Daily job (vercel.json → crons): moves inspection photos of job cards completed more than
 * 30 days ago to the backup folder. Not a user page: Vercel Cron calls it with
 * "Authorization: Bearer <CRON_SECRET>", and nothing else gets in. Runs on the garage app only;
 * the console deployment shares vercel.json and answers without doing anything.
 */
export const maxDuration = 300;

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
  const result = await archiveInspectionPhotos();
  console.info("[photo-archive]", JSON.stringify(result));
  return Response.json(result, { status: result.failed ? 500 : 200 });
}

export const GET = surfaceRoute(get);
