import "server-only";
import { and, eq } from "drizzle-orm";
import { branch, branchProduct, garage, garageProduct } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { branchLines, productDef, productLines, type ProductKey } from "@bms-carvolf/config/products";
import { logActivity } from "../../server/audit";
import type { GarageContext } from "../../server/auth/session";
import type { Tx } from "../../server/db/types";

export class BranchLinesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BranchLinesError";
  }
}

const labels = (keys: readonly ProductKey[]) => keys.map((k) => productDef(k).label).join(", ") || "none";

/**
 * Narrows a branch to some of the garage's product lines. The garage row is locked, as the console
 * locks it to switch a line, so the two can't cross. Every line ticked is stored as no rows, so a
 * line CarVolf switches on later reaches the branch too.
 */
export async function setBranchLines(tx: Tx, ctx: Pick<GarageContext, "user" | "garage" | "staff">, branchId: string, chosen: readonly ProductKey[]): Promise<{ changed: boolean; name: string }> {
  const g = ctx.garage.id;
  await tx.select({ id: garage.id }).from(garage).where(eq(garage.id, g)).for("update");
  const [b] = await tx.select({ id: branch.id, name: branch.name }).from(branch).where(liveInGarage(branch, g, eq(branch.id, branchId)));
  if (!b) throw new BranchLinesError("This branch no longer exists.");
  const lines = productLines((await tx.select({ key: garageProduct.productKey }).from(garageProduct).where(eq(garageProduct.garageId, g))).map((r) => r.key));
  if (chosen.some((k) => !lines.includes(k))) throw new BranchLinesError("Your garage no longer has one of these product lines. Reload the page and try again.");
  const next = lines.filter((k) => chosen.includes(k));
  if (next.length === 0) throw new BranchLinesError("Choose at least one product line.");

  const stored = (await tx.select({ key: branchProduct.productKey }).from(branchProduct).where(and(eq(branchProduct.garageId, g), eq(branchProduct.branchId, b.id)))).map((r) => r.key);
  const before = branchLines(lines, stored);
  const all = next.length === lines.length;
  if (before.join() === next.join() && all === (stored.length === 0)) return { changed: false, name: b.name };

  await tx.delete(branchProduct).where(and(eq(branchProduct.garageId, g), eq(branchProduct.branchId, b.id)));
  if (!all) await tx.insert(branchProduct).values(next.map((productKey) => ({ garageId: g, branchId: b.id, productKey })));
  await logActivity(tx, ctx, {
    action: "update",
    entityType: "branch",
    entityId: b.id,
    summary: `Product lines at ${b.name}: ${labels(next)}`,
    before: { products: before },
    after: { products: next },
  });
  return { changed: true, name: b.name };
}
