import "server-only";
import { asc, eq, isNotNull } from "drizzle-orm";
import { part, supplier } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { db } from "../../../server/db";
import { requireModule } from "../../../server/auth/session";
import { reorderList, type ReorderFilters } from "./service";

/** The reorder list at the active branch, with the suppliers it can order from. */
export async function getReorderList(f: ReorderFilters) {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  const [list, suppliers, categories] = await Promise.all([
    reorderList(db, { garageId: g, branchId: ctx.branch.id }, f),
    db.select({ id: supplier.id, name: supplier.name }).from(supplier).where(liveInGarage(supplier, g, eq(supplier.isActive, true))).orderBy(asc(supplier.name)),
    db.selectDistinct({ name: part.category }).from(part).where(liveInGarage(part, g, isNotNull(part.category))).orderBy(asc(part.category)),
  ]);
  return { ...list, suppliers, categories: categories.map((c) => c.name!) };
}
