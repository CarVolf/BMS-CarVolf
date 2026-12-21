import { afterEach, describe, expect, it, vi } from "vitest";
import { canPrepareImage, compressImage, HeicNotReadableError, isHeic } from "@bms-carvolf/utils/image-compress";

const PHOTO = { maxBytes: 256 * 1024, sendLimit: 3 * 1024 * 1024, convertTo: "image/jpeg" as const };

describe("isHeic", () => {
  it("knows HEIC and HEIF by type", () => {
    expect(isHeic({ type: "image/heic", name: "IMG_0412.HEIC" })).toBe(true);
    expect(isHeic({ type: "image/heif", name: "photo" })).toBe(true);
    expect(isHeic({ type: "image/heic-sequence", name: "burst" })).toBe(true);
  });

  it("knows them by name when the picker gives no type", () => {
    expect(isHeic({ type: "", name: "IMG_0412.HEIC" })).toBe(true);
    expect(isHeic({ type: "application/octet-stream", name: "brake-pads.heif" })).toBe(true);
  });

  it("goes by the type when there is one", () => {
    expect(isHeic({ type: "image/jpeg", name: "IMG_0412.heic" })).toBe(false);
    expect(isHeic({ type: "", name: "brake-pads.jpg" })).toBe(false);
  });
});

describe("canPrepareImage", () => {
  it("takes JPEG, PNG and WebP always, and HEIC only when photos become JPEG", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"]) expect(canPrepareImage({ type, name: "a" })).toBe(true);
    expect(canPrepareImage({ type: "image/heic", name: "a.heic" }, { convertTo: "image/jpeg" })).toBe(true);
    expect(canPrepareImage({ type: "", name: "a.heic" }, { convertTo: "image/jpeg" })).toBe(true);
    expect(canPrepareImage({ type: "image/heic", name: "a.heic" })).toBe(false);
  });

  it("refuses other files", () => {
    expect(canPrepareImage({ type: "image/gif", name: "a.gif" }, { convertTo: "image/jpeg" })).toBe(false);
    expect(canPrepareImage({ type: "", name: "notes.txt" }, { convertTo: "image/jpeg" })).toBe(false);
  });
});

describe("compressImage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never hands back a HEIC: a browser that can't decode it gets HeicNotReadableError", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new DOMException("The source image could not be decoded.", "InvalidStateError")));
    const heic = new File([new Uint8Array(64)], "IMG_0412.HEIC", { type: "image/heic" });
    await expect(compressImage(heic, PHOTO)).rejects.toBeInstanceOf(HeicNotReadableError);
    await expect(compressImage(heic, PHOTO)).rejects.toThrow(/JPG, PNG or WebP/);
  });

  it("leaves HEIC alone when not converting (logos and covers)", async () => {
    const heic = new File([new Uint8Array(64)], "logo.heic", { type: "image/heic" });
    expect(await compressImage(heic, { maxBytes: 1024, sendLimit: 1024 })).toBe(heic);
  });

  it("leaves a small JPEG untouched", async () => {
    const jpg = new File([new Uint8Array(64)], "brake-pads.jpg", { type: "image/jpeg" });
    expect(await compressImage(jpg, PHOTO)).toBe(jpg);
  });
});
