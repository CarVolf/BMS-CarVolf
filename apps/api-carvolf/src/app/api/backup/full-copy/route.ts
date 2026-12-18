import { db } from "@bms-carvolf/core/server/db";
import { logActivity } from "@bms-carvolf/core/server/audit";
import { assertCan, ForbiddenError } from "@bms-carvolf/core/server/auth/session";
import { buildFullCopy } from "@bms-carvolf/core/server/backup/full-copy";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

/*
 * Settings → Backups → Download Full Copy: the garage's data as an Excel workbook it can open on
 * its own computer (server/backup/full-copy.ts). Needs settings:export, like a backup download;
 * never in support mode. Logged. Works whether or not encrypted backups are switched on.
 */

export const maxDuration = 300;

async function get() {
  let ctx;
  try {
    ctx = await assertCan("settings", "export");
  } catch (err) {
    if (err instanceof ForbiddenError) return Response.json({ error: err.message }, { status: 403 });
    throw err;
  }
  if (ctx.support) return Response.json({ error: "CarVolf support can't download a garage's data." }, { status: 403 });
  const copy = await buildFullCopy(ctx.garage.id);
  await db.transaction((tx) =>
    logActivity(tx, ctx, { action: "export", entityType: "garage_backup", summary: `Downloaded a full copy of the garage's data (${copy.rows.toLocaleString("en-IN")} records)` }),
  );
  const bytes = copy.file;
  const CHUNK = 1 << 20;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += CHUNK) controller.enqueue(bytes.subarray(i, i + CHUNK));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${copy.fileName}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export const GET = surfaceRoute(get);
