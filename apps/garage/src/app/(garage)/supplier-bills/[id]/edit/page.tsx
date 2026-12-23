import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { SupplierBillForm } from "@/features/inventory/supplier-bills/bill-form";
import { paiseToInput } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { billFormOptions, getSupplierBill, unbilledFor } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Edit Supplier Bill" };

export default async function EditSupplierBillPage({ params }: PageProps<"/supplier-bills/[id]/edit">) {
  await requireModule("supplier_bills", "edit");
  const { id } = await params;
  const [data, options] = await Promise.all([getSupplierBill(id), billFormOptions()]);
  if (!data) notFound();
  const { bill, lines } = data;
  if (bill.status !== "draft") redirect(`/supplier-bills/${id}`);
  const received = await unbilledFor(bill.supplierId, bill.branchId, id);
  return (
    <>
      <PageHeader back={`/supplier-bills/${id}`} title={`Edit Bill ${bill.supplierBillNo}`} description={data.supplier.name} />
      <SupplierBillForm
        billId={id}
        options={options}
        received={received}
        canPost
        defaults={{
          supplierId: bill.supplierId,
          branchId: bill.branchId,
          supplierBillNo: bill.supplierBillNo,
          billDate: bill.billDate,
          dueDate: bill.dueDate,
          interState: bill.isInterState,
          total: paiseToInput(bill.total),
          note: bill.note ?? "",
          intent: "draft",
          lines: lines.map(({ line: l }) => ({ purchaseOrderLineId: l.purchaseOrderLineId ?? "", stockMovementId: l.stockMovementId ?? "", description: l.description, quantity: fromMilli(toMilli(l.quantity)), unitCost: paiseToInput(l.unitCost), taxRate: String(l.taxRate) })),
        }}
      />
    </>
  );
}
