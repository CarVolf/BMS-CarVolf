import "server-only";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { copy, del, put } from "@vercel/blob";
import { fitImageBytes, ImageContentError } from "@bms-carvolf/utils/image-fit-server";
import { contentMatchesType } from "../lib/images";

export { ImageContentError, ImageTooLargeError } from "@bms-carvolf/utils/image-fit-server";

/*
 * Public file storage for images (brand logos, garage icons and covers). One module so the
 * backing service can change in one place.
 *
 * - With BLOB_READ_WRITE_TOKEN (Vercel Blob store linked to the project): files go to Vercel Blob
 *   and the stored value is the file's public URL.
 * - Without it, outside production: files are written under public/uploads (or LOCAL_UPLOAD_DIR)
 *   and served by Next at /uploads/…, so local dev and tests need no account.
 * - Production without a token refuses uploads with a clear message.
 *
 * Paths are always built here from a fixed folder and a random name; nothing from the
 * uploaded file's name reaches the path.
 */

export class StorageNotConfiguredError extends Error {
  constructor() {
    super("File storage isn't set up yet. Ask CarVolf support to switch it on.");
  }
}

const EXT: Record<string, string> ={ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg" };

/** Local uploads are for development and tests only; production always uses Vercel Blob. */
const LOCAL_ALLOWED = process.env.NODE_ENV !== "production";

function localDir() {
  return path.resolve(/*turbopackIgnore: true*/ process.env.LOCAL_UPLOAD_DIR ?? path.join(process.cwd(), "public", "uploads"));
}

/**
 * The disk path for a stored file, `rel` being what follows /uploads/. It must stay inside the
 * uploads folder. Marked turbopackIgnore: the folder is only known at run time (LOCAL_UPLOAD_DIR),
 * and without the mark Vercel's build traces the whole project into the server bundle.
 */
function localPath(rel: string): string {
  const base = localDir();
  const full = path.resolve(/*turbopackIgnore: true*/ base, rel);
  if (!full.startsWith(base + path.sep)) throw new Error("Not a stored image");
  return full;
}

/**
 * Store an image under `folder` (e.g. "garages/<id>/logo") and return its public URL. Every image
 * goes through fitImageBytes: one over IMAGE_MAX_BYTES is re-encoded to fit, in its own format.
 * Throws ImageContentError for a file that isn't a readable image, ImageTooLargeError for one
 * that can't fit.
 */
export async function putPublicImage(folder: string, file: File): Promise<string> {
  const ext = EXT[file.type];
  if (!ext) throw new Error(`Unsupported image type ${file.type}`);
  // The declared type comes from the browser; check the bytes really are that image.
  const received = Buffer.from(await file.arrayBuffer());
  if (!contentMatchesType(received, file.type)) throw new ImageContentError();
  const bytes = await fitImageBytes(received, file.type);
  const safeFolder = folder.replace(/[^a-z0-9/_-]/gi, "");
  const name = `${safeFolder}/${randomUUID()}.${ext}`;
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (token) {
    const blob = await put(name, bytes, { access: "public", contentType: file.type, addRandomSuffix: false, token });
    return blob.url;
  }
  if (!LOCAL_ALLOWED) throw new StorageNotConfiguredError();
  const target = localPath(name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return `/uploads/${name}`;
}

/**
 * Whether `url` is a file in this project's own Blob store, not just any Vercel Blob store
 * (finding F-13). The store id is the fourth `_` part of the token, as @vercel/blob reads it;
 * the store's public host is `<storeId>.public.blob.vercel-storage.com`.
 */
export function inOurBlobStore(url: string, token: string | undefined = process.env.BLOB_READ_WRITE_TOKEN): boolean {
  const storeId = token?.split("_")[3];
  if (!storeId || !/^[a-z0-9]+$/i.test(storeId) || !URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && u.hostname === `${storeId.toLowerCase()}.public.blob.vercel-storage.com` && !u.username && !u.password && !u.port;
}

/**
 * Copy a file this module stored into `folder`, keeping its file name, and return the copy's
 * URL. The original stays until the caller deletes it (after it has saved the new URL), so a
 * failure part way never loses the file. Throws if the source isn't one of ours.
 */
export async function copyPublicImage(url: string, folder: string): Promise<string> {
  const base = url.split("/").pop() ?? "";
  if (!/^[a-z0-9-]+\.(png|jpg|webp|svg)$/i.test(base)) throw new Error("Not a stored image");
  const name = `${folder.replace(/[^a-z0-9/_-]/gi, "")}/${base}`;
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (token && inOurBlobStore(url, token)) {
    const blob = await copy(url, name, { access: "public", addRandomSuffix: false, allowOverwrite: true, token });
    return blob.url;
  }
  if (LOCAL_ALLOWED && url.startsWith("/uploads/") && !url.includes("..")) {
    const target = localPath(name);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(localPath(url.slice("/uploads/".length)), target);
    return `/uploads/${name}`;
  }
  throw new Error("Not a stored image");
}

/** Remove a file this module stored. Best effort: a missing file is not an error. */
export async function deletePublicImage(url: string | null | undefined): Promise<void> {
  if (!url) return;
  try {
    const token = process.env.BLOB_READ_WRITE_TOKEN;
    if (token && inOurBlobStore(url, token)) {
      await del(url, { token });
      return;
    }
    if (LOCAL_ALLOWED && url.startsWith("/uploads/") && !url.includes("..")) await unlink(localPath(url.slice("/uploads/".length)));
  } catch {
    // The old file staying behind costs a few KB; never fail the user's change for it.
  }
}

/** True when files go to Vercel Blob (and browsers can upload to it directly). */
export function blobStorageOn(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

/**
 * Store a file (not only images) under `folder`, for local development and tests without
 * Vercel Blob; with Blob, browsers upload straight to it instead (see the attachments route).
 * The caller has checked the type and size. Returns the /uploads/… URL.
 */
export async function putLocalFile(folder: string, fileName: string, bytes: Uint8Array): Promise<string> {
  if (!LOCAL_ALLOWED) throw new StorageNotConfiguredError();
  const safeFolder = folder.replace(/[^a-z0-9/_-]/gi, "");
  const safeName = fileName.replace(/[^a-z0-9._-]/gi, "-").slice(0, 80) || "file";
  const name = `${safeFolder}/${randomUUID()}-${safeName}`;
  const target = localPath(name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return `/uploads/${name}`;
}

/**
 * The real size of a file this module stored under `folder`, or null when the URL isn't one of
 * ours (so an email can't be made to carry someone else's link). Blob files are measured with a
 * HEAD request; local ones on disk.
 */
export async function storedFileSize(url: string, folder: string): Promise<number | null> {
  const safeFolder = folder.replace(/[^a-z0-9/_-]/gi, "");
  try {
    if (blobStorageOn() && inOurBlobStore(url)) {
      if (!new URL(url).pathname.startsWith(`/${safeFolder}/`)) return null;
      const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
      const len = Number(res.headers.get("content-length"));
      return res.ok && Number.isFinite(len) && len > 0 ? len : null;
    }
    if (LOCAL_ALLOWED && url.startsWith(`/uploads/${safeFolder}/`) && !url.includes("..")) {
      return (await stat(localPath(url.slice("/uploads/".length)))).size;
    }
  } catch {
    return null;
  }
  return null;
}

/** Any public Vercel Blob file (ours, or the old team's store that still holds older photos). */
function isPublicBlobUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && u.hostname.endsWith(".public.blob.vercel-storage.com") && !u.username && !u.password && !u.port;
}

export type StoredFile = { bytes: Buffer; contentType: string };

/**
 * Reads a stored image for a backup: a public Vercel Blob file, or (outside production) a local
 * /uploads/ file. Returns null when the file is gone, and refuses any other address, so a backup can
 * never be made to fetch an arbitrary URL.
 */
export async function readStoredFile(url: string): Promise<StoredFile | null> {
  if (isPublicBlobUrl(url)) {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000), cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Couldn't read a stored image (HTTP ${res.status}).`);
    return { bytes: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  }
  if (LOCAL_ALLOWED && url.startsWith("/uploads/") && !url.includes("..")) {
    try {
      const bytes = await readFile(localPath(url.slice("/uploads/".length)));
      const ext = url.split(".").pop()?.toLowerCase() ?? "";
      const type = Object.entries(EXT).find(([, e]) => e === ext)?.[0] ?? "application/octet-stream";
      return { bytes, contentType: type };
    } catch {
      return null;
    }
  }
  throw new Error("Not a stored image");
}

/** Whether a stored image is still there (HEAD for Blob, the disk for local files). */
export async function storedFileExists(url: string): Promise<boolean> {
  if (isPublicBlobUrl(url)) {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000), cache: "no-store" });
    return res.ok;
  }
  if (LOCAL_ALLOWED && url.startsWith("/uploads/") && !url.includes("..")) {
    return stat(localPath(url.slice("/uploads/".length))).then(
      () => true,
      () => false,
    );
  }
  return false;
}

/**
 * Puts a missing image back from a backup, at the same path where possible. Returns its URL: the
 * same as before for our own store and local files, a new one when the original was in another
 * store (the caller then repoints the records).
 */
export async function restoreStoredFile(url: string, file: StoredFile): Promise<string> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (isPublicBlobUrl(url)) {
    if (!token) throw new StorageNotConfiguredError();
    const pathname = new URL(url).pathname.replace(/^\//, "").replace(/[^a-z0-9/._-]/gi, "");
    const blob = await put(pathname, file.bytes, { access: "public", contentType: file.contentType, addRandomSuffix: false, allowOverwrite: true, token });
    return blob.url;
  }
  if (LOCAL_ALLOWED && url.startsWith("/uploads/") && !url.includes("..")) {
    const target = localPath(url.slice("/uploads/".length));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.bytes);
    return url;
  }
  throw new Error("Not a stored image");
}
