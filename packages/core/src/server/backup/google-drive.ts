import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env, linkSigningSecret } from "../../env";

/*
 * Google Drive for garage backups, over Google's REST APIs with fetch (no SDK). Scope drive.file:
 * the app sees only the files and folders it created, never the rest of the owner's Drive.
 * Access tokens live only for the request that minted them; the refresh token is stored encrypted
 * (garage_backup_connection, see crypto.ts).
 */

export const DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.file", "openid", "email"];
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const FILES = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
/** Never let a slow Google answer hold a function past its limit. */
const TIMEOUT_MS = 60_000;

export class DriveError extends Error {
  /** Google refused the refresh token: access was removed, so the garage must connect again. */
  readonly revoked: boolean;
  constructor(message: string, revoked = false) {
    super(message);
    this.name = "DriveError";
    this.revoked = revoked;
  }
}

function client() {
  const id = env.GOOGLE_OAUTH_CLIENT_ID;
  const secret = env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (!id || !secret) throw new DriveError("Google Drive isn't set up on this server yet.");
  return { id, secret };
}

export function redirectUri(origin: string): string {
  return `${origin}/api/backup/google/callback`;
}

// ---------- OAuth state: binds the callback to the garage and person who started it ----------

const STATE_TTL_MS = 10 * 60_000;

function sign(payload: string): string {
  return createHmac("sha256", linkSigningSecret()).update(`backup-drive-state:${payload}`).digest("base64url");
}

/** A signed, expiring state value; the same value goes in an httpOnly cookie, so only this browser can finish. */
export function makeState(garageId: string, userId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ g: garageId, u: userId, e: now + STATE_TTL_MS, n: randomBytes(12).toString("base64url") })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readState(state: string, now = Date.now()): { garageId: string; userId: string } | null {
  const [payload, mac] = state.split(".");
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { g?: string; u?: string; e?: number };
    if (!v.g || !v.u || !v.e || v.e < now) return null;
    return { garageId: v.g, userId: v.u };
  } catch {
    return null;
  }
}

export function authUrl(origin: string, state: string): string {
  const u = new URL(AUTH_URL);
  u.searchParams.set("client_id", client().id);
  u.searchParams.set("redirect_uri", redirectUri(origin));
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", DRIVE_SCOPES.join(" "));
  // offline + consent: Google returns a refresh token every time, so reconnecting always works.
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

async function call(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch {
    throw new DriveError("Google Drive didn't answer. Try again later.");
  }
}

/** Exchanges the callback's code. Returns the refresh token and the Google account's email. */
export async function exchangeCode(origin: string, code: string): Promise<{ refreshToken: string; email: string | null; scopes: string[] }> {
  const { id, secret } = client();
  const res = await call(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: redirectUri(origin), grant_type: "authorization_code" }),
  });
  const body = (await res.json().catch(() => ({}))) as { refresh_token?: string; id_token?: string; scope?: string };
  if (!res.ok || !body.refresh_token) throw new DriveError("Google didn't confirm access to Drive. Try connecting again.");
  return { refreshToken: body.refresh_token, email: emailFromIdToken(body.id_token), scopes: (body.scope ?? "").split(" ").filter(Boolean) };
}

/** The id token came straight from Google's token endpoint over TLS, so its payload is read, not verified again. */
function emailFromIdToken(idToken: string | undefined): string | null {
  const part = idToken?.split(".")[1];
  if (!part) return null;
  try {
    const email = (JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { email?: unknown }).email;
    return typeof email === "string" ? email : null;
  } catch {
    return null;
  }
}

export async function accessToken(refreshToken: string): Promise<string> {
  const { id, secret } = client();
  const res = await call(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: id, client_secret: secret, grant_type: "refresh_token" }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (body.error === "invalid_grant") throw new DriveError("Google Drive access was removed. Connect Google Drive again.", true);
  if (!res.ok || !body.access_token) throw new DriveError("Google Drive refused the request. Try again later.");
  return body.access_token;
}

/** Best effort: the token stops working at Google. Disconnecting goes ahead either way. */
export async function revoke(refreshToken: string): Promise<void> {
  try {
    await call(REVOKE_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: refreshToken }) });
  } catch {
    // The owner can also remove CarVolf at myaccount.google.com → Security.
  }
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) {
    const reason = await res
      .json()
      .then((b: { error?: { errors?: { reason?: string }[] } }) => b?.error?.errors?.[0]?.reason)
      .catch(() => undefined);
    if (reason === "storageQuotaExceeded" || res.status === 507) throw new DriveError("Google Drive is full. Free up space in Drive, then try again.");
    if (res.status === 401) throw new DriveError(`Google Drive refused to ${what}. Connect Google Drive again.`, true);
    if (res.status === 403) throw new DriveError(`Google Drive refused to ${what}. Connect Google Drive again.`);
    if (res.status === 404) throw new DriveError(`Google Drive couldn't find the file to ${what}. It may have been deleted from Drive.`);
    throw new DriveError(`Google Drive couldn't ${what}. Try again later.`);
  }
  return (await res.json()) as T;
}

export type DriveFile = { id: string; name: string; size?: string; createdTime?: string; appProperties?: Record<string, string> };

export async function createFolder(token: string, name: string, parent?: string): Promise<string> {
  const res = await call(`${FILES}?fields=id`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }),
  });
  return (await json<{ id: string }>(res, "create the backup folder")).id;
}

/** Whether a folder the app made is still there (not deleted or trashed by the owner). */
export async function folderExists(token: string, id: string): Promise<boolean> {
  const res = await call(`${FILES}/${encodeURIComponent(id)}?fields=id,trashed`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) return false;
  const f = await json<{ trashed?: boolean }>(res, "open the backup folder");
  return !f.trashed;
}

/** Resumable upload in one PUT: works for any size, unlike a multipart upload (5 MB). */
export async function uploadFile(token: string, opts: { name: string; parent: string; bytes: Buffer; mimeType: string; appProperties?: Record<string, string> }): Promise<DriveFile> {
  const start = await call(`${UPLOAD}?uploadType=resumable&fields=id,name,size,createdTime,appProperties`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-type": opts.mimeType,
      "x-upload-content-length": String(opts.bytes.length),
    },
    body: JSON.stringify({ name: opts.name, parents: [opts.parent], appProperties: opts.appProperties }),
  });
  if (!start.ok) await json(start, "save the backup");
  const location = start.headers.get("location");
  if (!location || !location.startsWith("https://www.googleapis.com/")) throw new DriveError("Google Drive couldn't save the backup. Try again later.");
  const put = await call(location, { method: "PUT", headers: { "content-type": opts.mimeType, "content-length": String(opts.bytes.length) }, body: new Uint8Array(opts.bytes) });
  return json<DriveFile>(put, "save the backup");
}

/** Backup files in the garage's folder, newest first. drive.file only ever lists files this app made. */
export async function listFiles(token: string, folderId: string): Promise<DriveFile[]> {
  const u = new URL(FILES);
  u.searchParams.set("q", `'${folderId.replace(/[^A-Za-z0-9_-]/g, "")}' in parents and trashed = false and mimeType != '${FOLDER}'`);
  u.searchParams.set("orderBy", "createdTime desc");
  u.searchParams.set("pageSize", "50");
  u.searchParams.set("fields", "files(id,name,size,createdTime,appProperties)");
  const res = await call(u.toString(), { headers: { authorization: `Bearer ${token}` } });
  return (await json<{ files?: DriveFile[] }>(res, "list the backups")).files ?? [];
}

export async function fileInfo(token: string, fileId: string): Promise<DriveFile & { parents?: string[] }> {
  const res = await call(`${FILES}/${encodeURIComponent(fileId)}?fields=id,name,size,createdTime,appProperties,parents`, { headers: { authorization: `Bearer ${token}` } });
  return json(res, "open the backup");
}

/**
 * Moves a file the app made to the owner's Drive trash, where they can still get it back for 30 days.
 * A file already gone (deleted by the owner) counts as done.
 */
export async function trashFile(token: string, fileId: string): Promise<void> {
  const res = await call(`${FILES}/${encodeURIComponent(fileId)}?fields=id`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ trashed: true }),
  });
  if (res.status === 404) return;
  await json(res, "delete the backup");
}

export async function downloadFile(token: string, fileId: string): Promise<Buffer> {
  const res = await call(`${FILES}/${encodeURIComponent(fileId)}?alt=media`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) await json(res, "download the backup");
  return Buffer.from(await res.arrayBuffer());
}
