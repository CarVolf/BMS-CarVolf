/*
 * Browser only: make a picked image small before it is uploaded, so a phone photo doesn't send
 * megabytes over a workshop connection. The server makes the final fit (sharp quantises PNG far
 * better than a canvas can), so this keeps each format as it is:
 *   A file already under its limit: untouched.
 *   JPEG and WebP over `maxBytes`: the highest quality that fits (see fitToBytes), at most `longSide` px.
 *   PNG over `sendLimit`: scaled down until it is under it (canvas PNG has no quality setting).
 *   SVG and anything else: untouched.
 * `convertTo: "image/jpeg"` (photos) turns a PNG or WebP into a JPEG too, on white, and an iPhone
 * HEIC or HEIF photo as well: the server can't decode HEVC (sharp ships without it), so it never
 * accepts HEIC. Safari decodes HEIC; a browser that can't throws HeicNotReadableError.
 */
import { fitToBytes, PHOTO_LONG_SIDE } from "./image-fit";

const QUALITY_TYPES = ["image/jpeg", "image/webp"];
const HEIC_TYPES = ["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"];

/** The browser couldn't decode a HEIC or HEIF photo (Chrome and Firefox can't; Safari can). */
export class HeicNotReadableError extends Error {
  constructor() {
    super("This browser can't open HEIC photos. Save the photo as JPG, PNG or WebP and choose it again.");
  }
}

/**
 * Whether a picked file is a HEIC or HEIF photo. Some pickers (Chrome on Windows and Android) give
 * these no type at all, so the name decides then.
 */
export function isHeic(file: { type: string; name: string }): boolean {
  if (HEIC_TYPES.includes(file.type.toLowerCase())) return true;
  return (file.type === "" || file.type === "application/octet-stream") && /\.(heic|heif)$/i.test(file.name);
}

/** Whether compressImage can work with the file: PNG, JPEG, WebP, or HEIC when converting photos to JPEG. */
export function canPrepareImage(file: { type: string; name: string }, opts: { convertTo?: "image/jpeg" } = {}): boolean {
  if (file.type === "image/png" || QUALITY_TYPES.includes(file.type)) return true;
  return opts.convertTo === "image/jpeg" && isHeic(file);
}

export async function compressImage(
  file: File,
  opts: { maxBytes: number; sendLimit: number; longSide?: number; convertTo?: "image/jpeg" },
): Promise<File> {
  const heic = opts.convertTo === "image/jpeg" && isHeic(file);
  if (!heic && file.type !== "image/png" && !QUALITY_TYPES.includes(file.type)) return file;
  const type = opts.convertTo ?? file.type;
  const lossless = type === "image/png";
  const limit = lossless ? opts.sendLimit : opts.maxBytes;
  if (type === file.type && file.size <= limit) return file;
  const longSide = opts.longSide ?? PHOTO_LONG_SIDE;

  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch((err: unknown) => {
    if (heic) throw new HeicNotReadableError();
    throw err;
  });
  try {
    const sourceLongSide = Math.max(bitmap.width, bitmap.height);
    const encode = async (side: number, quality: number) => {
      const scale = side / sourceLongSide;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No canvas");
      ctx.imageSmoothingQuality = "high";
      if (type !== file.type) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality / 100));
      // A browser that can't write this format hands back a PNG instead: keep the original then.
      if (!blob || blob.type !== type) throw new UnsupportedEncodingError();
      return blob;
    };
    const blob = await fitToBytes(sourceLongSide, { maxBytes: limit, longSide: lossless ? sourceLongSide : longSide, lossless }, encode, (b) => b.size);
    // Never send something bigger than what was picked, unless the type had to change.
    if (type === file.type && blob.size >= file.size) return file;
    const name = type === file.type ? file.name : `${file.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`;
    return new File([blob], name, { type, lastModified: file.lastModified });
  } catch (err) {
    if (err instanceof UnsupportedEncodingError) {
      if (heic) throw new HeicNotReadableError();
      return file;
    }
    throw err;
  } finally {
    bitmap.close();
  }
}

class UnsupportedEncodingError extends Error {}
