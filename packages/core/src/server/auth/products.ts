import "server-only";
import { and, eq } from "drizzle-orm";
import { branch, branchProduct, garageProduct } from "@bms-carvolf/database/schema";
import { effectiveProducts } from "@bms-carvolf/config/products";
import type { DbOrTx } from "../db/types";

export async function readProducts(conn: DbOrTx, garageId: string, branchId?: string | null) {
  const business = await conn.select({ key: garageProduct.productKey }).from(garageProduct)
    .where(and(eq(garageProduct.garageId, garageId), eq(garageProduct.enabled, true)));
  const products = effectiveProducts(business.map((p) => p.key), null);
  if (!branchId) return { products, branchProducts: products };
  const [selected] = await conn.select({ inherit: branch.inheritProducts }).from(branch)
    .where(and(eq(branch.garageId, garageId), eq(branch.id, branchId)));
  if (!selected) return { products, branchProducts: [] };
  if (selected.inherit) return { products, branchProducts: products };
  const rows = await conn.select({ key: branchProduct.productKey }).from(branchProduct)
    .where(and(eq(branchProduct.garageId, garageId), eq(branchProduct.branchId, branchId)));
  return { products, branchProducts: effectiveProducts(products, rows.map((p) => p.key)) };
}

/**
 * Whether a branch keeps stock. One that doesn't use Inventory Management holds none and raises no
 * purchase orders: the database refuses both, so work there bills catalogue parts without them.
 */
export async function branchUsesInventory(conn: DbOrTx, garageId: string, branchId: string): Promise<boolean> {
  return (await readProducts(conn, garageId, branchId)).branchProducts.includes("inventory");
}
