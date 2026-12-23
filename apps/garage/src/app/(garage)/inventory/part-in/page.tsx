import type { Metadata } from "next";
import { connection } from "next/server";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { StatCard } from "@/components/layout/stat-card";
import { TabsRow } from "@/components/layout/tabs-row";
import { Card } from "@bms-carvolf/ui/card";
import { PURCHASE_TABS } from "@bms-carvolf/core/features/inventory/inventory-tabs";
import { listPartIn, partInStats } from "@bms-carvolf/core/features/inventory/part-in/queries";
import { RecordPartInButton } from "@/features/inventory/part-in/record-part-in";
import { PartInTable } from "@/features/inventory/part-in/part-in-table";
import {
  PART_IN_PERIODS,
  PART_IN_REASON_LABELS,
  PART_IN_REASONS,
  parsePartInFilters,
} from "@bms-carvolf/core/features/inventory/part-in/schemas";
import { purchaseOrderFormOptions } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { can } from "@bms-carvolf/authorization/access";
import { formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { StockInQrButton } from "@/features/inventory/stock-in/stock-in-qr";
import { qrSvg } from "@bms-carvolf/core/features/vehicles/qr";
import { garageAppUrl } from "@bms-carvolf/core/env";

export const metadata: Metadata = { title: "Part In" };

const REASON_OPTIONS = PART_IN_REASONS.map((r) => ({
  value: r,
  label: PART_IN_REASON_LABELS[r],
}));

/** Inventory → Part In: every part that came into stock at this branch, and parts received without a PO. */
export default async function PartInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireModule("inventory");
  const sp = await searchParams;
  await connection(); // "this month" and the period filter depend on today
  const filters = parsePartInFilters(sp);
  const params = parseListParams(sp);
  const canRecord = can(ctx.access, "inventory", "edit");
  const [{ rows, total }, stats, options] = await Promise.all([
    listPartIn(params, filters),
    partInStats(),
    canRecord ? purchaseOrderFormOptions() : Promise.resolve(null),
  ]);
  // Use Phone: the QR opens Stock In on a phone (receive POs or record parts, with scanning).
  const stockInUrl = new URL("/inventory/stock-in", garageAppUrl()).toString();
  const stockInQr = canRecord ? await qrSvg(stockInUrl) : null;

  return (
    <>
      <PageHeader
        title="Part In"
        description="Parts received into stock at this branch."
      />
      <PageTabs
        tabs={PURCHASE_TABS}
        label="Purchase sections"
        actions={
          options ? (
            <>
              {stockInQr && (
                <StockInQrButton
                  url={stockInUrl}
                  qrSvg={stockInQr}
                  branchName={ctx.branch.name}
                />
              )}
              <RecordPartInButton
                branchName={ctx.branch.name}
                options={{
                  parts: options.parts.map((p) => ({
                    id: p.id,
                    name: p.name,
                    partNumber: p.partNumber,
                    fits: p.fits,
                    category: p.category,
                    unit: p.unit,
                    purchasePrice: p.purchasePrice,
                    keepsBatches: p.keepsBatches,
                  })),
                  suppliers: options.suppliers
                    .filter((s) => s.isActive)
                    .map((s) => ({ id: s.id, name: s.name })),
                }}
              />
            </>
          ) : undefined
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label="Received This Month"
          value={formatNumber(stats.entries)}
          hint="Entries at this branch"
        />
        <StatCard
          label="Value This Month"
          value={formatINR(stats.value / 100)}
          hint="At recorded cost"
        />
        <StatCard
          label="From Purchase Orders"
          value={formatNumber(stats.fromPo)}
          hint="This month"
        />
        <StatCard
          label="Recorded Without PO"
          value={formatNumber(stats.recorded)}
          hint="This month"
        />
      </div>
      <TabsRow
        filters={
          <TableToolbar
            inline
            placeholder="Part, part number, PO, supplier or bill"
          >
            <UrlSelectFilter
              param="period"
              label="Period"
              allLabel="All Time"
              options={[...PART_IN_PERIODS]}
            />
            <UrlSelectFilter
              param="reason"
              label="Source"
              options={REASON_OPTIONS}
            />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <PartInTable
          rows={rows}
          filtered={Boolean(filters.q || filters.reason || filters.days)}
          canReturn={canRecord && options?.trackQuantity === true}
        />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
