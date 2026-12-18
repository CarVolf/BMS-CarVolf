import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
// Cached readers run uncached here; tags are cleared as no-ops.
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined, updateTag: () => undefined, cacheLife: () => undefined, cacheTag: () => undefined }));

const url = process.env.TEST_DATABASE_URL;

/*
 * Console Settings: Super Admin only; console roles drive their Admins' areas; document terms
 * reach garages without their own.
 */

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {
    constructor(message = "You don't have permission to do that.") {
      super(message);
      this.name = "ForbiddenError";
    }
  }
  const guard = async (area?: string, opts: { superAdmin?: boolean } = {}) => {
    const ctx = h.ctx as { platform: { role: string; areas: string[] } } | null;
    if (!ctx?.platform) throw new ForbiddenError();
    if (area && !ctx.platform.areas.includes(area)) throw new ForbiddenError();
    if (opts.superAdmin && ctx.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
    return ctx;
  };
  return { ForbiddenError, assertPlatform: guard, requirePlatform: guard, getContext: async () => h.ctx };
});

describe.skipIf(!url)("console settings (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString(36);
  const userId = `cs-test-${stamp}`;
  const otherUser = `cs-admin-${stamp}`;
  const roleIds: string[] = [];
  let garageId = "";
  let settings: typeof import("@bms-carvolf/core/features/platform/console-settings/actions");

  const signIn = (role: "admin" | "super_admin") => {
    h.ctx = { user: { id: userId, name: "Console Tester", email: `${userId}@example.test` }, platform: { role, areas: ["admins"] }, garage: null, staff: null };
  };

  beforeAll(async () => {
    await db.insert(schema.user).values([
      { id: userId, name: "Console Tester", email: `${userId}@example.test` },
      { id: otherUser, name: "Support Person", email: `${otherUser}@example.test` },
    ]);
    const [g] = await db.insert(schema.garage).values({ code: `CS${stamp.toUpperCase()}`, name: `ZZ Console ${stamp}` }).returning();
    garageId = g!.id;
    settings = await import("@bms-carvolf/core/features/platform/console-settings/actions");
  });

  afterAll(async () => {
    await db.delete(schema.platformAdmin).where(eq(schema.platformAdmin.userId, otherUser));
    if (roleIds.length) await db.delete(schema.platformRole).where(inArray(schema.platformRole.id, roleIds));
    await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    await db.delete(schema.user).where(inArray(schema.user.id, [userId, otherUser]));
    await pool.end();
    await (globalThis as { pool?: Pool }).pool?.end();
  });

  it("is for Super Admins only", async () => {
    signIn("admin");
    expect((await settings.savePaymentMethods({ items: "UPI" })).ok).toBe(false);
    expect((await settings.saveConsoleRole(null, { name: `ZZ Role ${stamp}`, areas: ["garages"] })).ok).toBe(false);
  });

  it("console roles set and follow their Admins' areas; deleting keeps the areas", async () => {
    signIn("super_admin");
    const made = await settings.saveConsoleRole(null, { name: `ZZ Support ${stamp}`, description: "", areas: ["garages", "approvals"] });
    if (!made.ok) throw new Error(made.message);
    roleIds.push(made.data.id);
    expect((await settings.saveConsoleRole(null, { name: `zz support ${stamp}`, areas: ["garages"] })).ok).toBe(false); // same name, any case

    const [admin] = await db.insert(schema.platformAdmin).values({ userId: otherUser, role: "admin", areas: ["garages", "approvals"], platformRoleId: made.data.id, status: "active" }).returning();
    const r = await settings.saveConsoleRole(made.data.id, { name: `ZZ Support ${stamp}`, areas: ["garages", "plans"] });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/1 admin/) });
    const areasOf = async () => (await db.select().from(schema.platformAdmin).where(eq(schema.platformAdmin.id, admin!.id)))[0]!;
    expect((await areasOf()).areas.sort()).toEqual(["garages", "plans"]);

    expect((await settings.deleteConsoleRole(made.data.id)).ok).toBe(true);
    const after = await areasOf();
    expect(after).toMatchObject({ platformRoleId: null });
    expect(after.areas.sort()).toEqual(["garages", "plans"]);
  });

  it("document terms reach garages without their own; tax rates need exactly one default", async () => {
    signIn("super_admin");
    const { getDocumentSettings } = await import("@bms-carvolf/core/features/settings/settings-store");
    try {
      const saved = await settings.saveDocumentDefaults({ estimateValidityDays: "21", gatePassOtpMinutes: "30", invoiceTerms: "Subject to Jaipur jurisdiction.", estimateTerms: "", footerLine: "" });
      expect(saved.ok).toBe(true);
      expect(await getDocumentSettings(garageId)).toMatchObject({ estimateValidityDays: 21, invoiceTerms: "Subject to Jaipur jurisdiction." });
    } finally {
      await db.delete(schema.platformSetting).where(eq(schema.platformSetting.key, "document_defaults"));
    }
    expect((await getDocumentSettings(garageId)).estimateValidityDays).toBe(15);

    const two = await settings.saveTaxDefaults({ rates: [
      { category: "Spare Parts", hsnSac: "8708", rate: "1800", isDefault: true },
      { category: "Labour", hsnSac: "998714", rate: "1800", isDefault: true },
    ] });
    expect(two).toMatchObject({ ok: false, message: expect.stringMatching(/exactly one/) });
  });
});
