import type { Metadata } from "next";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { SupplierPaymentsTable } from "@/features/inventory/supplier-bills/payments-table";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { billSupplierOptions, listSupplierPayments } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Payments to Suppliers" };

export default async function SupplierPaymentsPage({ searchParams }: PageProps<"/supplier-bills/payments">) {
  const ctx = await requireModule("supplier_bills");
  const sp = await searchParams;
  const params = parseListParams(sp);
  const supplier = typeof sp.supplier === "string" ? sp.supplier : undefined;
  const [{ rows, total }, suppliers] = await Promise.all([listSupplierPayments(params, { supplier }), billSupplierOptions()]);
  return (
    <>
      <PageHeader title="Payments Made" description="Payments to suppliers, and the bills they covered." />
      <PageTabs section="supplier_bills" access={ctx.access} label="Supplier bill sections" />
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Payment number, reference or supplier">
            <UrlSelectFilter param="supplier" label="Supplier" options={suppliers} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <SupplierPaymentsTable rows={rows} filtered={Boolean(params.q || supplier)} canCancel={can(ctx.access, "supplier_bills", "delete")} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
