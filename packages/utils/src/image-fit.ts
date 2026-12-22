/*
 * How big a stored image may be, and the search that gets an image under that size at the best
 * quality it can keep. Pure: the browser (canvas) and the server (sharp) each pass their own encoder.
 * The mobile app's shared/images/ImageFit.kt runs the same search with the same numbers.
 */

/** The largest any uploaded image is stored at: photos, icons, logos, covers, signatures, image attachments. */
export const IMAGE_MAX_BYTES = 256 * 1024;
/** Photos start at this many pixels on the long side. */
export const PHOTO_LONG_SIDE = 1600;

export type FitOptions = {
  maxBytes: number;
  longSide?: number;
  /** Below this quality artefacts show, so the size comes down by scaling instead. */
  minQuality?: number;
  maxQuality?: number;
  /** Each step down multiplies the long side by this. */
  scaleStep?: number;
  /** Never smaller than this on the long side; at this size the quality may drop to `floorQuality`. */
  minLongSide?: number;
  floorQuality?: number;
  /** A lossless format (PNG in the browser): quality does nothing, so only the size comes down. */
  lossless?: boolean;
};

/** Encodes the image at `longSide` pixels on its long side (never more than the source) and `quality` (1–100). */
export type Encode<T> = (longSide: number, quality: number) => Promise<T>;

/**
 * The best-looking encoding that fits `maxBytes`: the largest size first, at the highest quality
 * that fits (a binary search, since a lower quality never gives a bigger file). When no quality
 * from `minQuality` up fits, the image is scaled down a step and searched again. The result is
 * over the limit only for an image that is over it at `minLongSide` and `floorQuality`: the
 * caller checks and refuses it.
 */
export async function fitToBytes<T>(sourceLongSide: number, options: FitOptions, encode: Encode<T>, sizeOf: (encoded: T) => number): Promise<T> {
  // Options left undefined keep their default (a plain spread would copy the undefined over it).
  const given = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) as FitOptions;
  const o = { longSide: PHOTO_LONG_SIDE, minQuality: 60, maxQuality: 92, scaleStep: 0.85, minLongSide: 640, floorQuality: 40, lossless: false, ...given };
  let side = Math.max(1, Math.min(sourceLongSide, o.longSide));
  for (;;) {
    const best = await encode(side, o.maxQuality);
    if (sizeOf(best) <= o.maxBytes) return best;
    if (!o.lossless) {
      const fits = await bestQualityThatFits(side, o.minQuality, o.maxQuality - 1, o.maxBytes, encode, sizeOf);
      if (fits) return fits;
    }
    const next = Math.floor(side * o.scaleStep);
    if (next < o.minLongSide || next === side) break;
    side = next;
  }
  if (o.lossless) return encode(side, o.maxQuality);
  return (await bestQualityThatFits(side, o.floorQuality, o.minQuality - 1, o.maxBytes, encode, sizeOf)) ?? encode(side, o.floorQuality);
}

async function bestQualityThatFits<T>(side: number, low: number, high: number, maxBytes: number, encode: Encode<T>, sizeOf: (e: T) => number): Promise<T | null> {
  let found: T | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const encoded = await encode(side, mid);
    if (sizeOf(encoded) <= maxBytes) {
      found = encoded;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** "256 KB", "3 MB": a limit as people read it. */
export function formatLimit(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.round(bytes / 1024)} KB`;
}
