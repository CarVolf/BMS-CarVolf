import type { Metadata } from "next";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { ReturnsTable } from "@/features/inventory/supplier-returns/returns-table";
import { Card } from "@bms-carvolf/ui/card";
import { PURCHASE_TABS } from "@bms-carvolf/core/features/inventory/inventory-tabs";
import { supplierFilterOptions } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { listSupplierReturns } from "@bms-carvolf/core/features/inventory/supplier-returns/queries";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Returns" };

export default async function SupplierReturnsPage({ searchParams }: PageProps<"/inventory/returns">) {
  await requireModule("inventory");
  const sp = await searchParams;
  const params = parseListParams(sp);
  const supplier = typeof sp.supplier === "string" ? sp.supplier : undefined;
  const [{ rows, total }, suppliers] = await Promise.all([listSupplierReturns(params, { supplier }), supplierFilterOptions()]);
  return (
    <>
      <PageHeader title="Returns" description="Goods sent back to suppliers, and the credit due for them." />
      <PageTabs tabs={PURCHASE_TABS} label="Purchase sections" />
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Return, PO, supplier or part">
            <UrlSelectFilter param="supplier" label="Supplier" options={suppliers} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <ReturnsTable rows={rows} filtered={Boolean(params.q || supplier)} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
