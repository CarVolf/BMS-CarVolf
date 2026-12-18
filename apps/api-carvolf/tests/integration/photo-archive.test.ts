import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as schema from "@bms-carvolf/database/schema";
import { archiveInspectionPhotos, backupFolder } from "@bms-carvolf/core/features/job-sheets/photo-archive";

/*
 * Inspection photos move to backup/<garage code>/inspection/<year>/<month>/<job card>/ once the
 * job card has been completed for 30 days; recent and open job cards keep theirs in place.
 */

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("inspection photo archive (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const code = `ARC${stamp}`;
  let dir = "";
  let garageId = "";
  const ids: Record<"old" | "recent" | "open", string> = { old: "", recent: "", open: "" };
  const day = 864e5;

  // A stored photo as storage.ts would write it locally.
  function photo(name: string) {
    const rel = `garages/${garageId}/inspection/${name}.png`;
    mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
    return `/uploads/${rel}`;
  }

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "cv-archive-"));
    process.env.LOCAL_UPLOAD_DIR = dir;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    const [g] = await db.insert(schema.garage).values({ code, name: "Archive Garage" }).returning();
    garageId = g!.id;
    const [b] = await db.insert(schema.branch).values({ garageId, code: "T1", name: "Test Branch" }).returning();
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Anita Joshi", phone: "+919820125534" }).returning();
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId, customerId: c!.id, make: "Hyundai", model: "Creta", registrationNo: "MH-14-EF-4321", registrationKey: "MH14EF4321", qrToken: `qr-arc-${stamp}` })
      .returning();
    const now = Date.now();
    const cards = [
      { key: "old", number: "JC-0101", status: "delivered", completedAt: new Date(now - 31 * day) },
      { key: "recent", number: "JC-0102", status: "delivered", completedAt: new Date(now - 5 * day) },
      { key: "open", number: "JC-0103", status: "in_progress", completedAt: null },
    ] as const;
    for (const [i, card] of cards.entries()) {
      const [j] = await db.insert(schema.job).values({ garageId, branchId: b!.id, jobNumber: `${code}_000${i}`, customerId: c!.id, vehicleId: v!.id }).returning();
      const [wo] = await db.insert(schema.workOrder).values({ garageId, jobId: j!.id, number: card.number, status: card.status, completedAt: card.completedAt }).returning();
      const [p] = await db
        .insert(schema.workOrderInspectionPoint)
        .values({ garageId, workOrderId: wo!.id, title: `Point ${card.key}`, result: "issue", photoUrl: photo(`${card.key}-${stamp}`) })
        .returning();
      ids[card.key] = p!.id;
    }
  });

  afterAll(async () => {
    if (garageId) {
      await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    delete process.env.LOCAL_UPLOAD_DIR;
    rmSync(dir, { recursive: true, force: true });
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("names the backup folder by garage code, completion month (India time) and job card", () => {
    expect(backupFolder("CVG001", new Date("2026-11-30T20:00:00Z"), "JC-0064")).toBe("backup/CVG001/inspection/2026/12/JC-0064");
  });

  it("moves only photos of job cards completed more than 30 days ago, and is safe to run again", async () => {
    const urlOf = async (id: string) => (await db.select({ u: schema.workOrderInspectionPoint.photoUrl }).from(schema.workOrderInspectionPoint).where(eq(schema.workOrderInspectionPoint.id, id)))[0]!.u!;
    const before = { old: await urlOf(ids.old), recent: await urlOf(ids.recent), open: await urlOf(ids.open) };

    const r = await archiveInspectionPhotos();
    expect(r.failed).toBe(0);
    expect(r.moved).toBeGreaterThanOrEqual(1);

    const moved = await urlOf(ids.old);
    expect(moved).toMatch(new RegExp(`^/uploads/backup/${code}/inspection/\\d{4}/\\d{2}/JC-0101/old-${stamp}\\.png$`));
    expect(existsSync(path.join(dir, moved.slice("/uploads/".length)))).toBe(true);
    expect(existsSync(path.join(dir, before.old.slice("/uploads/".length)))).toBe(false);

    expect(await urlOf(ids.recent)).toBe(before.recent);
    expect(await urlOf(ids.open)).toBe(before.open);

    await archiveInspectionPhotos();
    expect(await urlOf(ids.old)).toBe(moved);
  });

  it("cron route refuses calls without the right secret", async () => {
    const { GET } = await import("@/app/api/cron/archive-inspection-photos/route");
    const call = (auth?: string) => GET(new Request("http://localhost/api/cron/archive-inspection-photos", auth ? { headers: { authorization: auth } } : undefined));
    delete process.env.CRON_SECRET;
    expect((await call("Bearer anything")).status).toBe(401);
    process.env.CRON_SECRET = "test-cron-secret-0000000000";
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong-secret-00000000000")).status).toBe(401);
    expect((await call("Bearer test-cron-secret-0000000000")).status).toBe(200);
    delete process.env.CRON_SECRET;
  });
});
