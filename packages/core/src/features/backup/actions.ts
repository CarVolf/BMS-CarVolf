"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { garageBackup, garageBackupConnection, garageSetting } from "@bms-carvolf/database/schema";
import { appOrigin, backupsEnabled, googleDriveEnabled } from "../../env";
import { db } from "../../server/db";
import { auth } from "../../server/auth/auth";
import { assertCan, ForbiddenError, type GarageContext } from "../../server/auth/session";
import { logActivity } from "../../server/audit";
import { updateGarageTags } from "../../server/cache-tags";
import { limitByUser, RATE_LIMITS, tooManyMessage } from "../../server/rate-limit";
import type { ActionResult } from "../../lib/action";
import type { Right } from "@bms-carvolf/config/modules";
import { decryptSecret } from "../../server/backup/crypto";
import { BackupFileError } from "../../server/backup/format";
import { authUrl, DriveError, downloadFile, fileInfo, listFiles, makeState, revoke, trashFile } from "../../server/backup/google-drive";
import { restoreMissingPhotos, type PhotoRestoreResult } from "../../server/backup/photos";
import { openBackupFor, previewRestore, restoreBackup, RestoreError, type RestorePreview, type RestoreResult } from "../../server/backup/restore";
import { BACKUP_SETTING_KEY, backupFileName, driveSession, FREQUENCIES, runBackup, type Frequency, type RunResult } from "../../server/backup/service";
import { createBackup } from "../../server/backup/create";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { DRIVE_STATE_COOKIE, MAX_LOCAL_BACKUP_BYTES } from "./constants";

/*
 * Settings → Backups (docs/architecture/garage-backup-and-caching.md; RBAC: docs/security/rbac-permission-matrix.md).
 *   settings:settings  see backups, Back Up Now, schedule, connect or disconnect Google Drive
 *   settings:delete    restore (with the person's password and the typed garage code), delete a backup
 * CarVolf support mode may look, never change or restore: the garage's own admin decides.
 */

/** Seconds a backup or restore may run before it stops to stay inside the function's 300 s. */
const BUDGET_MS = 240_000;

async function guard(right: Right, opts: { allowSupport?: boolean } = {}): Promise<GarageContext | ActionResult<never>> {
  try {
    const ctx = await assertCan("settings", right);
    if (ctx.support && !opts.allowSupport) return { ok: false, message: "CarVolf support can't change backups. The garage's own admin can." };
    if (!backupsEnabled()) return { ok: false, message: "Backups aren't set up on this server yet. Ask CarVolf support to switch them on." };
    return ctx;
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
}
const failed = (r: GarageContext | ActionResult<never>): r is ActionResult<never> => "ok" in r;

export async function backUpNow(): Promise<ActionResult<RunResult>> {
  const ctx = await guard("settings");
  if (failed(ctx)) return ctx;
  const limited = await limitByUser("backup-now", ctx.garage.id, RATE_LIMITS.backupNowGarage);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter, "backups") };
  const r = await runBackup({ garageId: ctx.garage.id, kind: "manual", userId: ctx.user.id, deadline: Date.now() + BUDGET_MS });
  await db.transaction((tx) =>
    logActivity(tx, ctx, { action: "create", entityType: "garage_backup", entityId: r.backupId ?? undefined, summary: r.backupId ? "Backed up the garage's data" : "Backup failed" }),
  );
  if (!r.backupId) return { ok: false, message: r.error ?? "The backup couldn't be made." };
  const where = r.drive === "saved" ? "Saved on CarVolf and in Google Drive." : r.drive === "failed" ? `Saved on CarVolf. Google Drive: ${r.driveError}` : "Saved on CarVolf.";
  return { ok: true, data: r, message: `Backup done. ${where}` };
}

const scheduleInput = z.object({ frequency: z.enum(FREQUENCIES) });

export async function saveBackupSchedule(raw: { frequency: Frequency }): Promise<ActionResult> {
  const ctx = await guard("settings");
  if (failed(ctx)) return ctx;
  const parsed = scheduleInput.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Choose Manual, Daily or Every 7 Days." };
  const value = { frequency: parsed.data.frequency };
  await db.transaction(async (tx) => {
    await tx
      .insert(garageSetting)
      .values({ garageId: ctx.garage.id, key: BACKUP_SETTING_KEY, value, updatedBy: ctx.user.id })
      .onConflictDoUpdate({ target: [garageSetting.garageId, garageSetting.key], set: { value, updatedBy: ctx.user.id, updatedAt: new Date() } });
    await logActivity(tx, ctx, { action: "update", entityType: "garage_setting", entityId: BACKUP_SETTING_KEY, summary: `Backup schedule set to ${parsed.data.frequency}` });
  });
  updateGarageTags(ctx.garage.id, "settings");
  const label = { manual: "Backups run when you click Back Up Now.", daily: "Backups run every day at about 2:30 am.", weekly: "Backups run every 7 days at about 2:30 am." }[parsed.data.frequency];
  return { ok: true, data: undefined, message: label };
}

/** Starts Google's consent screen. The state is signed and also set as an httpOnly cookie, so only this browser can finish. */
export async function connectGoogleDrive(): Promise<ActionResult> {
  const ctx = await guard("settings");
  if (failed(ctx)) return ctx;
  if (!googleDriveEnabled()) return { ok: false, message: "Google Drive isn't set up on this server yet. Ask CarVolf support." };
  // The callback (CarVolf-API, CarVolf/API-CarVolf) builds the same redirect URI from appOrigin(); Google requires an exact match.
  const origin = appOrigin();
  const state = makeState(ctx.garage.id, ctx.user.id);
  (await cookies()).set(DRIVE_STATE_COOKIE, state, { httpOnly: true, secure: origin.startsWith("https://"), sameSite: "lax", path: "/api/backup/google", maxAge: 600 });
  redirect(authUrl(origin, state));
}

export async function disconnectGoogleDrive(): Promise<ActionResult> {
  const ctx = await guard("settings");
  if (failed(ctx)) return ctx;
  const [conn] = await db.select().from(garageBackupConnection).where(eq(garageBackupConnection.garageId, ctx.garage.id));
  if (!conn) return { ok: true, data: undefined, message: "Google Drive isn't connected." };
  try {
    await revoke(decryptSecret(conn.refreshTokenEnc));
  } catch {
    // Disconnect anyway; the stored token is deleted below.
  }
  await db.transaction(async (tx) => {
    await tx.delete(garageBackupConnection).where(eq(garageBackupConnection.garageId, ctx.garage.id));
    await logActivity(tx, ctx, { action: "delete", entityType: "garage_backup_connection", summary: `Disconnected Google Drive${conn.accountEmail ? ` (${conn.accountEmail})` : ""}` });
  });
  return { ok: true, data: undefined, message: "Google Drive disconnected. Backups already in Drive stay there." };
}

export type DriveBackup = { id: string; name: string; sizeBytes: number; createdAt: string | null };

export async function listDriveBackups(): Promise<ActionResult<DriveBackup[]>> {
  const ctx = await guard("settings", { allowSupport: true });
  if (failed(ctx)) return ctx;
  try {
    const drive = await driveSession(ctx.garage.id);
    if (!drive) return { ok: false, message: "Google Drive isn't connected." };
    const files = await listFiles(drive.token, drive.folderId);
    return {
      ok: true,
      data: files
        .filter((f) => f.appProperties?.carvolf === "backup")
        .map((f) => ({ id: f.id, name: f.name, sizeBytes: Number(f.size ?? 0), createdAt: f.createdTime ?? null })),
    };
  } catch (err) {
    if (err instanceof DriveError) return { ok: false, message: err.message };
    throw err;
  }
}

const source = z.union([
  z.object({ backupId: z.uuid() }),
  z.object({ driveFileId: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/) }),
  z.object({ upload: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= MAX_LOCAL_BACKUP_BYTES) }),
]);
type Source = z.infer<typeof source>;

/** The backup's file, from the server, the garage's Drive folder or a local file. All go through openBackupFor. */
async function loadFile(garageId: string, src: Source): Promise<{ file: Buffer; backupId: string | null }> {
  if ("upload" in src) return { file: Buffer.from(src.upload), backupId: null };
  if ("backupId" in src) {
    const [row] = await db
      .select({ id: garageBackup.id, data: garageBackup.data, driveFileId: garageBackup.driveFileId })
      .from(garageBackup)
      .where(and(eq(garageBackup.garageId, garageId), eq(garageBackup.id, src.backupId), eq(garageBackup.status, "ready")));
    if (!row) throw new BackupFileError("That backup isn't available any more.");
    if (row.data) return { file: row.data, backupId: row.id };
    if (!row.driveFileId) throw new BackupFileError("That backup isn't available any more.");
    return { file: await fromDrive(garageId, row.driveFileId), backupId: row.id };
  }
  return { file: await fromDrive(garageId, src.driveFileId), backupId: null };
}

async function fromDrive(garageId: string, fileId: string): Promise<Buffer> {
  const drive = await driveSession(garageId);
  if (!drive) throw new BackupFileError("Google Drive isn't connected.");
  const info = await fileInfo(drive.token, fileId);
  if (!info.parents?.includes(drive.folderId)) throw new BackupFileError("That file isn't in this garage's backup folder.");
  return downloadFile(drive.token, fileId);
}

function problem(err: unknown): ActionResult<never> | null {
  if (err instanceof BackupFileError || err instanceof DriveError || err instanceof RestoreError) return { ok: false, message: err.message };
  if (err instanceof Error && err.name === "BackupKeyError") return { ok: false, message: err.message };
  return null;
}

export async function previewBackupRestore(raw: Source): Promise<ActionResult<RestorePreview>> {
  const ctx = await guard("delete");
  if (failed(ctx)) return ctx;
  const parsed = source.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Choose a backup to restore." };
  try {
    const { file } = await loadFile(ctx.garage.id, parsed.data);
    return { ok: true, data: await previewRestore(ctx.garage.id, openBackupFor(ctx.garage.id, file)) };
  } catch (err) {
    const p = problem(err);
    if (p) return p;
    throw err;
  }
}

const restoreInput = z.object({ source, password: z.string().min(1, "Enter your password."), garageCode: z.string().trim() });

export async function restoreFromBackup(raw: z.input<typeof restoreInput>): Promise<ActionResult<RestoreResult & { safetyBackupId: string }>> {
  const ctx = await guard("delete");
  if (failed(ctx)) return ctx;
  const parsed = restoreInput.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { password: ["Enter your password."] } };
  if (parsed.data.garageCode.toUpperCase() !== ctx.garage.code.toUpperCase()) {
    return { ok: false, message: "Check the highlighted fields.", fieldErrors: { garageCode: [`Type ${ctx.garage.code} to confirm.`] } };
  }
  const limited = await limitByUser("restore", ctx.user.id, RATE_LIMITS.restoreUser);
  if (!limited.allowed) return { ok: false, message: tooManyMessage(limited.retryAfter, "attempts") };
  const c = await auth.$context;
  const credential = (await c.internalAdapter.findAccounts(ctx.user.id)).find((a) => a.providerId === "credential");
  const ok = credential?.password ? await c.password.verify({ hash: credential.password, password: parsed.data.password }) : false;
  if (!ok) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { password: ["That isn't your password."] } };

  try {
    const { file, backupId } = await loadFile(ctx.garage.id, parsed.data.source);
    const opened = openBackupFor(ctx.garage.id, file);
    // The safety backup: restoring it undoes this restore.
    const safety = await createBackup({ garageId: ctx.garage.id, kind: "pre_restore", userId: ctx.user.id });
    const result = await restoreBackup({ garageId: ctx.garage.id, opened, backupId, safetyBackupId: safety.id, actor: ctx, headers: await headers() });
    updateGarageTags(ctx.garage.id);
    const skipped = Object.values(result.skipped).reduce((a, b) => a + b, 0);
    return {
      ok: true,
      data: { ...result, safetyBackupId: safety.id },
      message: `Backup restored.${skipped ? ` ${skipped} records weren't restored because what they belonged to no longer exists.` : ""} To undo, restore the safety backup made just before.`,
    };
  } catch (err) {
    const p = problem(err);
    if (p) return p;
    throw err;
  }
}

export async function restorePhotosFromDrive(): Promise<ActionResult<PhotoRestoreResult>> {
  const ctx = await guard("delete");
  if (failed(ctx)) return ctx;
  try {
    const drive = await driveSession(ctx.garage.id);
    if (!drive) return { ok: false, message: "Google Drive isn't connected." };
    const r = await restoreMissingPhotos({ garageId: ctx.garage.id, token: drive.token, deadline: Date.now() + BUDGET_MS });
    if (r.restored) {
      await db.transaction((tx) =>
        logActivity(tx, ctx, { action: "update", entityType: "garage_backup_file", summary: `Put back ${r.restored} missing photos from Google Drive`, after: { ...r } }),
      );
    }
    if (r.storageOff) return { ok: false, message: "Photo storage isn't switched on yet, so photos can't be put back. Ask CarVolf support." };
    const more = r.remaining ? ` ${r.remaining} more to check: run it again.` : "";
    return { ok: true, data: r, message: r.restored ? `${r.restored} photos put back from Google Drive.${more}` : `No missing photos found in Google Drive.${more}` };
  } catch (err) {
    const p = problem(err);
    if (p) return p;
    throw err;
  }
}

/**
 * Deletes one backup: CarVolf's copy and, when there is one, its Google Drive copy (moved to the
 * owner's Drive trash, recoverable there for 30 days). CarVolf's copy goes even if Drive can't be
 * reached; the message says so. A file already saved to This Computer is the garage's own and stays.
 */
export async function deleteBackup(raw: { backupId: string }): Promise<ActionResult> {
  const ctx = await guard("delete");
  if (failed(ctx)) return ctx;
  const parsed = z.object({ backupId: z.uuid() }).safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Choose a backup to delete." };
  const [row] = await db
    .select({ id: garageBackup.id, kind: garageBackup.kind, createdAt: garageBackup.createdAt, driveFileId: garageBackup.driveFileId })
    .from(garageBackup)
    .where(and(eq(garageBackup.garageId, ctx.garage.id), eq(garageBackup.id, parsed.data.backupId)));
  if (!row) return { ok: false, message: "That backup isn't there any more. It may have been deleted already." };

  let driveNote = "";
  if (row.driveFileId) {
    try {
      const drive = await driveSession(ctx.garage.id);
      if (drive) await trashFile(drive.token, row.driveFileId);
      else driveNote = " Google Drive isn't connected, so its copy there wasn't touched.";
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      driveNote = ` Its Google Drive copy couldn't be deleted: ${err.message}`;
    }
  }
  const when = formatDateTime(row.createdAt);
  await db.transaction(async (tx) => {
    await tx.delete(garageBackup).where(and(eq(garageBackup.garageId, ctx.garage.id), eq(garageBackup.id, row.id)));
    await logActivity(tx, ctx, { action: "delete", entityType: "garage_backup", entityId: row.id, summary: `Deleted the ${row.kind.replace("_", "-")} backup from ${when}`, before: { kind: row.kind, createdAt: row.createdAt.toISOString(), inDrive: Boolean(row.driveFileId) } });
  });
  return { ok: true, data: undefined, message: `Backup from ${when} deleted.${driveNote}` };
}

/**
 * Deletes a backup file from the garage's Google Drive folder (to the owner's Drive trash). Only a
 * file in this garage's backup folder that the app tagged as a backup, never any other Drive file.
 * CarVolf's own copy of the same backup, if any, stays: delete it from the backups list.
 */
export async function deleteDriveBackup(raw: { driveFileId: string }): Promise<ActionResult> {
  const ctx = await guard("delete");
  if (failed(ctx)) return ctx;
  const parsed = source.safeParse(raw);
  if (!parsed.success || !("driveFileId" in parsed.data)) return { ok: false, message: "Choose a backup to delete." };
  const fileId = parsed.data.driveFileId;
  try {
    const drive = await driveSession(ctx.garage.id);
    if (!drive) return { ok: false, message: "Google Drive isn't connected." };
    const info = await fileInfo(drive.token, fileId);
    if (!info.parents?.includes(drive.folderId) || info.appProperties?.carvolf !== "backup") {
      return { ok: false, message: "That file isn't a backup in this garage's backup folder." };
    }
    await trashFile(drive.token, fileId);
    await db.transaction(async (tx) => {
      await tx.update(garageBackup).set({ driveFileId: null, driveSyncedAt: null }).where(and(eq(garageBackup.garageId, ctx.garage.id), eq(garageBackup.driveFileId, fileId)));
      await logActivity(tx, ctx, { action: "delete", entityType: "garage_backup", summary: `Deleted ${info.name} from Google Drive` });
    });
    return { ok: true, data: undefined, message: `${info.name} moved to your Google Drive trash.` };
  } catch (err) {
    const p = problem(err);
    if (p) return p;
    throw err;
  }
}

export type LocalCopyTarget = { id: string; fileName: string; createdAt: string; garageCode: string };

/**
 * Settings → Backups → This Computer: the newest backup kept on CarVolf, for the browser to save
 * into the folder the garage picked. Needs settings:export (the same right as Download); never in
 * support mode. Read-only: the file itself comes from api/backup/[id]/download, which logs it.
 */
export async function latestBackupForLocalCopy(): Promise<ActionResult<LocalCopyTarget | null>> {
  const ctx = await guard("export");
  if (failed(ctx)) return ctx;
  const [row] = await db
    .select({ id: garageBackup.id, createdAt: garageBackup.createdAt })
    .from(garageBackup)
    .where(and(eq(garageBackup.garageId, ctx.garage.id), eq(garageBackup.status, "ready"), isNotNull(garageBackup.data)))
    .orderBy(desc(garageBackup.createdAt))
    .limit(1);
  if (!row) return { ok: true, data: null };
  return { ok: true, data: { id: row.id, fileName: backupFileName(ctx.garage.code, row.createdAt), createdAt: row.createdAt.toISOString(), garageCode: ctx.garage.code } };
}
