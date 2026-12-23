import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Plus } from "lucide-react";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { SupplierBillsTable } from "@/features/inventory/supplier-bills/bills-table";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { BILL_SORT, billSupplierOptions, listSupplierBills } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { BILL_STATES, isBillState } from "@bms-carvolf/core/features/inventory/supplier-bills/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Supplier Bills" };

const STATUS_OPTIONS = Object.entries(BILL_STATES).map(([value, s]) => ({ value, label: s.label }));

export default async function SupplierBillsPage({ searchParams }: PageProps<"/supplier-bills">) {
  const ctx = await requireModule("supplier_bills");
  const sp = await searchParams;
  await connection(); // overdue depends on today's date
  const params = parseListParams(sp, BILL_SORT);
  const status = typeof sp.status === "string" && isBillState(sp.status) ? sp.status : undefined;
  const supplier = typeof sp.supplier === "string" ? sp.supplier : undefined;
  const [{ rows, total }, suppliers] = await Promise.all([listSupplierBills(params, { status, supplier }), billSupplierOptions()]);
  const canCreate = can(ctx.access, "supplier_bills", "create");
  return (
    <>
      <PageHeader title="Supplier Bills" description="What suppliers charged, and what is still to pay." />
      <PageTabs
        section="supplier_bills"
        access={ctx.access}
        label="Supplier bill sections"
        actions={
          <>
            <ExportCsvButton href="/supplier-bills/export" params={sp} access={ctx.access} module="supplier_bills" />
            {canCreate && (
              <Button asChild>
                <Link href="/supplier-bills/new">
                  <Plus />
                  Enter Bill
                </Link>
              </Button>
            )}
          </>
        }
      />
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Bill number or supplier">
            <UrlSelectFilter param="status" label="Status" options={STATUS_OPTIONS} />
            <UrlSelectFilter param="supplier" label="Supplier" options={suppliers} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <SupplierBillsTable rows={rows} filtered={Boolean(params.q || status || supplier)} canCreate={canCreate} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
