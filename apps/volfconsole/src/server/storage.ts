import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { del, put } from "@vercel/blob";
import { fitImageBytes, ImageContentError } from "@bms-carvolf/utils/image-fit-server";
import { contentMatchesType } from "@/lib/images";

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

function localDir() {
  return process.env.LOCAL_UPLOAD_DIR ?? path.join(process.cwd(), "public", "uploads");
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
  if (process.env.NODE_ENV === "production") throw new StorageNotConfiguredError();
  const target = path.join(localDir(), name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return `/uploads/${name}`;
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
    if (process.env.NODE_ENV !== "production" && url.startsWith("/uploads/") && !url.includes("..")) {
      await unlink(path.join(localDir(), url.slice("/uploads/".length)));
    }
  } catch {
    // The old file staying behind costs a few KB; never fail the user's change for it.
  }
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
