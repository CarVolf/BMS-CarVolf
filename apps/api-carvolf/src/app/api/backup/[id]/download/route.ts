import { and, eq } from "drizzle-orm";
import { garage, garageBackup } from "@bms-carvolf/database/schema";
import { db } from "@bms-carvolf/core/server/db";
import { logActivity } from "@bms-carvolf/core/server/audit";
import { assertCan, ForbiddenError } from "@bms-carvolf/core/server/auth/session";
import { backupFileName } from "@bms-carvolf/core/server/backup/service";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

/*
 * Settings → Backups → Download: the encrypted backup file, for the garage's own records. Needs
 * settings:export; never in support mode. Streamed, so a file over Vercel's 4.5 MB body limit still
 * downloads. The file only opens on a CarVolf server that holds the backup key.
 */

const UUID = /^[0-9a-f-]{36}$/i;

async function get(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  let ctx;
  try {
    ctx = await assertCan("settings", "export");
  } catch (err) {
    if (err instanceof ForbiddenError) return Response.json({ error: err.message }, { status: 403 });
    throw err;
  }
  if (ctx.support) return Response.json({ error: "CarVolf support can't download a garage's backups." }, { status: 403 });
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
  const [row] = await db
    .select({ data: garageBackup.data, createdAt: garageBackup.createdAt, code: garage.code })
    .from(garageBackup)
    .innerJoin(garage, eq(garage.id, garageBackup.garageId))
    .where(and(eq(garageBackup.garageId, ctx.garage.id), eq(garageBackup.id, id), eq(garageBackup.status, "ready")));
  if (!row?.data) return Response.json({ error: "That backup isn't kept on CarVolf any more." }, { status: 404 });
  await db.transaction((tx) => logActivity(tx, ctx, { action: "export", entityType: "garage_backup", entityId: id, summary: "Downloaded a backup file" }));
  const bytes = row.data;
  const CHUNK = 1 << 20;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += CHUNK) controller.enqueue(new Uint8Array(bytes.subarray(i, i + CHUNK)));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${backupFileName(row.code, row.createdAt)}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export const GET = surfaceRoute(get);
