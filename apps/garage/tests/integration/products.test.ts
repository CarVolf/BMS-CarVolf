import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { readProducts } from "@bms-carvolf/core/server/auth/products";
import { setBusinessProduct, setBranchProducts } from "@bms-carvolf/core/features/products/service";
import type { GarageContext, PlatformContext } from "@bms-carvolf/core/server/auth/session";
import { createBackup } from "@bms-carvolf/core/server/backup/create";
import { openBackupFor, restoreBackup } from "@bms-carvolf/core/server/backup/restore";

process.env.BACKUP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("product foundation (database and encrypted restore)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString();
  let garageId: string;
  let branchId: string;
  let otherId: string;
  let otherBranch: string;
  const userId = `products-${stamp}`;
  const actor = { user: { id: userId, name: "Product Admin", email: `${userId}@example.test` }, platform: { role: "super_admin", areas: ["features"] } } as PlatformContext;
  const owner = () => ({ ...actor, garage: { id: garageId, name: "Products", code: `PR${stamp}`, status: "active" }, staff: { id: "", name: "Owner", roleKey: "garage_admin", roleName: "Owner" }, branches: [{ id: branchId }], branch: { id: branchId }, support: false }) as GarageContext;
  const change = (product: "garage" | "inventory", enabled: boolean) => db.transaction((tx) => setBusinessProduct(tx, actor, { garageId, product, enabled, reason: "Product pilot setup" }));
  beforeAll(async () => {
    await db.insert(schema.user).values({ id: userId, name: "Product Admin", email: `${userId}@example.test` });
    const [g, other] = await db.insert(schema.garage).values([{ code: `PR${stamp}`, name: "Products" }, { code: `PX${stamp}`, name: "Other" }]).returning();
    garageId = g!.id; otherId = other!.id;
    const [b, ob] = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Main" }, { garageId: otherId, code: "MAIN", name: "Other" }]).returning();
    branchId = b!.id; otherBranch = ob!.id;
  });
  afterAll(async () => {
    for (const g of [garageId, otherId]) await db.delete(schema.garage).where(eq(schema.garage.id, g));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });
  it("initializes both products for every onboarding path and inherits them at a branch", async () => {
    expect(await readProducts(db, garageId, branchId)).toEqual({ products: ["garage", "inventory"], branchProducts: ["garage", "inventory"] });
  });
  it("rejects non-super-admin changes and cross-tenant branch selections", async () => {
    await expect(db.transaction((tx) => setBusinessProduct(tx, { ...actor, platform: { ...actor.platform, role: "admin" } }, { garageId, product: "garage", enabled: false, reason: "No access" }))).rejects.toThrow("Super Admin");
    await expect(db.transaction((tx) => setBranchProducts(tx, owner(), { branchId: otherBranch, products: [] }))).rejects.toThrow("not available");
    await expect(db.insert(schema.branchProduct).values({ garageId, branchId: otherBranch, productKey: "garage" })).rejects.toThrow();
  });
  it("supports an explicit empty branch, inheritance and business intersection", async () => {
    await db.transaction((tx) => setBranchProducts(tx, owner(), { branchId, products: [] }));
    expect((await readProducts(db, garageId, branchId)).branchProducts).toEqual([]);
    await db.transaction((tx) => setBranchProducts(tx, owner(), { branchId, products: null }));
    await change("garage", false);
    expect((await readProducts(db, garageId, branchId)).branchProducts).toEqual(["inventory"]);
    expect((await readProducts(db, otherId, otherBranch)).products).toEqual(["garage", "inventory"]);
    await expect(db.transaction((tx) => setBranchProducts(tx, owner(), { branchId, products: ["garage"] }))).rejects.toThrow("enabled for this business");
    const logs = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage_product")));
    expect(logs).toHaveLength(1);
    await change("garage", false);
    const again = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, garageId), eq(schema.activityLog.entityType, "garage_product")));
    expect(again).toHaveLength(1);
    await change("garage", true);
  });
  it("blocks stale operational writes and preserves historical records on deactivation", async () => {
    await change("inventory", false);
    await expect(db.insert(schema.part).values({ garageId, partNumber: "BLOCKED", name: "Blocked", sellingPrice: 100 })).rejects.toThrow();
    await change("inventory", true);
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "KEEP", name: "Keep", sellingPrice: 100 }).returning();
    await expect(change("inventory", false)).rejects.toThrow("records");
    expect((await readProducts(db, garageId)).products).toContain("inventory");
    await db.delete(schema.part).where(and(eq(schema.part.garageId, garageId), eq(schema.part.id, p!.id)));
  });
  it("restores business data without restoring old product or branch access", async () => {
    const [c] = await db.insert(schema.customer).values({ garageId, code: "C1", name: "Before backup", phone: "+919800001234" }).returning();
    const backup = await createBackup({ garageId, kind: "manual", userId });
    const [stored] = await db.select().from(schema.garageBackup).where(eq(schema.garageBackup.id, backup.id));
    const opened = openBackupFor(garageId, stored!.data!);
    await change("garage", false);
    await db.transaction((tx) => setBranchProducts(tx, owner(), { branchId, products: [] }));
    await db.update(schema.customer).set({ name: "Changed" }).where(eq(schema.customer.id, c!.id));
    await restoreBackup({ garageId, opened, backupId: backup.id, safetyBackupId: backup.id, actor: owner(), headers: new Headers() });
    expect((await db.select().from(schema.customer).where(eq(schema.customer.id, c!.id)))[0]!.name).toBe("Before backup");
    expect(await readProducts(db, garageId, branchId)).toEqual({ products: ["inventory"], branchProducts: [] });
    await db.delete(schema.customer).where(eq(schema.customer.garageId, garageId));
  });
});
