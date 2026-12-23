import type { Metadata } from "next";
import { connection } from "next/server";
import { PageHeader } from "@/components/layout/page-header";
import { SupplierBillForm } from "@/features/inventory/supplier-bills/bill-form";
import { can } from "@bms-carvolf/authorization/access";
import { isInterState } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { billFormOptions, unbilledFor } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Enter Supplier Bill" };

/** ?supplier=<id> and ?branch=<id> preselect them (from a purchase order or a supplier). */
export default async function NewSupplierBillPage({ searchParams }: PageProps<"/supplier-bills/new">) {
  const ctx = await requireModule("supplier_bills", "create");
  const sp = await searchParams;
  await connection(); // starts on today's date
  const options = await billFormOptions();
  const supplier = options.suppliers.find((s) => s.id === sp.supplier);
  const branch = options.branches.find((b) => b.id === sp.branch) ?? options.branches.find((b) => b.id === options.defaultBranchId);
  const received = supplier && branch ? await unbilledFor(supplier.id, branch.id) : [];
  return (
    <>
      <PageHeader back="/supplier-bills" title="Enter Supplier Bill" description="Copy the bill the supplier gave you. It doesn't change stock." />
      <SupplierBillForm
        options={options}
        received={received}
        canPost={can(ctx.access, "supplier_bills", "edit")}
        defaults={{
          supplierId: supplier?.id ?? "",
          branchId: branch?.id ?? "",
          supplierBillNo: "",
          billDate: todayIST(),
          dueDate: "",
          interState: isInterState(supplier?.gstin, branch?.gstin),
          total: "",
          note: "",
          intent: "draft",
          lines: [{ purchaseOrderLineId: "", stockMovementId: "", description: "", quantity: "1", unitCost: "", taxRate: "1800" }],
        }}
      />
    </>
  );
}
