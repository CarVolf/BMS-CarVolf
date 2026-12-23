import { STOCK_BASIS } from "@bms-carvolf/core/features/reports/stock-basis";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { cache, Suspense } from "react";
import { CarFront, History, ReceiptText, Star, Wrench } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Button } from "@bms-carvolf/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@bms-carvolf/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bms-carvolf/ui/table";
import { cn } from "@bms-carvolf/ui/utils";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { EngineerTable } from "@/features/overview/engineer-table";
import { OverviewFilters } from "@/features/overview/overview-filters";
import {
  ALL_BRANCHES,
  addDays,
  OVERVIEW_PERIOD_LABELS,
  overviewQuery,
  overviewRange,
  parseEngineerSort,
  parseOverviewFilters,
  type OverviewPeriod,
} from "@bms-carvolf/core/features/overview/periods";
import {
  engineerPerformance,
  headline,
  inventoryFigures,
  pendingQueue,
  ratingSummary,
  recentActivity,
  revenueSeries,
  type Range,
  type Scope,
} from "@bms-carvolf/core/features/overview/queries";
import { LOW_LABEL } from "@bms-carvolf/core/features/overview/export";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { RevenueChart } from "@/features/overview/revenue-chart";
import { WorkshopStatus } from "@/features/overview/workshop-status";
import { can, hasModule } from "@bms-carvolf/authorization/access";
import { formatAgo, formatDate, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { requireModule, type GarageContext } from "@bms-carvolf/core/server/auth/session";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Overview" };

type SP = Record<string, string | string[] | undefined>;

const TABS = [
  { value: "overview", label: "Overview" },
  { value: "engineers", label: "Engineer Performance" },
];

/** "issued this month", "issued in the last 7 days"… */
const PERIOD_PHRASE: Record<OverviewPeriod, string> = {
  today: "today",
  yesterday: "yesterday",
  "7d": "in the last 7 days",
  month: "this month",
  last_month: "last month",
  quarter: "this quarter",
  year: "this financial year",
};

const plural = (n: number, word: string) =>
  `${formatNumber(n)} ${word}${n === 1 ? "" : "s"}`;

// The headline query also feeds Workshop Status; dedupe it within the request.
const getHeadline = cache(
  (
    garageId: string,
    branchKey: string,
    from: string,
    to: string,
    today: string,
  ) =>
    headline(
      { garageId, branchIds: branchKey.split(",") },
      { from, to },
      today,
    ),
);
const headlineFor = (s: Scope, r: Range, today: string) =>
  getHeadline(s.garageId, s.branchIds.join(","), r.from, r.to, today);

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<SP>;
}) {
  const ctx = await requireModule("dashboard");
  await connection(); // periods, "now" counts and overdue days depend on today
  const sp = await searchParams;
  const today = todayIST();
  const f = parseOverviewFilters(sp, ctx.branches, ctx.branch.id);
  const range = overviewRange(f.period, today);
  // Job figures and the engineers behind them need job cards.
  const hasJobs = hasModule(ctx.access, "job_sheets");
  const tab = hasJobs && sp.tab === "engineers" ? "engineers" : "overview";
  const scope: Scope = { garageId: ctx.garage.id, branchIds: f.branchIds };
  const qs = overviewQuery(f, ctx.branch.id);
  const branchName =
    f.branch === ALL_BRANCHES
      ? "All branches"
      : (ctx.branches.find((b) => b.id === f.branch)?.name ?? ctx.branch.name);
  const last = addDays(range.to, -1);
  const span =
    range.from === last
      ? formatDate(range.from)
      : `${formatDate(range.from)} – ${formatDate(last)}`;

  const filters = (
    <OverviewFilters period={f.period} branch={f.branch} activeBranchId={ctx.branch.id} branches={ctx.branches} />
  );

  return (
    <>
      <PageHeader
        title="Overview"
        description={`${branchName} · ${OVERVIEW_PERIOD_LABELS[f.period]}, ${span}`}
      />
      <PageTabs
        label="Overview view"
        tabs={TABS.filter((t) => hasJobs || t.value !== "engineers").map((t) => ({ label: t.label, href: `/overview?${new URLSearchParams([...new URLSearchParams(qs), ...(t.value === "overview" ? [] : [["tab", t.value]])])}`.replace(/\?$/, "") }))}
        actions={<ExportCsvButton href="/overview/export" params={new URLSearchParams(qs)} access={ctx.access} module="dashboard" />}
      />
      {tab === "overview" ? (
        <OverviewTab
          ctx={ctx}
          scope={scope}
          range={range}
          today={today}
          period={f.period}
          filters={filters}
        />
      ) : (
        <>
        {/* The dashboard's filters (period, branch) apply to everything below them. */}
        <TabsRow filters={filters} />
        <Card className="gap-0 py-0">
          <Suspense fallback={<BlockSkeleton rows={5} />}>
            <Engineers
              scope={scope}
              range={range}
              sort={typeof sp.sort === "string" ? sp.sort : undefined}
              baseQuery={qs ? `${qs}&tab=engineers` : "tab=engineers"}
              canJobSheets={can(ctx.access, "job_sheets", "view")}
            />
          </Suspense>
          <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
            Jobs Completed counts Job Cards completed{" "}
            {PERIOD_PHRASE[f.period]}. Avg. Turnaround runs from work started to
            work marked complete, before QC (the QC pass time when no completion
            was recorded). Rework Rate is failed QC attempts out of all QC
            attempts {PERIOD_PHRASE[f.period]}. Active is open job cards now.
          </p>
        </Card>
        </>
      )}
    </>
  );
}

// ---------- Overview tab ----------

function OverviewTab({
  ctx,
  scope,
  range,
  today,
  period,
  filters,
}: {
  ctx: GarageContext;
  scope: Scope;
  range: Range;
  today: string;
  period: OverviewPeriod;
  filters: React.ReactNode;
}) {
  const hasJobs = hasModule(ctx.access, "job_sheets");
  return (
    <>
      {/* The period and branch filters sit above the cards they drive; Quick Operations follow the cards. */}
      <TabsRow filters={filters} />
      <Suspense fallback={<StatsSkeleton hasJobs={hasJobs} />}>
        <Headlines scope={scope} range={range} today={today} period={period} hasJobs={hasJobs} />
      </Suspense>
      {/* Inventory's own row, where it is the work: with job cards the Overview stays about jobs. */}
      {!hasJobs && can(ctx.access, "inventory", "view") && (
        <Suspense fallback={<StatsSkeleton hasJobs={false} />}>
          <InventoryRow scope={scope} />
        </Suspense>
      )}
      <QuickOperations ctx={ctx} />
      <div className="mb-4 grid gap-4 xl:grid-cols-3">
        <Card className={hasJobs ? "xl:col-span-2" : "xl:col-span-3"}>
          <CardHeader>
            <CardTitle>Revenue Trend · Last 6 Months</CardTitle>
          </CardHeader>
          <CardContent>
            <Suspense fallback={<BlockSkeleton rows={4} />}>
              <Revenue
                scope={scope}
                today={today}
                canInvoice={can(ctx.access, "invoices", "view")}
              />
            </Suspense>
          </CardContent>
        </Card>
        {hasJobs && <Card>
          <CardHeader>
            <CardTitle>Workshop Status</CardTitle>
          </CardHeader>
          <CardContent>
            <Suspense fallback={<BlockSkeleton rows={2} />}>
              <Workshop
                scope={scope}
                range={range}
                today={today}
                canCheckIn={can(ctx.access, "check_in", "create")}
              />
            </Suspense>
          </CardContent>
        </Card>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="gap-0 pb-0">
          <CardHeader className="pb-3">
            <CardTitle>Pending Payments</CardTitle>
            {can(ctx.access, "payments", "view") && (
              <CardAction>
                <Link
                  href="/payments/outstanding"
                  className="text-sm text-primary hover:underline"
                >
                  View All
                </Link>
              </CardAction>
            )}
          </CardHeader>
          <Suspense fallback={<BlockSkeleton rows={5} />}>
            <PendingQueue
              scope={scope}
              today={today}
              canCollect={can(ctx.access, "payments", "create")}
              canInvoices={can(ctx.access, "invoices", "view")}
            />
          </Suspense>
        </Card>
        <Card className="gap-0 pb-0">
          <CardHeader className="pb-3">
            <CardTitle>Recent Activity</CardTitle>
          </CardHeader>
          <Suspense fallback={<BlockSkeleton rows={5} />}>
            <RecentActivity ctx={ctx} />
          </Suspense>
        </Card>
      </div>
    </>
  );
}

async function Headlines({
  scope,
  range,
  today,
  period,
  hasJobs,
}: {
  scope: Scope;
  range: Range;
  today: string;
  period: OverviewPeriod;
  hasJobs: boolean;
}) {
  const [h, rating] = await Promise.all([headlineFor(scope, range, today), ratingSummary(scope, range)]);
  return (
    <div className={cn("mb-4 grid grid-cols-2 gap-4", hasJobs && "lg:grid-cols-5")}>
      <StatCard
        label="Total Revenue"
        value={formatINR(h.revenue.value / 100)}
        hint={`${plural(h.revenue.invoices, "invoice")} issued ${PERIOD_PHRASE[period]}`}
      />
      {hasJobs && <StatCard
        label="Active Jobs"
        value={h.activeJobs.value}
        hint={`${formatNumber(h.activeJobs.awaitingParts)} awaiting parts`}
      />}
      {hasJobs && <StatCard
        label="Vehicles in Workshop"
        value={h.workshop.value}
        hint={`${formatNumber(h.workshop.ready)} ready for delivery`}
      />}
      <StatCard
        label="Pending Payments"
        value={formatINR(h.pending.value / 100)}
        hint={`${plural(h.pending.invoices, "invoice")}${h.pending.overdue ? ` · ${formatNumber(h.pending.overdue)} overdue` : ""}`}
      />
      {/* Ratings are for finished visits. Fifth card: full width on phones so the 2-column grid has no gap. */}
      {hasJobs && <div className="col-span-2 grid lg:col-span-1">
        <StatCard
          label="Customer Rating"
          icon={Star}
          value={rating.garage != null ? `${rating.garage.toFixed(1)} / 5` : "—"}
          hint={
            rating.count
              ? `${plural(rating.count, "rating")} ${PERIOD_PHRASE[period]}${rating.service != null ? ` · Service ${rating.service.toFixed(1)}` : ""}`
              : `No ratings ${PERIOD_PHRASE[period]}`
          }
        />
      </div>}
    </div>
  );
}

async function InventoryRow({ scope }: { scope: Scope }) {
  const { trackQuantity } = await getInventorySettings(scope.garageId);
  const f = await inventoryFigures(scope, trackQuantity);
  return (
    <div className={cn("mb-4 grid grid-cols-2 gap-4", f.value !== null && "lg:grid-cols-3")}>
      <StatCard label={LOW_LABEL(f.tracked)} value={f.low} hint={f.tracked ? "At or below their reorder level" : "Marked by your store"} />
      {f.value !== null && <StatCard label="Stock Value" value={formatINR(f.value / 100)} hint={STOCK_BASIS.hint} />}
      <StatCard label="Awaiting Delivery" value={f.orders} hint={f.orders === 1 ? "Purchase order not fully received" : "Purchase orders not fully received"} />
    </div>
  );
}

async function Revenue({
  scope,
  today,
  canInvoice,
}: {
  scope: Scope;
  today: string;
  canInvoice: boolean;
}) {
  const series = await revenueSeries(scope, today);
  if (series.every((m) => m.invoiced === 0 && m.collected === 0)) {
    return (
      <EmptyState
        icon={ReceiptText}
        title="No invoices in the last six months"
        description="Invoiced and collected amounts appear here once invoices are issued."
        action={
          canInvoice ? (
            <Button
              variant="outline" asChild><Link href="/invoices">Go to Invoices</Link></Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <RevenueChart
      data={series}
      label="Invoiced and collected per month, last six months"
    />
  );
}

async function Workshop({
  scope,
  range,
  today,
  canCheckIn,
}: {
  scope: Scope;
  range: Range;
  today: string;
  canCheckIn: boolean;
}) {
  const h = await headlineFor(scope, range, today);
  if (h.workshop.value === 0) {
    return (
      <EmptyState
        icon={CarFront}
        title="No vehicles in the workshop"
        action={
          canCheckIn ? (
            <Button
              variant="outline" asChild><Link href="/check-in">New Check-In</Link></Button>
          ) : undefined
        }
      />
    );
  }
  return <WorkshopStatus stages={h.workshop.byStage} />;
}

function QuickOperations({ ctx }: { ctx: GarageContext }) {
  const ops = [
    can(ctx.access, "check_in", "create") && {
      href: "/check-in?new=1",
      label: "New Check-In",
    },
    can(ctx.access, "vehicles", "create") && {
      href: "/vehicles/new",
      label: "Add Vehicle",
    },
    can(ctx.access, "estimates", "create") && {
      href: "/estimates/new",
      label: "Create Estimate",
    },
    can(ctx.access, "payments", "create") && {
      href: "/payments/outstanding",
      label: "Record Payment",
    },
    can(ctx.access, "inventory", "edit") && {
      href: "/inventory/parts",
      label: "Stock Entry",
    },
  ].filter((o): o is { href: string; label: string } => !!o);
  if (ops.length === 0) return null;
  return (
    <Card size="sm" className="mb-4">
      <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="quick-ops" className="text-sm font-medium text-foreground">
          Quick Operations
        </h2>
        <nav aria-labelledby="quick-ops" className="flex flex-wrap gap-2">
          {ops.map((o) => (
            <Button
              key={o.href + o.label}
              variant="outline"
              size="sm" asChild><Link href={o.href}>{o.label}</Link></Button>
          ))}
        </nav>
      </CardContent>
    </Card>
  );
}

async function PendingQueue({
  scope,
  today,
  canCollect,
  canInvoices,
}: {
  scope: Scope;
  today: string;
  canCollect: boolean;
  canInvoices: boolean;
}) {
  const rows = await pendingQueue(scope, today);
  if (rows.length === 0)
    return (
      <EmptyState
        icon={ReceiptText}
        title="No payments due"
        description="Every issued invoice is paid in full."
      />
    );
  return (
    <Table label="Invoices with money due">
      <caption className="sr-only">
        Invoices with money due, most overdue first
      </caption>
      <TableHeader>
        <TableRow>
          <TableHead>Invoice</TableHead>
          <TableHead>Customer</TableHead>
          <TableHead>Overdue</TableHead>
          <TableHead className="text-right">Due</TableHead>
          {canCollect && (
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.id}>
            <TableCell className="font-mono whitespace-nowrap">
              {canInvoices ? (
                <Link
                  href={`/invoices/${r.id}`} {...NEW_TAB}
                  className="text-primary hover:underline"
                >
                  {r.number}
                </Link>
              ) : (
                r.number
              )}
            </TableCell>
            <TableCell>{r.customerName}</TableCell>
            <TableCell className="whitespace-nowrap tabular-nums">
              {r.daysOverdue > 0 ? (
                plural(r.daysOverdue, "day")
              ) : (
                <span className="text-muted-foreground">
                  {r.dueDate ? `Due ${formatDate(r.dueDate)}` : "No due date"}
                </span>
              )}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatINR(r.due / 100)}
            </TableCell>
            {canCollect && (
              <TableCell className="text-right">
                <Link
                  href={`/payments/outstanding?q=${encodeURIComponent(r.number)}`} {...NEW_TAB}
                  className="text-sm text-primary hover:underline"
                >
                  Collect<span className="sr-only"> {r.number}</span>
                </Link>
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

async function RecentActivity({ ctx }: { ctx: GarageContext }) {
  // The log has no branch column: only people who can see every branch get the garage-wide feed.
  if (!ctx.seesAllBranches) {
    return (
      <EmptyState
        icon={History}
        title="Activity covers every branch"
        description="Recent activity is shown to people who can see all branches of the garage."
      />
    );
  }
  const rows = await recentActivity(ctx.garage.id);
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="No activity yet"
        description={hasModule(ctx.access, "job_sheets") ? "Check-ins, job cards, invoices and payments are recorded here as they happen." : "Stock changes, invoices and payments are recorded here as they happen."}
      />
    );
  }
  const now = new Date();
  return (
    <ul aria-label="Last ten changes" className="flex flex-col">
      {rows.map((r) => (
        <li
          key={r.id}
          className="flex items-start gap-3 border-t border-border px-4 py-3"
        >
          <div className="min-w-0 flex-1">
            <p className="text-sm text-foreground">{r.summary}</p>
            {r.actor && (
              <p className="text-xs text-muted-foreground">{r.actor}</p>
            )}
          </div>
          <time
            dateTime={new Date(r.createdAt).toISOString()}
            className="shrink-0 text-xs whitespace-nowrap text-muted-foreground"
          >
            {formatAgo(r.createdAt, now)}
          </time>
        </li>
      ))}
    </ul>
  );
}

// ---------- Engineer Performance tab ----------

async function Engineers({
  scope,
  range,
  sort,
  baseQuery,
  canJobSheets,
}: {
  scope: Scope;
  range: Range;
  sort: string | undefined;
  baseQuery: string;
  canJobSheets: boolean;
}) {
  const rows = await engineerPerformance(scope, range);
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Wrench}
        title="No engineer activity in this period"
        description="Rows appear once job cards have an engineer assigned."
        action={
          canJobSheets ? (
            <Button
              variant="outline" asChild><Link href="/job-sheets">Go to Job Cards</Link></Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <EngineerTable
      rows={rows}
      sort={parseEngineerSort(sort)}
      baseQuery={baseQuery}
    />
  );
}

// ---------- Skeletons ----------

function StatsSkeleton({ hasJobs }: { hasJobs: boolean }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className={cn("mb-4 grid grid-cols-2 gap-4", hasJobs && "lg:grid-cols-5")}
    >
      {(hasJobs ? [0, 1, 2, 3, 4] : [0, 1]).map((i) => (
        <div key={i} className={`h-[92px] rounded-xl bg-muted${i === 4 ? " col-span-2 lg:col-span-1" : ""}`} />
      ))}
    </div>
  );
}

function BlockSkeleton({ rows }: { rows: number }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className="flex flex-col gap-2 p-4"
    >
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-8 rounded-md bg-muted" />
      ))}
    </div>
  );
}
