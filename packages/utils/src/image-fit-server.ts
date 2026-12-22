/*
 * Server only: the one rule for how big a stored image is. Whatever the browser or an older app
 * build sent, an image over IMAGE_MAX_BYTES is re-encoded here, in its own format, at the best
 * quality that fits. An image already within it is stored byte for byte. Either way it must decode.
 */
import { fitToBytes, formatLimit, IMAGE_MAX_BYTES } from "./image-fit";

/** Enough for a 100 MP camera; beyond it a small file could decode into gigabytes. */
const MAX_INPUT_PIXELS = 100_000_000;
/** Refuse broken files, but not the harmless warnings some phone cameras write. */
const DECODE = { failOn: "error", limitInputPixels: MAX_INPUT_PIXELS } as const;

export class ImageTooLargeError extends Error {
  constructor(svg = false) {
    const limit = formatLimit(IMAGE_MAX_BYTES);
    super(svg ? `Keep the SVG under ${limit}.` : `This image can't be made smaller than ${limit}. Use a smaller image.`);
  }
}

export class ImageContentError extends Error {
  constructor() {
    super("That file isn't a valid image of the chosen type. Export it again as PNG, JPG or WebP.");
  }
}

/**
 * `bytes` as an image of `type`, at most IMAGE_MAX_BYTES. JPEG and WebP keep their format at the
 * highest quality that fits; PNG is quantised to a palette (transparency kept) and scaled down until it fits;
 * photos are turned upright first, since re-encoding drops the EXIF orientation. SVG is vector, so
 * it is never re-encoded: over the limit it is refused (its content is checked by the caller).
 * Throws ImageContentError for a file that can't be decoded, ImageTooLargeError for one that
 * can't fit.
 */
export async function fitImageBytes(bytes: Buffer, type: string): Promise<Buffer> {
  if (type === "image/svg+xml") {
    if (bytes.length > IMAGE_MAX_BYTES) throw new ImageTooLargeError(true);
    return bytes;
  }
  // Loaded only when an image is uploaded: sharp is a large native module, and importing it at the
  // top would load it with every page that imports storage.
  const { default: sharp } = await import("sharp");
  try {
    if (bytes.length <= IMAGE_MAX_BYTES) {
      // Decodes every pixel; the stored bytes stay the ones received.
      await sharp(bytes, DECODE).stats();
      return bytes;
    }
    const meta = await sharp(bytes, DECODE).metadata();
    const sourceLongSide = Math.max(meta.width ?? 0, meta.height ?? 0);
    if (!sourceLongSide) throw new ImageContentError();
    const encode = (side: number, quality: number) => {
      const img = sharp(bytes, DECODE).rotate().resize({ width: side, height: side, fit: "inside", withoutEnlargement: true });
      switch (type) {
        case "image/jpeg":
          return img.jpeg({ quality, mozjpeg: true }).toBuffer();
        case "image/webp":
          return img.webp({ quality, alphaQuality: Math.max(quality, 80) }).toBuffer();
        case "image/png":
          return img.png({ palette: true, quality, compressionLevel: 9, effort: 4 }).toBuffer();
        default:
          throw new ImageContentError();
      }
    };
    // Logos keep their full size if they can; photos start at the usual 1600 px. For a palette PNG
    // the quality setting barely changes the size, so only the dimensions step down (one encode a
    // step), and a detailed one may need to go below the photo floor.
    const png = type === "image/png";
    const options = { maxBytes: IMAGE_MAX_BYTES, longSide: png ? sourceLongSide : undefined, minLongSide: png ? 320 : undefined, lossless: png };
    const out = await fitToBytes(sourceLongSide, options, encode, (b) => b.length);
    if (out.length > IMAGE_MAX_BYTES) throw new ImageTooLargeError();
    return out;
  } catch (err) {
    if (err instanceof ImageTooLargeError || err instanceof ImageContentError) throw err;
    // Anything else here is sharp failing to read the file.
    throw new ImageContentError();
  }
}
