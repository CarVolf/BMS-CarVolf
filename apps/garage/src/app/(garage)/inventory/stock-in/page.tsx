import type { Metadata } from "next";
import { connection } from "next/server";
import { Lock } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@bms-carvolf/ui/card";
import { purchaseOrderFormOptions, receivablePurchaseOrders } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { StockInMobile } from "@/features/inventory/stock-in/stock-in-mobile";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Stock In" };

/**
 * Opened from the QR on Part In, usually on a phone: receive a purchase order or record parts
 * bought without one, typing quantities or scanning each part's barcode or QR.
 */
export default async function StockInPage() {
  const ctx = await requireModule("inventory");
  await connection(); // open orders and stock change with every receipt
  const canRecord = can(ctx.access, "inventory", "edit");

  if (!canRecord) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
        <PageHeader back="/inventory/part-in" title="Stock In" description={ctx.branch.name} />
        <Card>
          <EmptyState icon={Lock} title="View only" description="Your role can't add stock. Ask your Garage Admin for Inventory edit access." />
        </Card>
      </div>
    );
  }

  const [pos, options] = await Promise.all([receivablePurchaseOrders(), purchaseOrderFormOptions()]);
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <PageHeader back="/inventory/part-in" title="Stock In" description={`Parts received at ${ctx.branch.name}.`} />
      <StockInMobile
        pos={pos}
        branchName={ctx.branch.name}
        parts={options.parts.map((p) => ({ id: p.id, name: p.name, partNumber: p.partNumber, fits: p.fits, unit: p.unit, purchasePrice: p.purchasePrice, keepsBatches: p.keepsBatches }))}
        suppliers={options.suppliers.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name }))}
      />
    </div>
  );
}
