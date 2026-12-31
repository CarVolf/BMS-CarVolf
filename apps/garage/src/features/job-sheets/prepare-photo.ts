import { UPLOAD_MAX_BYTES } from "@bms-carvolf/core/lib/images";
import { canPrepareImage, compressImage, HeicNotReadableError } from "@bms-carvolf/utils/image-compress";
import { IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";

/**
 * A job card photo ready to send: a JPEG of at most 1600 px and 256 KB, at the best quality that
 * fits; an iPhone HEIC is converted too, since the server takes only JPG, PNG and WebP. The server
 * re-checks it. `problem` is a message for the person who chose it.
 */
export async function preparePhoto(file: File): Promise<{ file: File } | { problem: string }> {
  const unreadable = "Couldn't read that photo. Use a JPG, PNG, WebP or HEIC photo.";
  const opts = { maxBytes: IMAGE_MAX_BYTES, sendLimit: UPLOAD_MAX_BYTES, convertTo: "image/jpeg" as const };
  if (!canPrepareImage(file, opts)) return { problem: unreadable };
  try {
    const small = await compressImage(file, opts);
    return small.size > UPLOAD_MAX_BYTES ? { problem: "This photo is still over 3 MB. Take it again at a lower resolution." } : { file: small };
  } catch (err) {
    return { problem: err instanceof HeicNotReadableError ? err.message : unreadable };
  }
}
