import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@bms-carvolf/ui/card";
import { listSuppliers, SUPPLIER_SORT } from "@bms-carvolf/core/features/inventory/suppliers/queries";
import { AddSupplierButton } from "@/features/inventory/suppliers/supplier-actions";
import { SuppliersTable } from "@/features/inventory/suppliers/suppliers-table";
import { can } from "@bms-carvolf/authorization/access";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { inventoryTabs } from "@bms-carvolf/core/features/inventory/inventory-tabs";

export const metadata: Metadata = { title: "Suppliers" };

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];

export default async function SuppliersPage({ searchParams }: PageProps<"/inventory/suppliers">) {
  const ctx = await requireModule("inventory");
  const sp = await searchParams;
  const params = parseListParams(sp, SUPPLIER_SORT);
  const status = typeof sp.status === "string" ? sp.status : undefined;
  const [{ rows, total }, inventory] = await Promise.all([listSuppliers(params, { status }), getInventorySettings(ctx.garage.id)]);
  const canCreate = can(ctx.access, "inventory", "create");

  return (
    <>
      <PageHeader
        title="Suppliers"
        description="Vendors you raise purchase orders with."
      />
      <PageTabs
        actions={
          <>
            <ExportCsvButton href="/inventory/suppliers/export" params={sp} access={ctx.access} module="inventory" />
            {canCreate && <AddSupplierButton canEditBank={can(ctx.access, "inventory", "settings")} />}
          </>
        } tabs={inventoryTabs(inventory.trackQuantity)} label="Inventory sections" />
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Name, contact, phone or GSTIN">
            <UrlSelectFilter param="status" label="Status" options={STATUS_OPTIONS} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <SuppliersTable rows={rows} filtered={Boolean(params.q || status)} canCreate={canCreate} canEdit={can(ctx.access, "inventory", "edit")} canDelete={can(ctx.access, "inventory", "delete")} createAction={<AddSupplierButton canEditBank={can(ctx.access, "inventory", "settings")} variant="outline" />} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
