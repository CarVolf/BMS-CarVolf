import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Receipt } from "lucide-react";
import { FilterChips } from "@/components/data-table/filter-chips";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { EmptyState } from "@/components/layout/empty-state";
import { StatCard } from "@/components/layout/stat-card";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { formatDate, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { cn } from "@bms-carvolf/ui/utils";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { PlansHeader } from "@/features/platform/plans/plans-nav";
import { listPlans, listSubscriptions, subscriptionTotals } from "@bms-carvolf/core/features/platform/plans/queries";
import { parseSubscriptionFilters, SUBSCRIPTION_FILTERS, type SubscriptionFilters } from "@bms-carvolf/core/features/platform/plans/schemas";
import { BILLING_CYCLES, cycleOption, neverEnds, NO_EXPIRY } from "@bms-carvolf/core/features/subscription/rules";
import { CycleLabel } from "@/features/subscription/cycle-label";
import { subscriptionStatus } from "@bms-carvolf/core/config/status";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";

export const metadata: Metadata = { title: "Subscriptions" };

const STATUS_LABELS: Record<SubscriptionFilters["status"], string> = {
  live: "Live",
  trialing: "Trial",
  active: "Active",
  past_due: "Past Due",
  cancelled: "Cancelled",
  expired: "Expired",
  all: "All",
};

const inr = (paise: number) => formatINR(paise / 100);

export default async function SubscriptionsPage({ searchParams }: PageProps<"/admin/plans/subscriptions">) {
  const ctx = await requirePlatform("plans");
  await connection(); // renewal and trial dates are compared with today
  const sp = await searchParams;
  const filters = parseSubscriptionFilters(sp);
  const { q, page, size } = parseListParams(sp);
  const [plans, totals, { rows, total }] = await Promise.all([listPlans(), subscriptionTotals(), listSubscriptions(filters, q, page, size)]);
  const filtered = Boolean(q || filters.cycle || filters.planId || filters.status !== "all");

  return (
    <>
      <PlansHeader canEdit={ctx.platform.role === "super_admin"} description="Every garage's plan, cycle and renewal." />

      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="MRR" value={inr(totals.mrr)} hint={totals.unpriced ? `Plus ${totals.unpriced} contact-sales garages without a price` : "Active and past-due subscriptions"} />
        <StatCard label="Live Subscriptions" value={totals.live} />
        <StatCard label="On Trial" value={totals.trialing} />
        <StatCard label="Past Due" value={totals.pastDue} />
      </div>

      <FilterChips
        className="mb-4"
        param="status"
        label="Subscription status"
        value={filters.status}
        defaultValue="all"
        options={SUBSCRIPTION_FILTERS.status.map((s) => ({ value: s, label: STATUS_LABELS[s] }))}
      />

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <TableToolbar placeholder="Search garage or code">
          <UrlSelectFilter param="plan" label="Plan" options={plans.map((p) => ({ value: p.id, label: p.name }))} />
          <UrlSelectFilter param="cycle" label="Cycle" options={BILLING_CYCLES.map(cycleOption)} />
        </TableToolbar>
        {rows.length === 0 ? (
          <EmptyState
            icon={Receipt}
            title={filtered ? "No subscriptions match these filters" : "No live subscriptions"}
            description={filtered ? "Clear the search or pick another status." : "Garages get a subscription when they are onboarded in Garages."}
            action={filtered ? <ClearFiltersButton keep={[]} /> : undefined}
          />
        ) : (
          <Table label="Subscriptions">
            <TableHeader>
              <TableRow className="border-t">
                <TableHead>Garage</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Cycle</TableHead>
                <TableHead className="text-right">MRR</TableHead>
                <TableHead>Renews / Ends</TableHead>
                <TableHead className="text-right">Seats Used</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const tag = subscriptionStatus[r.status];
                const live = r.status === "trialing" || r.status === "active" || r.status === "past_due";
                const ends = r.status === "trialing" && r.trialEndsAt ? r.trialEndsAt : r.periodEnd;
                const overSeats = r.maxStaff != null && r.seatsUsed > r.maxStaff;
                return (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Link href={`/admin/garages/${r.garage.id}/subscription`} className="hover:text-primary">
                        {r.garage.name}
                      </Link>
                      <span className="block font-mono text-xs text-muted-foreground">{r.garage.code}</span>
                    </TableCell>
                    <TableCell>{r.planName}</TableCell>
                    <TableCell><CycleLabel cycle={r.cycle} /></TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{r.mrr == null ? <span className="text-muted-foreground">No price</span> : inr(r.mrr)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {live && neverEnds(ends) ? NO_EXPIRY : `${r.status === "trialing" ? "Trial ends" : live ? "Renews" : "Ended"} ${neverEnds(ends) ? "" : formatDate(ends)}`}
                      {r.lapsed && <span className="block text-xs text-destructive">Past the period end</span>}
                    </TableCell>
                    <TableCell className={cn("text-right tabular-nums whitespace-nowrap", overSeats && "text-destructive")}>
                      {formatNumber(r.seatsUsed)} / {r.maxStaff == null ? "Unlimited" : formatNumber(r.maxStaff)}
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <Pagination total={total} page={page} size={size} />
      </div>
    </>
  );
}
