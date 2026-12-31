import Link from "next/link";
import { Suspense } from "react";
import { ClipboardList, PackageCheck } from "lucide-react";
import { Card, CardAction, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { can } from "@bms-carvolf/authorization/access";
import { inventoryHeadline, ordersToReceive, partsToReorder, type StockScope } from "@bms-carvolf/core/features/overview/inventory";
import { canReport } from "@bms-carvolf/core/features/reports/reports";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import type { GarageContext } from "@bms-carvolf/core/server/auth/session";
import { formatDate, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { EmptyState } from "@/components/layout/empty-state";
import { StatCard } from "@/components/layout/stat-card";
import { PoStatusBadge } from "@/features/inventory/purchase-orders/status-badge";
import { QuickOperations, type QuickOperation } from "./quick-operations";
import { BlockSkeleton } from "./skeletons";

/**
 * Overview → Inventory: stock and orders at the active branch, as they stand now. The page checks
 * that this person can open Inventory. `operations`: shortcuts to show before the inventory ones,
 * for a branch where this is the whole dashboard.
 */
export function InventoryOverview({ ctx, today, operations = [] }: { ctx: GarageContext; today: string; operations?: (QuickOperation | false)[] }) {
  const scope: StockScope = { garageId: ctx.garage.id, branchId: ctx.branch.id };
  return (
    <>
      <Suspense fallback={<CardsSkeleton />}>
        <Headlines scope={scope} showValue={canReport(ctx.access, "stock")} />
      </Suspense>
      <QuickOperations
        operations={[
          ...operations,
          can(ctx.access, "inventory", "edit") && { href: "/inventory/parts", label: "Stock Entry" },
          can(ctx.access, "inventory", "create") && { href: "/inventory/purchase-orders/new", label: "Create PO" },
        ]}
      />
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card className="gap-0 pb-0">
          <CardHeader className="pb-3">
            <CardTitle>Parts to Reorder</CardTitle>
            <CardAction>
              <Link href="/inventory/parts" className="text-sm text-primary hover:underline">Parts Catalogue</Link>
            </CardAction>
          </CardHeader>
          <Suspense fallback={<BlockSkeleton rows={5} />}>
            <Reorder scope={scope} />
          </Suspense>
        </Card>
        <Card className="gap-0 pb-0">
          <CardHeader className="pb-3">
            <CardTitle>Orders to Receive</CardTitle>
            <CardAction>
              <Link href="/inventory/purchase-orders" className="text-sm text-primary hover:underline">Purchase Orders</Link>
            </CardAction>
          </CardHeader>
          <Suspense fallback={<BlockSkeleton rows={5} />}>
            <Incoming scope={scope} today={today} />
          </Suspense>
        </Card>
      </div>
    </>
  );
}

async function Headlines({ scope, showValue }: { scope: StockScope; showValue: boolean }) {
  const h = await inventoryHeadline(scope);
  const awaiting = formatINR(h.awaitingValue / 100);
  return (
    <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
      {/* Stock value needs the same rights and setup as Reports → Stock Valuation. */}
      {h.trackQuantity && showValue ? (
        <StatCard label="Stock Value" value={formatINR(h.stockValue / 100)} hint={`${formatNumber(h.parts)} parts in the catalogue, at purchase price`} />
      ) : (
        <StatCard label="Parts in Catalogue" value={h.parts} />
      )}
      {h.trackQuantity && <StatCard label="Low Stock" value={h.low} hint="Some left, at or below reorder level" />}
      <StatCard label="Out of Stock" value={h.out} hint={h.trackQuantity ? "None available at this branch" : "Marked by the store"} />
      <StatCard label="Open POs" value={h.openOrders} hint={h.trackQuantity ? `${awaiting} awaiting receipt` : undefined} />
      {!h.trackQuantity && <StatCard label="Awaiting Receipt" value={awaiting} hint="Outstanding quantity at ordered cost, incl. GST" />}
    </div>
  );
}

async function Reorder({ scope }: { scope: StockScope }) {
  const { trackQuantity, rows, total } = await partsToReorder(scope);
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={PackageCheck}
        title="Nothing to reorder"
        description={trackQuantity ? "Parts appear here when they fall to the reorder level set on the part." : "Parts marked Out of Stock appear here."}
      />
    );
  }
  return (
    <>
      <Table label="Parts to reorder">
        <TableHeader>
          <TableRow>
            <TableHead>Part</TableHead>
            {trackQuantity && <TableHead className="text-right">Available</TableHead>}
            {trackQuantity && <TableHead className="text-right">Reorder Level</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell>
                <Link href={`/inventory/parts/${r.id}`} {...NEW_TAB} className="text-primary hover:underline">{r.name}</Link>
                <span className="block font-mono text-xs text-muted-foreground">{r.partNumber}</span>
              </TableCell>
              {trackQuantity && <TableCell className="text-right whitespace-nowrap tabular-nums">{formatQty(r.available, r.unit)}</TableCell>}
              {trackQuantity && <TableCell className="text-right whitespace-nowrap tabular-nums">{formatQty(r.reorderLevel, r.unit)}</TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {total > rows.length && (
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
          Showing {rows.length} of {formatNumber(total)}{trackQuantity ? ", furthest below their level first" : ""}.
        </p>
      )}
    </>
  );
}

async function Incoming({ scope, today }: { scope: StockScope; today: string }) {
  const rows = await ordersToReceive(scope, today);
  if (rows.length === 0) {
    return <EmptyState icon={ClipboardList} title="No orders to receive" description="Orders placed with suppliers appear here until every part has arrived." />;
  }
  return (
    <Table label="Orders to receive">
      <TableHeader>
        <TableRow>
          <TableHead>PO No.</TableHead>
          <TableHead>Supplier</TableHead>
          <TableHead>Expected</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.id}>
            <TableCell className="font-mono whitespace-nowrap">
              <Link href={`/inventory/purchase-orders/${r.id}`} {...NEW_TAB} className="text-primary hover:underline">{r.number}</Link>
            </TableCell>
            <TableCell>{r.supplierName ?? <span className="text-muted-foreground">Not chosen</span>}</TableCell>
            <TableCell className="whitespace-nowrap">
              {r.expectedDate ? formatDate(r.expectedDate) : <span className="text-muted-foreground">No date</span>}
              {r.late && <span className="block text-xs text-destructive">Late</span>}
            </TableCell>
            <TableCell><PoStatusBadge status={r.status} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function CardsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-[92px] rounded-xl bg-muted" />
      ))}
    </div>
  );
}
