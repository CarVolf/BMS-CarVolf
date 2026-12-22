import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { QueryTabs } from "@/components/layout/query-tabs";
import { StatCard } from "@/components/layout/stat-card";
import { TabsRow } from "@/components/layout/tabs-row";
import { CountActions } from "@/features/inventory/stock-counts/count-actions";
import { CountReview } from "@/features/inventory/stock-counts/count-review";
import { CountSheet } from "@/features/inventory/stock-counts/count-sheet";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { stockCountStatus } from "@bms-carvolf/core/config/status";
import { countCategories, countImpact, countLines, getStockCount } from "@bms-carvolf/core/features/inventory/stock-counts/queries";
import { COUNT_KIND_LABELS, ENTRY_VIEW_LABELS, ENTRY_VIEWS, REVIEW_VIEW_LABELS, REVIEW_VIEWS } from "@bms-carvolf/core/features/inventory/stock-counts/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatDate, formatINR, formatNumber } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Stock Count" };

export default async function StockCountPage({ params, searchParams }: PageProps<"/inventory/counts/[id]">) {
  const ctx = await requireModule("inventory");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const data = await getStockCount(id);
  if (!data) notFound();
  const { count: c, totals } = data;
  const list = parseListParams(sp);
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const category = str("category");
  const canCount = can(ctx.access, "inventory", "edit");
  // People who can only view see what has been entered, not boxes they can't save.
  const counting = c.status === "counting" && canCount;
  const entryView = ENTRY_VIEWS.find((v) => v === str("view")) ?? "all";
  const reviewView = REVIEW_VIEWS.find((v) => v === str("view")) ?? "differences";
  const [{ rows, total }, categories, impact] = await Promise.all([
    countLines(c, list, counting ? (entryView === "all" ? null : entryView) : reviewView, category),
    countCategories(),
    c.status === "submitted" ? countImpact(c) : null,
  ]);
  const covered = totals.counted + totals.left;
  const filtered = Boolean(list.q || category);
  const inCount = categories.filter((x) => !c.categories || c.categories.includes(x.name));
  const tag = stockCountStatus[c.status];
  const viewCounts = { all: covered, left: totals.left, counted: totals.counted, differences: totals.more + totals.fewer };
  const tabs = counting
    ? ENTRY_VIEWS.map((v) => ({ value: v, label: ENTRY_VIEW_LABELS[v], count: viewCounts[v] }))
    : REVIEW_VIEWS.map((v) => ({ value: v, label: REVIEW_VIEW_LABELS[v], count: viewCounts[v] }));

  // tabs-row: the tabs only filter the table below the figures; the buttons act on the whole count.
  return (
    <>
      <PageHeader
        back="/inventory/counts"
        title={c.number}
        description={`${data.branchName} · started ${formatDate(c.createdAt)}${data.startedBy ? ` by ${data.startedBy}` : ""}`}
        actions={
          <CountActions
            countId={c.id}
            number={c.number}
            status={c.status}
            totals={totals}
            impact={impact && { cards: impact.cards.map((x) => x.number), recount: impact.recount.length }}
            can={{ edit: canCount, approve: can(ctx.access, "inventory", "settings") }}
          />
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
        <span>
          {c.categories?.join(", ") ?? COUNT_KIND_LABELS[c.kind]}
          {c.note ? ` · ${c.note}` : ""}
          {c.closedAt ? ` · ${c.status === "approved" ? "approved" : "cancelled"} ${formatDate(c.closedAt)}${data.closedBy ? ` by ${data.closedBy}` : ""}` : ""}
        </span>
      </div>

      {impact && impact.recount.length > 0 && (
        <Notice>
          More has left the store since these were counted than was on the shelf: {listOf(impact.recount)}. Send the count back and count them again.
        </Notice>
      )}
      {impact && impact.cards.length > 0 && (
        <Notice>
          Fewer parts than job cards hold. Approving puts these back to waiting for parts: {listOf(impact.cards.map((x) => `${x.number} (${x.parts.join(", ")})`))}.
        </Notice>
      )}
      {c.status === "submitted" && !can(ctx.access, "inventory", "settings") && <p className="mb-4 text-sm text-muted-foreground">A Garage Admin approves the count or sends it back.</p>}

      {!counting && (
        <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard label="Counted" value={totals.counted} hint={`of ${formatNumber(covered)} parts`} />
          <StatCard label="More Than Recorded" value={totals.more} hint={totals.more === 1 ? "Part" : "Parts"} />
          <StatCard label="Fewer Than Recorded" value={totals.fewer} hint={totals.fewer === 1 ? "Part" : "Parts"} />
          <StatCard label="Change in Value" value={formatINR(totals.value / 100)} hint={totals.unpriced ? `At purchase price; ${formatNumber(totals.unpriced)} without one` : "At purchase price"} />
        </div>
      )}
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Part name, number or rack">
            {inCount.length > 1 && <UrlSelectFilter param="category" label="Category" options={inCount.map((x) => ({ value: x.name, label: x.name }))} />}
          </TableToolbar>
        }
      >
        <QueryTabs param="view" label="Parts shown" tabs={tabs} value={counting ? entryView : reviewView} className="mb-0" />
      </TabsRow>
      <Card className="gap-0 py-0">
        {counting ? (
          // A new page or filter starts with that page's rows; saving a figure keeps them.
          <CountSheet key={JSON.stringify([entryView, category, list])} countId={c.id} rows={rows} filtered={filtered} view={entryView} />
        ) : (
          <CountReview rows={rows} view={reviewView} filtered={filtered} />
        )}
        <Pagination total={total} page={list.page} size={list.size} />
      </Card>
    </>
  );
}

const listOf = (xs: string[]) => (xs.length > 6 ? `${xs.slice(0, 6).join(", ")} and ${xs.length - 6} more` : xs.join(", "));

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="mb-4 flex items-start gap-3 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>{children}</p>
    </div>
  );
}
