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
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { EngineerTable } from "@/features/overview/engineer-table";
import { OverviewFilters } from "@/features/overview/overview-filters";
import {
  ALL_BRANCHES,
  addDays,
  openOverviewTab,
  OVERVIEW_PERIOD_LABELS,
  overviewLine,
  overviewQuery,
  overviewRange,
  overviewTabs,
  parseEngineerSort,
  parseOverviewFilters,
  type OverviewPeriod,
} from "@bms-carvolf/core/features/overview/periods";
import {
  engineerPerformance,
  headline,
  pendingQueue,
  ratingSummary,
  recentActivity,
  revenueSeries,
  type Range,
  type Scope,
} from "@bms-carvolf/core/features/overview/queries";
import { InventoryOverview } from "@/features/overview/inventory-overview";
import { QuickOperations } from "@/features/overview/quick-operations";
import { BlockSkeleton, StatsSkeleton } from "@/features/overview/skeletons";
import { RevenueChart } from "@/features/overview/revenue-chart";
import { WorkshopStatus } from "@/features/overview/workshop-status";
import { can } from "@bms-carvolf/authorization/access";
import { formatAgo, formatDate, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { requireModule, type GarageContext } from "@bms-carvolf/core/server/auth/session";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Overview" };

type SP = Record<string, string | string[] | undefined>;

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
    product: Scope["product"],
  ) =>
    headline(
      { garageId, branchIds: branchKey.split(","), product },
      { from, to },
      today,
    ),
);
const headlineFor = (s: Scope, r: Range, today: string) =>
  getHeadline(s.garageId, s.branchIds.join(","), r.from, r.to, today, s.product);

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<SP>;
}) {
  const ctx = await requireModule("dashboard");
  await connection(); // periods, "now" counts and overdue days depend on today
  const today = todayIST();
  const tabs = overviewTabs({
    garage: ctx.branchProducts?.includes("garage") ?? false,
    detailing: ctx.branchProducts?.includes("detailing") ?? false,
    inventory: can(ctx.access, "inventory", "view"),
  });
  if (!tabs.some((t) => t.value === "overview"))
    return <WithoutJobs ctx={ctx} today={today} inventory={tabs.length > 0} />;
  const sp = await searchParams;
  const f = parseOverviewFilters(sp, ctx.branches, ctx.branch.id);
  const range = overviewRange(f.period, today);
  const tab = openOverviewTab(tabs, sp.tab);
  const line = overviewLine(tabs, tab);
  const scope: Scope = { garageId: ctx.garage.id, branchIds: f.branchIds, product: line };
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
        description={tab === "inventory" ? `${ctx.branch.name} · Stock and orders now` : `${branchName} · ${OVERVIEW_PERIOD_LABELS[f.period]}, ${span}`}
      />
      <PageTabs
        label="Overview view"
        tabs={tabs.map((t) => ({ label: t.label, href: `/overview?${new URLSearchParams([...new URLSearchParams(qs), ...(t.value === "overview" ? [] : [["tab", t.value]])])}`.replace(/\?$/, "") }))}
        actions={tab !== "inventory" && <ExportCsvButton href="/overview/export" params={new URLSearchParams([...new URLSearchParams(qs), ...(line ? [["line", line]] : [])])} access={ctx.access} module="dashboard" />}
      />
      {tab === "inventory" ? (
        <InventoryOverview ctx={ctx} today={today} />
      ) : tab === "overview" || tab === "detailing" ? (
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

// ---------- A branch without a line that uses job cards ----------

/** No visits or job cards here: the Inventory view when they can open it, then shared revenue. */
function WithoutJobs({
  ctx,
  today,
  inventory,
}: {
  ctx: GarageContext;
  today: string;
  inventory: boolean;
}) {
  return (
    <>
      <PageHeader title="Overview" description={ctx.branch.name} />
      {inventory ? (
        <InventoryOverview ctx={ctx} today={today} operations={generalOperations(ctx)} />
      ) : (
        <QuickOperations operations={generalOperations(ctx)} />
      )}
      {can(ctx.access, "invoices", "view") && (
        <Card>
          <CardHeader>
            <CardTitle>Revenue Trend · Last 6 Months</CardTitle>
          </CardHeader>
          <CardContent>
            <Suspense fallback={<BlockSkeleton rows={4} />}>
              <Revenue scope={{ garageId: ctx.garage.id, branchIds: [ctx.branch.id] }} today={today} canInvoice />
            </Suspense>
          </CardContent>
        </Card>
      )}
    </>
  );
}

// ---------- Garage and Detailing tabs (Overview when the branch has one of them) ----------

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
  return (
    <>
      {/* The period and branch filters sit above the cards they drive; Quick Operations follow the cards. */}
      <TabsRow filters={filters} />
      <Suspense fallback={<StatsSkeleton />}>
        <Headlines scope={scope} range={range} today={today} period={period} />
      </Suspense>
      <QuickOperations
        operations={[
          ...generalOperations(ctx),
          can(ctx.access, "inventory", "edit") && { href: "/inventory/parts", label: "Stock Entry" },
        ]}
      />
      <div className="mb-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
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
        <Card>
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
        </Card>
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
}: {
  scope: Scope;
  range: Range;
  today: string;
  period: OverviewPeriod;
}) {
  const [h, rating] = await Promise.all([headlineFor(scope, range, today), ratingSummary(scope, range)]);
  return (
    <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-5">
      <StatCard
        label="Total Revenue"
        value={formatINR(h.revenue.value / 100)}
        hint={`${plural(h.revenue.invoices, "invoice")} issued ${PERIOD_PHRASE[period]}`}
      />
      <StatCard
        label="Active Jobs"
        value={h.activeJobs.value}
        hint={`${formatNumber(h.activeJobs.awaitingParts)} awaiting parts`}
      />
      <StatCard
        label="Vehicles in Workshop"
        value={h.workshop.value}
        hint={`${formatNumber(h.workshop.ready)} ready for delivery`}
      />
      <StatCard
        label="Pending Payments"
        value={formatINR(h.pending.value / 100)}
        hint={`${plural(h.pending.invoices, "invoice")}${h.pending.overdue ? ` · ${formatNumber(h.pending.overdue)} overdue` : ""}`}
      />
      {/* Fifth card: full width on phones so the 2-column grid has no gap. */}
      <div className="col-span-2 grid lg:col-span-1">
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
      </div>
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

/** Shortcuts shared by every product line, each for people who can do it. */
const generalOperations = (ctx: GarageContext) => [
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
];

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
        description="Check-ins, job cards, invoices and payments are recorded here as they happen."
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
