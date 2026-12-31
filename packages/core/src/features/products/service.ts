import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { branch, branchProduct, garage, garageModuleOverride, garageProduct } from "@bms-carvolf/database/schema";
import { effectiveProducts, jobProducts, productLabel, type ProductKey } from "@bms-carvolf/config/products";
import type { Tx } from "../../server/db/types";
import { readProducts } from "../../server/auth/products";
import { logPlatformActivity } from "../../server/platform-audit";
import { logActivity } from "../../server/audit";
import type { GarageContext, PlatformContext } from "../../server/auth/session";

export class ProductError extends Error {}

/** Foundation policy: preserve access to historical records until a read-only retirement mode ships. */
async function assertUnused(tx: Tx, garageId: string, product: ProductKey, branchId?: string) {
  const branchFilter = branchId ? sql`and branch_id = ${branchId}::uuid` : sql``;
  const result = jobProducts([product]).length
    ? await tx.execute(sql`select 1 from job where garage_id = ${garageId}::uuid and product_key = ${product} ${branchFilter} limit 1`)
    : await tx.execute(sql`select 1 from (
        select garage_id from stock_movement where garage_id = ${garageId}::uuid ${branchFilter}
        union all select garage_id from purchase_order where garage_id = ${garageId}::uuid ${branchFilter}
        union all select garage_id from stock_level where garage_id = ${garageId}::uuid ${branchFilter}
        union all select garage_id from part where garage_id = ${garageId}::uuid and ${!branchId}
        union all select garage_id from supplier where garage_id = ${garageId}::uuid and ${!branchId}
      ) records limit 1`);
  if (result.rows.length) throw new ProductError(`Cannot turn off ${productLabel(product)} while it has records. Existing work and history must remain accessible.`);
}

/**
 * Detailing work is sold as services, a feature that is off until a Super Admin turns it on
 * (Garage Features). Giving a business Detailing Studio is that decision, so it turns them on too.
 */
export async function turnOnServices(tx: Tx, garageId: string, userId: string) {
  const values = { enabled: true, reason: "Turned on with Detailing Studio", updatedBy: userId, updatedAt: new Date() };
  await tx.insert(garageModuleOverride).values({ garageId, moduleKey: "job_services", ...values })
    .onConflictDoUpdate({ target: [garageModuleOverride.garageId, garageModuleOverride.moduleKey], set: values });
}

export async function setBusinessProduct(tx: Tx, actor: Pick<PlatformContext, "user" | "platform">, input: { garageId: string; product: ProductKey; enabled: boolean; reason: string }) {
  if (actor.platform.role !== "super_admin") throw new ProductError("Only a Super Admin can change product lines.");
  const [g] = await tx.select({ id: garage.id }).from(garage).where(and(eq(garage.id, input.garageId), isNull(garage.deletedAt))).for("update");
  if (!g) throw new ProductError("This business no longer exists.");
  const { products } = await readProducts(tx, g.id);
  if (products.includes(input.product) === input.enabled) return;
  if (!input.enabled) await assertUnused(tx, g.id, input.product);
  await tx.insert(garageProduct).values({ garageId: g.id, productKey: input.product, enabled: input.enabled, reason: input.reason, updatedBy: actor.user.id })
    .onConflictDoUpdate({ target: [garageProduct.garageId, garageProduct.productKey], set: { enabled: input.enabled, reason: input.reason, updatedBy: actor.user.id, updatedAt: new Date() } });
  if (input.product === "detailing" && input.enabled) await turnOnServices(tx, g.id, actor.user.id);
  await logPlatformActivity(tx, actor, g.id, { action: "update", entityType: "garage_product", entityId: g.id,
    summary: `${input.enabled ? "Enabled" : "Disabled"} ${input.product}: ${input.reason}`, before: { products }, after: input });
}

export async function setBranchProducts(tx: Tx, actor: GarageContext, input: { branchId: string; products: ProductKey[] | null }) {
  if (actor.support || actor.staff.roleKey !== "garage_admin") throw new ProductError("Only the business owner can change branch product lines.");
  const garageId = actor.garage.id;
  await tx.select({ id: garage.id }).from(garage).where(eq(garage.id, garageId)).for("update");
  const [b] = await tx.select({ id: branch.id }).from(branch).where(and(eq(branch.garageId, garageId), eq(branch.id, input.branchId), isNull(branch.deletedAt)));
  if (!b || !actor.branches.some((x) => x.id === b.id)) throw new ProductError("This branch is not available.");
  const before = await readProducts(tx, garageId, b.id);
  if (input.products?.some((p) => !before.products.includes(p))) throw new ProductError("Choose only product lines enabled for this business.");
  const after = effectiveProducts(before.products, input.products);
  for (const p of before.branchProducts) if (!after.includes(p)) await assertUnused(tx, garageId, p, b.id);
  await tx.update(branch).set({ inheritProducts: input.products === null, updatedAt: new Date() }).where(and(eq(branch.garageId, garageId), eq(branch.id, b.id)));
  await tx.delete(branchProduct).where(and(eq(branchProduct.garageId, garageId), eq(branchProduct.branchId, b.id)));
  if (input.products?.length) await tx.insert(branchProduct).values([...new Set(input.products)].map((productKey) => ({ garageId, branchId: b.id, productKey })));
  await logActivity(tx, actor, { action: "update", entityType: "branch_product", entityId: b.id, summary: "Updated branch product lines", before, after: { products: input.products } });
}
