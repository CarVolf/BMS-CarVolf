import type { Metadata } from "next";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { CountsTable } from "@/features/inventory/stock-counts/counts-table";
import { StartCountButton } from "@/features/inventory/stock-counts/start-count";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { stockCountStatus } from "@bms-carvolf/core/config/status";
import { inventoryTabsFor } from "@bms-carvolf/core/features/inventory/tabs";
import { countCategories, listStockCounts } from "@bms-carvolf/core/features/inventory/stock-counts/queries";
import { COUNT_STATUSES } from "@bms-carvolf/core/features/inventory/stock-counts/schemas";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Stock Counts" };

const STATUS_OPTIONS = COUNT_STATUSES.map((s) => ({ value: s, label: stockCountStatus[s].label }));

export default async function StockCountsPage({ searchParams }: PageProps<"/inventory/counts">) {
  const ctx = await requireModule("inventory");
  const sp = await searchParams;
  const params = parseListParams(sp);
  const status = typeof sp.status === "string" ? sp.status : undefined;
  const { trackQuantity } = await getInventorySettings(ctx.garage.id);
  const header = <PageHeader title="Stock Counts" description={`Counts of the store at ${ctx.branch.name}.`} />;
  const canCount = can(ctx.access, "inventory", "edit");
  const [{ rows, total, open }, categories] = await Promise.all([listStockCounts(params, { status }), canCount && trackQuantity ? countCategories() : []]);
  const start = canCount && !open ? <StartCountButton categories={categories} branchName={ctx.branch.name} opening={!trackQuantity} /> : undefined;
  return (
    <>
      {header}
      <PageTabs tabs={await inventoryTabsFor(ctx)} label="Inventory sections" actions={start} />
      {!trackQuantity && (
        <p className="mb-4 max-w-3xl text-sm text-muted-foreground">
          This garage marks parts In Stock or Out of Stock. To start counting quantities, count every part once in an opening count. CarVolf sets your stock from it when it turns on Track Inventory.
        </p>
      )}
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Count number">
            <UrlSelectFilter param="status" label="Status" options={STATUS_OPTIONS} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <CountsTable rows={rows} filtered={Boolean(params.q || status)} opening={!trackQuantity} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
