import Link from "next/link";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { part, stockLevel, purchaseOrder } from "@bms-carvolf/database/schema";
import { db } from "@bms-carvolf/core/server/db";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";

export async function InventoryOverview() {
  const ctx = await assertCan("inventory", "view");
  const g = ctx.garage.id;
  const branchId = ctx.branch.id;
  const settings = await getInventorySettings(g);
  const [[low], [orders]] = await Promise.all([
    db.select({ n: count() }).from(part)
      .leftJoin(stockLevel, and(eq(stockLevel.partId, part.id), eq(stockLevel.garageId, g), eq(stockLevel.branchId, branchId)))
      .where(and(eq(part.garageId, g), eq(part.isActive, true), isNull(part.deletedAt), settings.trackQuantity
        ? sql`coalesce(${stockLevel.onHand}, 0) - coalesce(${stockLevel.reserved}, 0) <= ${part.reorderLevel}`
        : eq(part.isAvailable, false))),
    db.select({ n: count() }).from(purchaseOrder).where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.branchId, branchId), inArray(purchaseOrder.status, ["pending", "partially_received"]))),
  ]);
  return <Card>
    <CardHeader><CardTitle>Inventory Management · {ctx.branch.name}</CardTitle></CardHeader>
    <CardContent className="grid gap-4 sm:grid-cols-2">
      <Link href="/inventory/parts" className="text-sm text-primary hover:underline">{low?.n ?? 0} {settings.trackQuantity ? "parts at or below reorder level" : "parts out of stock"}</Link>
      <Link href="/inventory/purchase-orders" className="text-sm text-primary hover:underline">{orders?.n ?? 0} purchase orders awaiting delivery</Link>
    </CardContent>
  </Card>;
}
