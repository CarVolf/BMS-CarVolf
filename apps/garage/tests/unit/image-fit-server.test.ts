import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";
import { fitImageBytes, ImageContentError, ImageTooLargeError } from "@bms-carvolf/utils/image-fit-server";

/** Random pixels: the hardest thing to compress, so a real test of the size limit. */
function noise(width: number, height: number, channels: 3 | 4) {
  const data = Buffer.alloc(width * height * channels);
  let x = 12345;
  for (let i = 0; i < data.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    data[i] = x >> 16;
  }
  return sharp(data, { raw: { width, height, channels } });
}

describe("fitImageBytes", () => {
  it("stores an image already under its limit byte for byte", async () => {
    const small = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#1c70d4" } }).jpeg().toBuffer();
    expect(small.length).toBeLessThan(IMAGE_MAX_BYTES);
    expect(await fitImageBytes(small, "image/jpeg")).toBe(small);
  });

  it("brings a 12 MP photo under 256 KB and keeps it a JPEG", async () => {
    const photo = await noise(4000, 3000, 3).jpeg({ quality: 95 }).toBuffer();
    expect(photo.length).toBeGreaterThan(IMAGE_MAX_BYTES);
    const out = await fitImageBytes(photo, "image/jpeg");
    expect(out.length).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1600);
  }, 60_000);

  it("turns a photo upright from its EXIF orientation", async () => {
    // Stored landscape, tagged "rotate 90°": shown, and stored after fitting, as portrait.
    const photo = await noise(2000, 1000, 3).jpeg({ quality: 95 }).withMetadata({ orientation: 6 }).toBuffer();
    const meta = await sharp(await fitImageBytes(photo, "image/jpeg")).metadata();
    expect(meta.height!).toBeGreaterThan(meta.width!);
    expect(meta.orientation ?? 1).toBe(1);
  }, 60_000);

  it("brings a transparent PNG logo under 256 KB and keeps its transparency", async () => {
    const logo = await noise(2000, 2000, 4).png().toBuffer();
    expect(logo.length).toBeGreaterThan(IMAGE_MAX_BYTES);
    const out = await fitImageBytes(logo, "image/png");
    expect(out.length).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("png");
    expect(meta.hasAlpha).toBe(true);
  }, 60_000);

  it("keeps a WebP a WebP", async () => {
    const img = await noise(2400, 1600, 3).webp({ quality: 95 }).toBuffer();
    const out = await fitImageBytes(img, "image/webp");
    expect(out.length).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    expect((await sharp(out).metadata()).format).toBe("webp");
  }, 60_000);

  it("refuses an SVG over the limit, since it can't be re-encoded", async () => {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><!--${"x".repeat(IMAGE_MAX_BYTES)}--></svg>`);
    await expect(fitImageBytes(svg, "image/svg+xml")).rejects.toThrow(ImageTooLargeError);
    await expect(fitImageBytes(svg, "image/svg+xml")).rejects.toThrow("Keep the SVG under 256 KB.");
  });

  it("keeps a transparent PNG within the limit byte for byte", async () => {
    const logo = await sharp({ create: { width: 300, height: 120, channels: 4, background: { r: 28, g: 112, b: 212, alpha: 0.4 } } }).png().toBuffer();
    expect(await fitImageBytes(logo, "image/png")).toBe(logo);
  });

  it.each([
    ["within the limit", 1024],
    ["over the limit", IMAGE_MAX_BYTES + 1],
  ])("refuses a file %s that can't be decoded", async (_name, size) => {
    // A real JPEG signature followed by nothing a decoder can read.
    const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size, 7)]);
    await expect(fitImageBytes(broken, "image/jpeg")).rejects.toThrow(ImageContentError);
  });

  it("refuses a photo cut off part way through", async () => {
    const photo = await noise(800, 600, 3).jpeg({ quality: 90 }).toBuffer();
    await expect(fitImageBytes(photo.subarray(0, Math.floor(photo.length / 2)), "image/jpeg")).rejects.toThrow(ImageContentError);
  });
});
