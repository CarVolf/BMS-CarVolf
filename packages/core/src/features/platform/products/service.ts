import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { garage, garageProduct, role } from "@bms-carvolf/database/schema";
import { LINE_ROLE_TEMPLATES } from "@bms-carvolf/config/role-templates";
import { DEFAULT_PRODUCTS, PRODUCT_LINES_REMOVABLE, productDef, productLines } from "@bms-carvolf/config/products";
import type { Tx } from "../../../server/db/types";
import { logPlatformActivity } from "../../../server/platform-audit";
import type { PlatformContext } from "../../../server/auth/session";
import { REMOVAL_LOCKED, type SetProductLineValues } from "./schemas";

/*
 * Switching a product line for one garage. The garage row is locked, so two admins apply in order,
 * and the change is written to the garage's activity trail in the same transaction. Sessions cache
 * access for up to 60 s, so signed-in staff see it on their next request after that.
 */

export class ProductLineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProductLineError";
  }
}

/** Returns false when the line was already that way. `removable` is the gate; tests open it. */
export async function setProductLine(tx: Tx, ctx: PlatformContext, v: SetProductLineValues, removable = PRODUCT_LINES_REMOVABLE): Promise<{ changed: boolean; garageName: string }> {
  const [g] = await tx.select({ id: garage.id, name: garage.name }).from(garage).where(and(eq(garage.id, v.garageId), isNull(garage.deletedAt))).for("update");
  if (!g) throw new ProductLineError("This garage no longer exists.");
  // tenant-scope: one garage's product lines
  const stored = (await tx.select({ key: garageProduct.productKey }).from(garageProduct).where(eq(garageProduct.garageId, g.id))).map((r) => r.key);
  const before = productLines(stored);
  if (before.includes(v.productKey) === v.enabled) return { changed: false, garageName: g.name };
  if (!v.enabled) {
    if (!removable) throw new ProductLineError(REMOVAL_LOCKED);
    if (before.length === 1) throw new ProductLineError("A garage needs at least one product line. Switch another one on first.");
  }

  // No rows means the defaults: store them first, or this one change would replace them.
  if (stored.length === 0) {
    await tx.insert(garageProduct).values(DEFAULT_PRODUCTS.map((productKey) => ({ garageId: g.id, productKey, updatedBy: ctx.user.id })));
  }
  if (v.enabled) {
    await tx.insert(garageProduct).values({ garageId: g.id, productKey: v.productKey, updatedBy: ctx.user.id });
    // Roles that come with the line. One the garage already has keeps its rights.
    const roles = LINE_ROLE_TEMPLATES.filter((t) => t.line === v.productKey);
    if (roles.length) {
      await tx
        .insert(role)
        .values(roles.map((t) => ({ garageId: g.id, key: t.key, name: t.name, description: t.description, isSystem: true, permissions: t.permissions })))
        .onConflictDoNothing({ target: [role.garageId, role.key] });
    }
  } else await tx.delete(garageProduct).where(and(eq(garageProduct.garageId, g.id), eq(garageProduct.productKey, v.productKey)));

  const after = before.includes(v.productKey) ? before.filter((k) => k !== v.productKey) : [...before, v.productKey];
  await logPlatformActivity(tx, ctx, g.id, {
    action: "update",
    entityType: "garage_product",
    entityId: g.id,
    summary: `CarVolf switched ${productDef(v.productKey).label} ${v.enabled ? "on" : "off"} for ${g.name}: ${v.reason}`,
    before: { products: before },
    after: { products: after, reason: v.reason },
  });
  return { changed: true, garageName: g.name };
}
