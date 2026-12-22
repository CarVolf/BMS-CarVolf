import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";

/* Garage icon and cover uploads, and Super Admin brand assets (local storage driver). */

const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ garage: null as unknown, platform: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    assertCan: async (module: string, right: string) => {
      const c = auth.garage as { access: { permissions: Record<string, string[]> } };
      if (!c.access.permissions[module]?.includes(right)) throw new ForbiddenError("You don't have access to this.");
      return c;
    },
    assertPlatform: async (_area: string, opts: { superAdmin?: boolean } = {}) => {
      const c = auth.platform as { platform: { role: string } } | null;
      if (!c) throw new ForbiddenError();
      if (opts.superAdmin && c.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
      return c;
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, updateTag: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));

const PIXEL = await sharp({ create: { width: 1, height: 1, channels: 4, background: "#1c70d4" } }).png().toBuffer();
const png = (name = "a.png") => new File([new Uint8Array(PIXEL)], name, { type: "image/png" });

describe.skipIf(!url)("brand and garage images (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `img-${stamp}`;
  let garageId = "";
  let dir = "";
  let savedAssets: unknown;

  const garageCtx = (rights: string[]) => ({
    user: { id: userId, name: "Owner", email: `${userId}@example.test` },
    garage: { id: garageId, name: "Image Garage", code: `IMG${stamp}`, status: "active" },
    staff: { id: "00000000-0000-7000-8000-000000000001", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" },
    branch: null,
    access: { modules: ["garage_profile"], permissions: { garage_profile: rights } },
    support: false,
    supportGrant: null,
    platform: null,
  });
  const platformCtx = (role: "super_admin" | "admin") => ({ user: { id: userId, name: "CarVolf", email: `${userId}@example.test` }, platform: { role, areas: ["branding"] } });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "cv-uploads-"));
    process.env.LOCAL_UPLOAD_DIR = dir;
    delete process.env.BLOB_READ_WRITE_TOKEN;
    await db.insert(schema.user).values({ id: userId, name: "Owner", email: `${userId}@example.test` });
    const [g] = await db.insert(schema.garage).values({ code: `IMG${stamp}`, name: "Image Garage" }).returning();
    garageId = g!.id;
    const [row] = await db.select().from(schema.platformSetting).where(eq(schema.platformSetting.key, "brand_assets"));
    savedAssets = row?.value;
  });

  afterAll(async () => {
    if (savedAssets === undefined) await db.delete(schema.platformSetting).where(eq(schema.platformSetting.key, "brand_assets"));
    else await db.update(schema.platformSetting).set({ value: savedAssets as Record<string, unknown> }).where(eq(schema.platformSetting.key, "brand_assets"));
    await db.delete(schema.activityLog).where(eq(schema.activityLog.entityId, "brand_assets"));
    if (garageId) {
      await db.delete(schema.activityLog).where(eq(schema.activityLog.garageId, garageId));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await rm(dir, { recursive: true, force: true });
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("lets a garage with profile Edit upload, replace and remove its icon", async () => {
    auth.garage = garageCtx(["view", "edit"]);
    const { uploadGarageImage, removeGarageImage } = await import("@bms-carvolf/core/features/garage-profile/image-actions");
    const form = new FormData();
    form.set("kind", "icon");
    form.set("file", png());
    const first = await uploadGarageImage(form);
    expect(first.ok).toBe(true);
    const [g1] = await db.select({ logoKey: schema.garage.logoKey }).from(schema.garage).where(eq(schema.garage.id, garageId));
    expect(g1!.logoKey).toMatch(new RegExp(`^/uploads/garages/${garageId}/icon/.+\\.png$`));

    const again = new FormData();
    again.set("kind", "icon");
    again.set("file", png("b.png"));
    expect((await uploadGarageImage(again)).ok).toBe(true);
    // The replaced file is deleted; one icon file remains.
    expect(await readdir(path.join(dir, "garages", garageId, "icon"))).toHaveLength(1);

    expect((await removeGarageImage("icon")).ok).toBe(true);
    const [g2] = await db.select({ logoKey: schema.garage.logoKey }).from(schema.garage).where(eq(schema.garage.id, garageId));
    expect(g2!.logoKey).toBeNull();
  });

  it("refuses without profile Edit, and refuses non-images", async () => {
    auth.garage = garageCtx(["view"]);
    const { uploadGarageImage } = await import("@bms-carvolf/core/features/garage-profile/image-actions");
    const form = new FormData();
    form.set("kind", "cover");
    form.set("file", png());
    expect((await uploadGarageImage(form)).ok).toBe(false);

    auth.garage = garageCtx(["view", "edit"]);
    const bad = new FormData();
    bad.set("kind", "cover");
    bad.set("file", new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }));
    expect((await uploadGarageImage(bad)).message).toMatch(/PNG, JPG or WebP/);
  });

  it("lets only a Super Admin change brand assets", async () => {
    const { uploadBrandAsset, removeBrandAsset } = await import("@bms-carvolf/core/features/platform/branding/assets-actions");
    const form = () => {
      const f = new FormData();
      f.set("slot", "garageIcon");
      f.set("file", png());
      return f;
    };
    auth.platform = platformCtx("admin");
    expect((await uploadBrandAsset(form())).ok).toBe(false);

    auth.platform = platformCtx("super_admin");
    const r = await uploadBrandAsset(form());
    expect(r.ok).toBe(true);
    const [row] = await db.select().from(schema.platformSetting).where(eq(schema.platformSetting.key, "brand_assets"));
    expect((row!.value as Record<string, string>).garageIcon).toMatch(/^\/uploads\/platform\/garageIcon\//);
    expect((await removeBrandAsset("garageIcon")).ok).toBe(true);
    const [after] = await db.select().from(schema.platformSetting).where(eq(schema.platformSetting.key, "brand_assets"));
    expect((after!.value as Record<string, string>).garageIcon).toBeUndefined();
  });
});
