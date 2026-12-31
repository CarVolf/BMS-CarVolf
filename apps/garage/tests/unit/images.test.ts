import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND_IMAGE_TYPES, contentMatchesType, UPLOAD_MAX_BYTES, IMAGE_TYPES, imageProblem } from "@bms-carvolf/core/lib/images";
import { DEFAULT_GARAGE_COVER, readBrandAssets } from "@bms-carvolf/core/features/platform/branding/assets";

describe("uploaded images", () => {
  it("accepts PNG, JPG and WebP within the size", () => {
    expect(imageProblem({ type: "image/png", size: 1000 }, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES })).toBeNull();
    expect(imageProblem({ type: "image/webp", size: UPLOAD_MAX_BYTES }, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES })).toBeNull();
  });

  it("refuses empty, wrong-type and oversized files", () => {
    expect(imageProblem(null, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES })).toMatch(/Choose/);
    expect(imageProblem({ type: "image/svg+xml", size: 10 }, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES })).toMatch(/PNG, JPG or WebP/);
    expect(imageProblem({ type: "application/pdf", size: 10 }, { maxBytes: UPLOAD_MAX_BYTES, types: BRAND_IMAGE_TYPES })).toMatch(/SVG/);
    expect(imageProblem({ type: "image/png", size: UPLOAD_MAX_BYTES + 1 }, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES })).toMatch(/3 MB/);
  });

  it("refuses HEIC with a message naming what is accepted (the browser converts iPhone photos to JPEG first)", () => {
    for (const type of ["image/heic", "image/heif", "image/HEIC"]) {
      expect(imageProblem({ type, size: 1000 }, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES })).toMatch(/HEIC.*JPG, PNG or WebP/);
    }
  });

  it("allows SVG only for brand logos", () => {
    expect(imageProblem({ type: "image/svg+xml", size: 10 }, { maxBytes: UPLOAD_MAX_BYTES, types: BRAND_IMAGE_TYPES })).toBeNull();
  });

  it("reads stored brand assets, dropping anything invalid", () => {
    expect(readBrandAssets({ garageIcon: "/uploads/a.png", nope: "x" })).toEqual({ garageIcon: "/uploads/a.png" });
    expect(readBrandAssets({ garageIcon: 42 })).toEqual({});
    expect(readBrandAssets(null)).toEqual({});
  });

  it("ships the built-in garage cover", () => {
    expect(existsSync(join(import.meta.dirname, "../../public", DEFAULT_GARAGE_COVER))).toBe(true);
  });
});

describe("uploaded image content", () => {
  const bytes = (...b: number[]) => new Uint8Array([...b, 0, 0, 0, 0, 0, 0, 0, 0]);
  const text = (s: string) => new TextEncoder().encode(s);
  const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const JPG = bytes(0xff, 0xd8, 0xff, 0xe0);
  const WEBP = bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50);

  it("accepts real PNG, JPG and WebP files for their declared type", () => {
    expect(contentMatchesType(PNG, "image/png")).toBe(true);
    expect(contentMatchesType(JPG, "image/jpeg")).toBe(true);
    expect(contentMatchesType(WEBP, "image/webp")).toBe(true);
  });

  it("refuses a file whose bytes don't match the declared type", () => {
    expect(contentMatchesType(text("<html><script>alert(1)</script></html>"), "image/png")).toBe(false);
    expect(contentMatchesType(PNG, "image/jpeg")).toBe(false);
    expect(contentMatchesType(JPG, "image/webp")).toBe(false);
    expect(contentMatchesType(PNG, "text/html")).toBe(false);
  });

  it("accepts a plain SVG and refuses SVGs with script, handlers or external links", () => {
    expect(contentMatchesType(text('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></svg>'), "image/svg+xml")).toBe(true);
    expect(contentMatchesType(text('<svg xmlns="http://www.w3.org/2000/svg"><use href="#a"/></svg>'), "image/svg+xml")).toBe(true);
    expect(contentMatchesType(text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "image/svg+xml")).toBe(false);
    expect(contentMatchesType(text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'), "image/svg+xml")).toBe(false);
    expect(contentMatchesType(text('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>'), "image/svg+xml")).toBe(false);
    expect(contentMatchesType(text('<svg><a xlink:href="javascript:alert(1)">x</a></svg>'), "image/svg+xml")).toBe(false);
    expect(contentMatchesType(text("<html><body>not an svg</body></html>"), "image/svg+xml")).toBe(false);
  });
});
