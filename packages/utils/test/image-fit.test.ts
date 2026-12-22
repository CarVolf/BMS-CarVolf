import { describe, expect, it } from "vitest";
import { fitToBytes, formatLimit, IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";

/** A pretend encoder: the size grows with the pixel count and the quality, and it records each call. */
function fake(bytesPerPixelAtFull: number) {
  const calls: [number, number][] = [];
  const size = (side: number, quality: number) => Math.floor(((side * side * 3) / 4) * bytesPerPixelAtFull * (quality / 100));
  return { calls, size, encode: async (side: number, quality: number) => (calls.push([side, quality]), size(side, quality)) };
}
const id = (n: number) => n;

describe("fitToBytes", () => {
  it("leaves a small image at full quality and size", async () => {
    const f = fake(0.05);
    await fitToBytes(1200, { maxBytes: IMAGE_MAX_BYTES }, f.encode, id);
    expect(f.calls).toEqual([[1200, 92]]);
  });

  it("picks the highest quality that fits at 1600 px", async () => {
    // 1600 px at quality q is about 3,686 q bytes: q 71 fits 256 KB, q 72 doesn't.
    const f = fake(0.192);
    expect(f.size(1600, 71)).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    expect(f.size(1600, 72)).toBeGreaterThan(IMAGE_MAX_BYTES);
    expect(await fitToBytes(4000, { maxBytes: IMAGE_MAX_BYTES }, f.encode, id)).toBe(f.size(1600, 71));
  });

  it("scales down rather than going below quality 60", async () => {
    const f = fake(0.5);
    const out = await fitToBytes(1600, { maxBytes: IMAGE_MAX_BYTES }, f.encode, id);
    expect(out).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    expect(f.calls.every(([, q]) => q >= 60)).toBe(true);
    expect(f.calls.some(([s]) => s < 1600)).toBe(true);
  });

  it("uses the logo's larger limit", async () => {
    const out = await fitToBytes(1600, { maxBytes: 2 * IMAGE_MAX_BYTES }, fake(0.3).encode, id);
    expect(out).toBeLessThanOrEqual(2 * IMAGE_MAX_BYTES);
    expect(out).toBeGreaterThan(IMAGE_MAX_BYTES);
  });

  it("keeps the default for an option given as undefined", async () => {
    const f = fake(0.05);
    await fitToBytes(4000, { maxBytes: IMAGE_MAX_BYTES, longSide: undefined }, f.encode, id);
    expect(f.calls[0]).toEqual([1600, 92]);
  });

  it("only scales a lossless image", async () => {
    const f = fake(0.5);
    await fitToBytes(1600, { maxBytes: IMAGE_MAX_BYTES, lossless: true }, f.encode, id);
    expect(new Set(f.calls.map(([, q]) => q))).toEqual(new Set([92]));
  });

  it("ends at the smallest size and the floor quality when nothing fits", async () => {
    const f = fake(50);
    await fitToBytes(1600, { maxBytes: IMAGE_MAX_BYTES }, f.encode, id);
    // 1600 → 1360 → 1156 → 982 → 834 → 708; one more step would be under 640.
    expect(f.calls.at(-1)).toEqual([708, 40]);
  });
});

describe("formatLimit", () => {
  it("reads as people say it", () => {
    expect(formatLimit(IMAGE_MAX_BYTES)).toBe("256 KB");
    expect(formatLimit(3 * 1024 * 1024)).toBe("3 MB");
  });
});
