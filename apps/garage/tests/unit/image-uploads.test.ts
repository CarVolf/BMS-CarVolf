import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";

/*
 * The upload paths that don't go through a garage form: approval supporting files (kept in the
 * database) and email attachments. Both hold images to the shared limit and leave other files be.
 */

const attached = vi.hoisted(() => ({ file: null as null | { bytes: Buffer; contentType: string } }));
vi.mock("@bms-carvolf/core/server/auth/session", () => ({
  ForbiddenError: class extends Error {},
  assertPlatform: async () => ({ user: { id: "u1", name: "CarVolf" }, platform: { role: "super_admin" } }),
}));
vi.mock("@bms-carvolf/core/server/db", () => ({ db: { transaction: async (run: (tx: unknown) => unknown) => run({}) } }));
vi.mock("@bms-carvolf/core/features/platform/subscriptions", () => ({ changePlan: vi.fn(), SubscriptionError: class extends Error {} }));
vi.mock("@bms-carvolf/core/features/platform/approvals/service", () => ({
  ApprovalError: class extends Error {},
  approveChangeRequest: vi.fn(),
  rejectChangeRequest: vi.fn(),
  attachDecisionFile: async (_tx: unknown, _ctx: unknown, _id: string, file: { bytes: Buffer; contentType: string }) => {
    attached.file = file;
  },
}));

/** A photo far over the limit: random pixels compress worst. */
async function bigPhoto() {
  const data = Buffer.alloc(1800 * 1200 * 3);
  let x = 99;
  for (let i = 0; i < data.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    data[i] = x >> 16;
  }
  return sharp(data, { raw: { width: 1800, height: 1200, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}
const form = (bytes: Uint8Array, name: string, type: string) => {
  const f = new FormData();
  f.set("file", new File([new Uint8Array(bytes)], name, { type }));
  return f;
};

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "cv-uploads-"));
  process.env.LOCAL_UPLOAD_DIR = dir;
  delete process.env.BLOB_READ_WRITE_TOKEN;
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("approval supporting files", () => {
  const reject = async (body: FormData) => {
    attached.file = null;
    const { rejectChangeRequestAction } = await import("@bms-carvolf/core/features/platform/approvals/actions");
    return rejectChangeRequestAction("r1", { note: "Wrong GSTIN" }, body);
  };

  it("stores an image over the limit within it", async () => {
    const photo = await bigPhoto();
    expect(photo.length).toBeGreaterThan(IMAGE_MAX_BYTES);
    expect((await reject(form(photo, "certificate.jpg", "image/jpeg"))).ok).toBe(true);
    expect(attached.file!.bytes.length).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
  }, 60_000);

  it("keeps a PDF exactly as sent, whatever its size", async () => {
    const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(IMAGE_MAX_BYTES * 2, 1)]);
    expect((await reject(form(pdf, "gst.pdf", "application/pdf"))).ok).toBe(true);
    expect(attached.file!.bytes.equals(pdf)).toBe(true);
  });

  it("says what to do with an image that can't be read, and attaches nothing", async () => {
    const r = await reject(form(Buffer.from([0xff, 0xd8, 0xff, 0, 0]), "x.jpg", "image/jpeg"));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Export it again/);
    expect(attached.file).toBeNull();
  });
});

describe("email image attachments", () => {
  it("fits an image to the limit and reports the stored size", async () => {
    const { uploadImageAttachment } = await import("@bms-carvolf/core/features/platform/owner-emails/attachment-actions");
    const r = await uploadImageAttachment(form(await bigPhoto(), "bay.jpg", "image/jpeg"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.size).toBeLessThanOrEqual(IMAGE_MAX_BYTES);
    expect((await readFile(path.join(dir, r.data.url.slice("/uploads/".length)))).length).toBe(r.data.size);
  }, 60_000);

  it("never lets the browser send an image straight to storage", async () => {
    const { DIRECT_UPLOAD_TYPES } = await import("@bms-carvolf/core/features/platform/owner-emails/attachments");
    expect(DIRECT_UPLOAD_TYPES).toContain("application/pdf");
    expect(DIRECT_UPLOAD_TYPES.filter((t) => t.startsWith("image/"))).toEqual([]);
  });
});
