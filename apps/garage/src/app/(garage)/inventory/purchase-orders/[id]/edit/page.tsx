import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PurchaseOrderForm } from "@/features/inventory/purchase-orders/po-form";
import { getPurchaseOrder, purchaseOrderFormOptions } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { paiseToInput, type PurchaseOrderInput } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Edit Purchase Order" };

export default async function EditPurchaseOrderPage({ params }: PageProps<"/inventory/purchase-orders/[id]/edit">) {
  await requireModule("inventory", "edit");
  const { id } = await params;
  const [data, options] = await Promise.all([getPurchaseOrder(id), purchaseOrderFormOptions()]);
  if (!data) notFound();
  // Only drafts are editable; placed orders go back to their detail page.
  if (data.po.status !== "draft") redirect(`/inventory/purchase-orders/${id}`);
  const po = data.po;

  const defaults: PurchaseOrderInput = {
    supplierId: po.supplierId ?? "",
    branchId: po.branchId,
    expectedDate: po.expectedDate ?? "",
    paymentTermsDays: po.paymentTermsDays != null ? String(po.paymentTermsDays) : "",
    notes: po.notes ?? "",
    intent: "draft",
    lines: data.lines.map((l) => ({ partId: l.partId, quantity: fromMilli(toMilli(l.quantityOrdered)), unitCost: paiseToInput(l.unitCost), taxRate: String(l.taxRate) })),
  };

  return (
    <>
      <PageHeader back={`/inventory/purchase-orders/${id}`} title={`Edit ${po.number}`} description={data.supplier ? `Draft for ${data.supplier.name}.` : "Draft. No supplier chosen yet."} />
      <PurchaseOrderForm options={options} poId={po.id} defaults={defaults} canPlace />
    </>
  );
}
