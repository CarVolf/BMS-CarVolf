import "server-only";
import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { garage, garageBackup, garageBackupConnection, garageSetting } from "@bms-carvolf/database/schema";
import { googleDriveEnabled } from "../../env";
import { db } from "../db";
import { log } from "../observability/logger";
import { createBackup, recordFailedBackup } from "./create";
import { KEEP_BACKUPS } from "../../features/backup/constants";
import { decryptSecret } from "./crypto";
import type { BackupKind } from "./format";
import { accessToken, createFolder, DriveError, folderExists, listFiles, trashFile, uploadFile } from "./google-drive";
import { syncPhotos, type PhotoSyncResult } from "./photos";

/*
 * Running backups: the schedule (garage_setting "backup"), sending files to Google Drive, keeping
 * the server's copies few, and picking which garages the daily cron backs up.
 */

export const FREQUENCIES = ["manual", "daily", "weekly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const BACKUP_SETTING_KEY = "backup";

const scheduleSchema = z.object({ frequency: z.enum(FREQUENCIES).catch("manual") }).catch({ frequency: "manual" as Frequency });

/** A due garage's last backup is at least this old. A little under a day or a week, so the daily cron's drift never skips one. */
const DUE_AFTER_MS: Record<Exclude<Frequency, "manual">, number> = { daily: 20 * 3600_000, weekly: (6 * 24 + 20) * 3600_000 };
const USABLE_GARAGE = ["trial", "active"] as const;

export async function getSchedule(garageId: string): Promise<Frequency> {
  const [row] = await db.select({ value: garageSetting.value }).from(garageSetting).where(and(eq(garageSetting.garageId, garageId), eq(garageSetting.key, BACKUP_SETTING_KEY)));
  return scheduleSchema.parse(row?.value ?? {}).frequency;
}

/** The person-readable file name, in India time: carvolf-<code>-2026-12-09-023012345.cvg */
export function backupFileName(code: string, at: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return `carvolf-${code.replace(/[^A-Za-z0-9_-]/g, "-")}-${get("year")}-${get("month")}-${get("day")}-${get("hour")}${get("minute")}${String(at.getUTCSeconds()).padStart(2, "0")}${String(at.getUTCMilliseconds()).padStart(3, "0")}.cvg`;
}

export type DriveSession = { token: string; folderId: string; photosFolderId: string };

/**
 * An access token and the garage's backup folders, made again if the owner deleted them. Null when
 * Drive isn't connected. A revoked token is recorded on the connection, so the page can say so.
 */
export async function driveSession(garageId: string): Promise<DriveSession | null> {
  if (!googleDriveEnabled()) return null;
  const [conn] = await db.select().from(garageBackupConnection).where(eq(garageBackupConnection.garageId, garageId));
  if (!conn) return null;
  try {
    const token = await accessToken(decryptSecret(conn.refreshTokenEnc));
    let folderId = conn.folderId;
    let photosFolderId = conn.photosFolderId;
    if (!folderId || !(await folderExists(token, folderId))) {
      const [g] = await db.select({ name: garage.name }).from(garage).where(eq(garage.id, garageId));
      folderId = await createFolder(token, `CarVolf Backups – ${g?.name ?? "Garage"}`);
      photosFolderId = null;
    }
    if (!photosFolderId || !(await folderExists(token, photosFolderId))) photosFolderId = await createFolder(token, "Photos", folderId);
    if (folderId !== conn.folderId || photosFolderId !== conn.photosFolderId || conn.lastError) {
      await db.update(garageBackupConnection).set({ folderId, photosFolderId, lastError: null }).where(eq(garageBackupConnection.garageId, garageId));
    }
    return { token, folderId, photosFolderId };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Google Drive couldn't be reached.";
    await db.update(garageBackupConnection).set({ lastError: message.slice(0, 300) }).where(eq(garageBackupConnection.garageId, garageId));
    throw err;
  }
}

export type RunResult = {
  backupId: string | null;
  sizeBytes: number;
  drive: "saved" | "not_connected" | "failed";
  driveError?: string;
  photos?: PhotoSyncResult;
  error?: string;
};

/**
 * Takes a backup, stores it, sends it to Drive when connected, then copies new photos until the
 * deadline. The backup is kept on the server even when Drive fails.
 */
export async function runBackup(opts: { garageId: string; kind: BackupKind; userId: string | null; deadline: number }): Promise<RunResult> {
  let created;
  try {
    created = await createBackup({ garageId: opts.garageId, kind: opts.kind, userId: opts.userId });
  } catch (err) {
    const error = err instanceof Error && err.name === "BackupKeyError" ? err.message : "The backup couldn't be made. Try again, or ask CarVolf support.";
    log.error("backup.create_failed", { garageId: opts.garageId, error: err instanceof Error ? err.name : "unknown" });
    await recordFailedBackup({ garageId: opts.garageId, kind: opts.kind, userId: opts.userId, error });
    return { backupId: null, sizeBytes: 0, drive: "failed", error };
  }
  const result: RunResult = { backupId: created.id, sizeBytes: created.sizeBytes, drive: "not_connected" };
  try {
    const drive = await driveSession(opts.garageId);
    if (drive) {
      const [g] = await db.select({ code: garage.code }).from(garage).where(eq(garage.id, opts.garageId));
      const uploaded = await uploadFile(drive.token, {
        name: backupFileName(g?.code ?? "garage", created.createdAt),
        parent: drive.folderId,
        bytes: created.file,
        mimeType: "application/octet-stream",
        appProperties: { carvolf: "backup", kind: opts.kind },
      });
      await db
        .update(garageBackup)
        .set({ driveFileId: uploaded.id, driveSyncedAt: new Date() })
        .where(and(eq(garageBackup.garageId, opts.garageId), eq(garageBackup.id, created.id)));
      result.drive = "saved";
      // Before the photos, so a long photo copy can't use up the time for it.
      await pruneDrive(opts.garageId, drive);
      result.photos = await syncPhotos({ garageId: opts.garageId, token: drive.token, photosFolderId: drive.photosFolderId, deadline: opts.deadline });
    }
  } catch (err) {
    result.drive = "failed";
    result.driveError = err instanceof DriveError ? err.message : "Google Drive couldn't be reached. The backup is kept on CarVolf.";
    if (!(err instanceof DriveError)) log.error("backup.drive_failed", { garageId: opts.garageId, error: err instanceof Error ? err.name : "unknown" });
  }
  await pruneBackups(opts.garageId);
  return result;
}

/** The ones to remove from a newest-first list: all but the newest KEEP_BACKUPS regular and the newest safety backup. */
export function beyondKeep<T>(newestFirst: T[], isSafety: (t: T) => boolean): T[] {
  const regular = newestFirst.filter((t) => !isSafety(t));
  const safety = newestFirst.filter(isSafety);
  return [...regular.slice(KEEP_BACKUPS), ...safety.slice(1)];
}

/**
 * Keeps CarVolf's copies to the newest KEEP_BACKUPS backups plus the newest safety backup; older
 * ones are deleted. (Drive is kept the same way by pruneDrive.) Failed attempts go after 30 days.
 */
export async function pruneBackups(garageId: string): Promise<void> {
  const rows = await db
    .select({ id: garageBackup.id, kind: garageBackup.kind })
    .from(garageBackup)
    .where(and(eq(garageBackup.garageId, garageId), eq(garageBackup.status, "ready")))
    .orderBy(desc(garageBackup.createdAt));
  const drop = beyondKeep(rows, (r) => r.kind === "pre_restore").map((r) => r.id);
  if (drop.length) await db.delete(garageBackup).where(and(eq(garageBackup.garageId, garageId), inArray(garageBackup.id, drop)));
  await db
    .delete(garageBackup)
    .where(and(eq(garageBackup.garageId, garageId), eq(garageBackup.status, "failed"), lt(garageBackup.createdAt, new Date(Date.now() - 30 * 864e5))));
}

/**
 * Keeps the garage's Drive folder to the newest KEEP_BACKUPS backups plus the newest safety backup,
 * by what is in Drive now (the owner may have moved or deleted files). Only files the app tagged as
 * backups are touched; never the Photos folder. Older ones go to the owner's Drive trash. Best
 * effort: the backup already succeeded, so a failure here is logged and tried again next time.
 */
export async function pruneDrive(garageId: string, drive: DriveSession): Promise<number> {
  try {
    const files = (await listFiles(drive.token, drive.folderId)).filter((f) => f.appProperties?.carvolf === "backup");
    const old = beyondKeep(files, (f) => f.appProperties?.kind === "pre_restore");
    for (const f of old) await trashFile(drive.token, f.id);
    if (old.length) {
      const ids = old.map((f) => f.id);
      await db.update(garageBackup).set({ driveFileId: null, driveSyncedAt: null }).where(and(eq(garageBackup.garageId, garageId), inArray(garageBackup.driveFileId, ids)));
    }
    return old.length;
  } catch (err) {
    log.error("backup.drive_prune_failed", { garageId, error: err instanceof Error ? err.name : "unknown" });
    return 0;
  }
}

/** Garages whose schedule says a backup is due: daily or weekly, usable, and last backed up long enough ago. */
export async function dueGarages(now = new Date()): Promise<string[]> {
  // tenant-scope: a platform job across every garage; each result is one garage's id.
  const rows = await db
    .select({
      id: garage.id,
      value: garageSetting.value,
      last: sql<Date | null>`(select max(b.created_at) from garage_backup b where b.garage_id = "garage"."id" and b.status = 'ready' and b.kind in ('manual', 'scheduled'))`,
    })
    .from(garage)
    .innerJoin(garageSetting, and(eq(garageSetting.garageId, garage.id), eq(garageSetting.key, BACKUP_SETTING_KEY)))
    .where(and(isNull(garage.deletedAt), inArray(garage.status, [...USABLE_GARAGE])));
  return rows
    .filter((r) => {
      const frequency = scheduleSchema.parse(r.value).frequency;
      if (frequency === "manual") return false;
      const last = r.last ? new Date(r.last).getTime() : 0;
      return now.getTime() - last >= DUE_AFTER_MS[frequency];
    })
    .map((r) => r.id);
}

export type ScheduledRun = { due: number; done: number; failed: number; remaining: number };

/** The daily cron: backs up due garages one at a time, until the deadline; the rest wait for tomorrow's run. */
export async function runScheduledBackups(deadline: number, now = new Date()): Promise<ScheduledRun> {
  const due = await dueGarages(now);
  const out: ScheduledRun = { due: due.length, done: 0, failed: 0, remaining: 0 };
  for (const [i, garageId] of due.entries()) {
    if (Date.now() > deadline) {
      out.remaining = due.length - i;
      break;
    }
    const r = await runBackup({ garageId, kind: "scheduled", userId: null, deadline });
    if (r.backupId) out.done += 1;
    else out.failed += 1;
  }
  return out;
}
