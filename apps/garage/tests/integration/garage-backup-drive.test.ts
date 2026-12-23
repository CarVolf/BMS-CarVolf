import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

const url = process.env.TEST_DATABASE_URL;
const uploads = mkdtempSync(path.join(tmpdir(), "cv-backup-uploads-"));
process.env.LOCAL_UPLOAD_DIR = uploads;
process.env.BACKUP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client.apps.googleusercontent.com";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";

/** The signed-in person for the server actions under test (Settings → Backups). */
const auth = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    assertCan: async (module: string, right: string) => {
      const c = auth.ctx as { access: { permissions: Record<string, string[]> } };
      if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
      return c;
    },
  };
});

const { encryptSecret } = await import("@bms-carvolf/core/server/backup/crypto");
const { makeState, readState } = await import("@bms-carvolf/core/server/backup/google-drive");
const { dueGarages, pruneBackups, runBackup } = await import("@bms-carvolf/core/server/backup/service");
const { KEEP_BACKUPS } = await import("@bms-carvolf/core/features/backup/constants");
const { deleteBackup, deleteDriveBackup } = await import("@bms-carvolf/core/features/backup/actions");
const { restoreMissingPhotos } = await import("@bms-carvolf/core/server/backup/photos");
const { openBackupFor } = await import("@bms-carvolf/core/server/backup/restore");
const { downloadFile } = await import("@bms-carvolf/core/server/backup/google-drive");

/** An in-memory Google: OAuth token endpoint and the few Drive calls the app makes. */
function fakeGoogle() {
  const files = new Map<string, { name: string; parents: string[]; bytes: Buffer; folder: boolean; appProperties?: Record<string, string>; createdTime: string; trashed?: boolean }>();
  // Each new file a second after the last, so "newest first" is well defined.
  let clock = Date.now();
  const created = () => new Date((clock += 1000)).toISOString();
  const uploads = new Map<string, { name: string; parents: string[]; appProperties?: Record<string, string> }>();
  let n = 0;
  const state = { revoked: false, calls: [] as string[] };
  const id = () => `file${String(++n).padStart(8, "0")}`;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? "GET").toUpperCase();
    state.calls.push(`${method} ${u.pathname}`);
    if (u.href.startsWith("https://oauth2.googleapis.com/token")) {
      return state.revoked ? json({ error: "invalid_grant" }, 400) : json({ access_token: "ya29.test" });
    }
    if (u.href.startsWith("https://oauth2.googleapis.com/revoke")) return json({});
    if (u.pathname === "/upload/drive/v3/files" && method === "POST") {
      const meta = JSON.parse(String(init.body)) as { name: string; parents: string[]; appProperties?: Record<string, string> };
      const uploadId = id();
      uploads.set(uploadId, meta);
      return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=${uploadId}` } });
    }
    if (u.pathname === "/upload/drive/v3/files" && method === "PUT") {
      const meta = uploads.get(u.searchParams.get("upload_id")!)!;
      const fid = id();
      const bytes = Buffer.from(init.body as Uint8Array);
      files.set(fid, { ...meta, bytes, folder: false, createdTime: created() });
      return json({ id: fid, name: meta.name, size: String(bytes.length), appProperties: meta.appProperties });
    }
    if (u.pathname === "/drive/v3/files" && method === "POST") {
      const meta = JSON.parse(String(init.body)) as { name: string; parents?: string[] };
      const fid = id();
      files.set(fid, { name: meta.name, parents: meta.parents ?? [], bytes: Buffer.alloc(0), folder: true, createdTime: created() });
      return json({ id: fid });
    }
    if (u.pathname === "/drive/v3/files" && method === "GET") {
      const parent = /'([^']+)' in parents/.exec(u.searchParams.get("q") ?? "")?.[1];
      const list = [...files.entries()]
        .filter(([, f]) => !f.folder && !f.trashed && f.parents.includes(parent!))
        .sort(([, a], [, b]) => b.createdTime.localeCompare(a.createdTime))
        .map(([fid, f]) => ({ id: fid, name: f.name, size: String(f.bytes.length), createdTime: f.createdTime, appProperties: f.appProperties }));
      return json({ files: list });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (m && method === "GET") {
      const f = files.get(decodeURIComponent(m[1]!));
      if (!f) return json({ error: { errors: [{ reason: "notFound" }] } }, 404);
      if (u.searchParams.get("alt") === "media") return new Response(new Uint8Array(f.bytes));
      return json({ id: m[1], name: f.name, parents: f.parents, trashed: Boolean(f.trashed), appProperties: f.appProperties });
    }
    if (m && method === "PATCH") {
      const f = files.get(decodeURIComponent(m[1]!));
      if (!f) return json({ error: { errors: [{ reason: "notFound" }] } }, 404);
      if ((JSON.parse(String(init.body)) as { trashed?: boolean }).trashed) f.trashed = true;
      return json({ id: m[1] });
    }
    return json({ error: "unexpected call" }, 500);
  };
  return { files, state, fetchImpl };
}

describe.skipIf(!url)("garage backups to Google Drive (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 3 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const google = fakeGoogle();
  let garageId = "";
  const logo = `/uploads/garages/test-${stamp}/logo/logo.png`;
  const cover = `/uploads/garages/test-${stamp}/cover/cover.png`;
  const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);

  beforeAll(async () => {
    vi.stubGlobal("fetch", google.fetchImpl);
    for (const f of [logo, cover]) {
      const p = path.join(uploads, f.slice("/uploads/".length));
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, pngBytes);
    }
    const [g] = await db.insert(schema.garage).values({ code: `GDR${stamp}`, name: "Drive Test Motors", status: "active", logoKey: logo, coverKey: cover }).returning();
    garageId = g!.id;
    await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" });
    await db.insert(schema.garageBackupConnection).values({ garageId, accountEmail: "owner@example.test", refreshTokenEnc: encryptSecret("1//refresh-test") });
    await db.insert(schema.user).values({ id: `gdr-${stamp}`, name: "Owner", email: `gdr-${stamp}@example.test` });
    auth.ctx = {
      user: { id: `gdr-${stamp}`, name: "Owner", email: `gdr-${stamp}@example.test` },
      garage: { id: garageId, name: g!.name, code: g!.code, status: "active" },
      staff: { id: "00000000-0000-7000-8000-000000000003", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" },
      support: false,
      access: { modules: ["settings"], permissions: { settings: ["view", "edit", "settings", "export", "delete"] } },
    };
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (garageId) {
      await db.execute(sql`delete from customer where garage_id = ${garageId}`);
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, `gdr-${stamp}`));
    await pool.end();
    rmSync(uploads, { recursive: true, force: true });
  });

  it("saves the backup and the photos to Drive, encrypted, and only new photos next time", async () => {
    const r = await runBackup({ garageId, kind: "manual", userId: null, deadline: Date.now() + 60_000 });
    expect(r).toMatchObject({ drive: "saved", photos: { copied: 2, missing: 0, failed: 0, remaining: 0 } });
    const [row] = await db.select().from(schema.garageBackup).where(eq(schema.garageBackup.id, r.backupId!));
    expect(row!.driveFileId).toBeTruthy();
    expect(google.files.get(row!.driveFileId!)?.name).toMatch(/\.cvg$/);
    // The Drive copy is the same encrypted file, and restores like the server copy.
    const driveCopy = await downloadFile("ya29.test", row!.driveFileId!);
    expect(driveCopy.equals(row!.data!)).toBe(true);
    expect(openBackupFor(garageId, driveCopy).manifest.tables.customer!.rows).toBe(1);
    // Photos in Drive are encrypted, never the raw image.
    const photos = [...google.files.values()].filter((f) => f.name.endsWith(".cvimg"));
    expect(photos).toHaveLength(2);
    expect(photos.every((p) => !p.bytes.includes(pngBytes.subarray(8)))).toBe(true);

    const again = await runBackup({ garageId, kind: "manual", userId: null, deadline: Date.now() + 60_000 });
    expect(again.photos).toMatchObject({ copied: 0 });
  });

  it("puts a missing photo back from Drive", async () => {
    const file = path.join(uploads, logo.slice("/uploads/".length));
    rmSync(file);
    const r = await restoreMissingPhotos({ garageId, token: "ya29.test", deadline: Date.now() + 60_000 });
    expect(r).toMatchObject({ restored: 1, notInDrive: 0, failed: 0 });
    expect(readFileSync(file).equals(pngBytes)).toBe(true);
  });

  it("keeps the backup on CarVolf and says so when Google access was removed", async () => {
    google.state.revoked = true;
    const r = await runBackup({ garageId, kind: "manual", userId: null, deadline: Date.now() + 60_000 });
    google.state.revoked = false;
    expect(r.backupId).toBeTruthy();
    expect(r).toMatchObject({ drive: "failed" });
    expect(r.driveError).toMatch(/Connect Google Drive again/);
    const [conn] = await db.select().from(schema.garageBackupConnection).where(eq(schema.garageBackupConnection.garageId, garageId));
    expect(conn!.lastError).toMatch(/Connect Google Drive again/);
  });

  const driveBackups = () => [...google.files.entries()].filter(([, f]) => f.appProperties?.carvolf === "backup" && !f.trashed);
  const readyRows = () =>
    db
      .select({ id: schema.garageBackup.id, drive: schema.garageBackup.driveFileId, createdAt: schema.garageBackup.createdAt })
      .from(schema.garageBackup)
      .where(and(eq(schema.garageBackup.garageId, garageId), eq(schema.garageBackup.status, "ready")))
      .orderBy(sql`${schema.garageBackup.createdAt} desc`);

  it("keeps only the last few backups, on CarVolf and in Drive: a new one replaces the oldest", async () => {
    for (let i = 0; i < 3; i++) await runBackup({ garageId, kind: "scheduled", userId: null, deadline: Date.now() + 60_000 });
    await pruneBackups(garageId);
    const rows = await readyRows();
    expect(rows).toHaveLength(KEEP_BACKUPS);
    const inDrive = driveBackups();
    expect(inDrive).toHaveLength(KEEP_BACKUPS);
    // The ones kept are the newest, the same on both sides; older Drive files went to the trash.
    expect(new Set(rows.map((r) => r.drive))).toEqual(new Set(inDrive.map(([fid]) => fid)));
    expect([...google.files.values()].some((f) => f.appProperties?.carvolf === "backup" && f.trashed)).toBe(true);
    // Photos are never pruned.
    expect([...google.files.values()].filter((f) => f.name.endsWith(".cvimg") && f.trashed)).toHaveLength(0);
  });

  it("deletes a backup on CarVolf and in Drive, logged, and only the signed-in garage's", async () => {
    const [newest] = await readyRows();
    const [other] = await db.insert(schema.garage).values({ code: `GDX${stamp}`, name: "Other Garage", status: "active" }).returning();
    const [foreign] = await db.insert(schema.garageBackup).values({ garageId: other!.id, kind: "manual", status: "ready", format: 1, schemaTag: "x" }).returning();
    try {
      expect(await deleteBackup({ backupId: foreign!.id })).toMatchObject({ ok: false });
      expect(await db.select().from(schema.garageBackup).where(eq(schema.garageBackup.id, foreign!.id))).toHaveLength(1);

      const saved = auth.ctx;
      auth.ctx = { ...(saved as object), support: true };
      expect(await deleteBackup({ backupId: newest!.id })).toMatchObject({ ok: false, message: expect.stringMatching(/support/) });
      auth.ctx = { ...(saved as object), access: { modules: ["settings"], permissions: { settings: ["view", "settings", "export"] } } };
      expect(await deleteBackup({ backupId: newest!.id })).toMatchObject({ ok: false });
      auth.ctx = saved;

      const r = await deleteBackup({ backupId: newest!.id });
      expect(r).toMatchObject({ ok: true });
      expect((await readyRows()).map((x) => x.id)).not.toContain(newest!.id);
      expect(google.files.get(newest!.drive!)!.trashed).toBe(true);
      const logged = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityId, newest!.id)));
      expect(logged.map((l) => l.action)).toContain("delete");
    } finally {
      await db.delete(schema.garage).where(eq(schema.garage.id, other!.id));
    }
  });

  it("deletes a Drive backup only when it is a tagged backup in this garage's folder", async () => {
    const [photoId] = [...google.files.entries()].find(([, f]) => f.name.endsWith(".cvimg"))!;
    expect(await deleteDriveBackup({ driveFileId: photoId })).toMatchObject({ ok: false });
    expect(google.files.get(photoId)!.trashed).toBeFalsy();

    const [[fileId]] = driveBackups();
    expect(await deleteDriveBackup({ driveFileId: fileId })).toMatchObject({ ok: true });
    expect(google.files.get(fileId)!.trashed).toBe(true);
    // CarVolf's row stays, now without a Drive copy.
    const rows = await readyRows();
    expect(rows.some((r) => r.drive === fileId)).toBe(false);
  });

  it("picks only garages whose schedule says a backup is due", async () => {
    await db.insert(schema.garageSetting).values({ garageId, key: "backup", value: { frequency: "daily" } });
    expect(await dueGarages()).not.toContain(garageId); // backed up minutes ago
    const tomorrow = new Date(Date.now() + 21 * 3600_000);
    expect(await dueGarages(tomorrow)).toContain(garageId);
    await db.update(schema.garageSetting).set({ value: { frequency: "weekly" } }).where(and(eq(schema.garageSetting.garageId, garageId), eq(schema.garageSetting.key, "backup")));
    expect(await dueGarages(tomorrow)).not.toContain(garageId);
    expect(await dueGarages(new Date(Date.now() + 7 * 864e5))).toContain(garageId);
    await db.update(schema.garageSetting).set({ value: { frequency: "manual" } }).where(and(eq(schema.garageSetting.garageId, garageId), eq(schema.garageSetting.key, "backup")));
    expect(await dueGarages(new Date(Date.now() + 30 * 864e5))).not.toContain(garageId);
  });

  it("accepts only its own unexpired, untampered OAuth state", () => {
    const state = makeState(garageId, "user-1");
    expect(readState(state)).toEqual({ garageId, userId: "user-1" });
    expect(readState(state, Date.now() + 11 * 60_000)).toBeNull();
    const [payload, mac] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ g: "another-garage", u: "user-1", e: Date.now() + 60_000, n: "x" })).toString("base64url");
    expect(readState(`${forged}.${mac}`)).toBeNull();
    expect(readState(`${payload}.${mac}x`)).toBeNull();
  });
});
