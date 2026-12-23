import type { Metadata } from "next";
import { BATCHES_ENABLED } from "@bms-carvolf/config/inventory";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { QueryTabs } from "@/components/layout/query-tabs";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@bms-carvolf/ui/card";
import { stockStatus } from "@bms-carvolf/core/config/status";
import { PartsHeaderActions, PartsTable } from "@/features/inventory/parts/parts-catalogue";
import { adjustableParts, listParts, PART_SORT, partFilterOptions, partFormOptions, STOCK_FILTERS, type PartFilters } from "@bms-carvolf/core/features/inventory/parts/queries";
import { can, hasModule } from "@bms-carvolf/authorization/access";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { inventoryTabsFor } from "@bms-carvolf/core/features/inventory/tabs";

export const metadata: Metadata = { title: "Parts Catalogue" };

const str = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

export default async function PartsPage({ searchParams }: PageProps<"/inventory/parts">) {
  const ctx = await requireModule("inventory");
  const sp = await searchParams;
  const params = parseListParams(sp, PART_SORT);
  const view = str(sp.view) === "archived" ? "archived" : "catalogue";
  const filters: PartFilters = {
    archived: view === "archived" || undefined,
    category: str(sp.category),
    stock: (STOCK_FILTERS as readonly string[]).includes(str(sp.stock) ?? "") ? str(sp.stock) : undefined,
  };
  const rights = {
    create: can(ctx.access, "inventory", "create"),
    edit: can(ctx.access, "inventory", "edit"),
    export: can(ctx.access, "inventory", "export"),
    delete: can(ctx.access, "inventory", "delete"),
  };
  const [{ rows, total, trackQuantity }, filterOptions, formOptions, parts] = await Promise.all([
    listParts(params, filters),
    partFilterOptions(),
    rights.create || rights.edit ? partFormOptions() : Promise.resolve({ categories: [], brands: [], models: [] }),
    rights.edit ? adjustableParts() : Promise.resolve([]),
  ]);
  const shared = { options: formOptions, parts, branchName: ctx.branch.name, can: rights, trackQuantity, hasJobs: hasModule(ctx.access, "job_sheets") };
  const filtered = Boolean(params.q || filters.category || filters.stock);

  return (
    <>
      <PageHeader
        title="Parts Catalogue"
        description={trackQuantity ? `Stock shown for ${ctx.branch.name}.` : "In Stock or Out of Stock, as marked by your store. Quantities aren\u2019t counted."}
      />
      <PageTabs
actions={rights.create || rights.edit || rights.export ? <PartsHeaderActions {...shared} /> : undefined} tabs={await inventoryTabsFor(ctx)} label="Inventory sections" />
      {/* Track Inventory is set per garage by a CarVolf Super Admin (console → Garage Features → Inventory). */}
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Name, part number or brand">
            <UrlSelectFilter param="category" label="Category" options={filterOptions.categories.map((c) => ({ value: c, label: c }))} />
            <UrlSelectFilter param="stock" label="Stock" options={STOCK_FILTERS.filter((s) => (s === "expiring" ? trackQuantity && BATCHES_ENABLED : trackQuantity || s !== "low_stock")).map((s) => ({ value: s, label: stockStatus[s].label }))} />
          </TableToolbar>
        }
      >
        <QueryTabs
          param="view"
          label="Catalogue or archived parts"
          value={view}
          tabs={[
            { value: "catalogue", label: "Catalogue" },
            { value: "archived", label: "Archived" },
          ]}
          className="mb-0"
        />
      </TabsRow>
      <Card className="gap-0 py-0">
        <PartsTable rows={rows} total={total} filtered={filtered} archived={view === "archived"} {...shared} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
