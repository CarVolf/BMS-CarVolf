import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { garageBackupConnection } from "@bms-carvolf/database/schema";
import { appOrigin, googleDriveEnabled } from "@bms-carvolf/core/env";
import { db } from "@bms-carvolf/core/server/db";
import { logActivity } from "@bms-carvolf/core/server/audit";
import { assertCan, ForbiddenError } from "@bms-carvolf/core/server/auth/session";
import { encryptSecret } from "@bms-carvolf/core/server/backup/crypto";
import { DRIVE_SCOPES, DriveError, exchangeCode, readState, revoke } from "@bms-carvolf/core/server/backup/google-drive";
import { DRIVE_STATE_COOKIE, type DriveResult } from "@bms-carvolf/core/features/backup/constants";
import { log } from "@bms-carvolf/core/server/observability/logger";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

/*
 * Google sends the owner back here after the consent screen (Settings → Backups → Connect Google
 * Drive). The state must match the httpOnly cookie set when Connect was clicked, be signed by us,
 * unexpired, and name the garage and person signed in now; the person must still hold
 * settings:settings and not be in support mode. Only then is the refresh token stored, encrypted.
 */

/** Fixed result codes only (DRIVE_RESULTS), never free text, so a crafted link can't put words on the page. */
function back(result: DriveResult) {
  // The web app's origin: this handler runs in the API app, behind the web app's forwarding.
  const url = new URL("/settings", appOrigin());
  url.searchParams.set("tab", "backups");
  url.searchParams.set("drive", result);
  const res = NextResponse.redirect(url, 303);
  res.cookies.delete({ name: DRIVE_STATE_COOKIE, path: "/api/backup/google" });
  return res;
}

async function get(request: NextRequest) {
  if (!googleDriveEnabled()) return back("not_set_up");
  const params = request.nextUrl.searchParams;
  const state = params.get("state") ?? "";
  const cookieState = (await cookies()).get(DRIVE_STATE_COOKIE)?.value ?? "";
  const claim = readState(state);
  if (!claim || state !== cookieState) return back("expired");
  if (params.get("error")) return back("cancelled");

  let ctx;
  try {
    ctx = await assertCan("settings", "settings");
  } catch (err) {
    if (err instanceof ForbiddenError) return back("forbidden");
    throw err;
  }
  if (ctx.support || ctx.garage.id !== claim.garageId || ctx.user.id !== claim.userId) {
    return back("wrong_account");
  }

  const code = params.get("code");
  if (!code) return back("cancelled");
  try {
    const granted = await exchangeCode(appOrigin(), code);
    // The owner can untick Drive on the consent screen; without drive.file nothing would work.
    if (!granted.scopes.includes(DRIVE_SCOPES[0]!)) {
      await revoke(granted.refreshToken);
      return back("scope");
    }
    const values = { garageId: ctx.garage.id, accountEmail: granted.email, refreshTokenEnc: encryptSecret(granted.refreshToken), folderId: null, photosFolderId: null, lastError: null, connectedBy: ctx.user.id, connectedAt: new Date() };
    await db.transaction(async (tx) => {
      await tx.insert(garageBackupConnection).values(values).onConflictDoUpdate({ target: garageBackupConnection.garageId, set: values });
      await logActivity(tx, ctx, { action: "create", entityType: "garage_backup_connection", summary: `Connected Google Drive${granted.email ? ` (${granted.email})` : ""} for backups` });
    });
    return back("connected");
  } catch (err) {
    if (err instanceof DriveError) return back("failed");
    log.error("backup.drive_connect_failed", { garageId: ctx.garage.id, error: err instanceof Error ? err.name : "unknown" });
    return back("failed");
  }
}

export const GET = surfaceRoute(get);
