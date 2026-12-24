import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { and, count, eq, gte, isNull, lte } from "drizzle-orm";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { BarList } from "@bms-carvolf/ui/bar-list";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { DonutChart, type DonutSlice } from "@bms-carvolf/ui/donut-chart";
import { TrendChart } from "@bms-carvolf/ui/trend-chart";
import { PLATFORM_AREAS, type PlatformArea } from "@bms-carvolf/config/modules";
import { garageStatus } from "@bms-carvolf/core/config/status";
import { db } from "@bms-carvolf/core/server/db";
import { facilityMaster, garage, garageChangeRequest, garageSubscription, plan, vehicleMake } from "@bms-carvolf/database/schema";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { GARAGE_STATUSES, type GarageStatus } from "@bms-carvolf/core/features/platform/garages/schemas";
import { garageOverview, jobOverview, planOverview } from "@bms-carvolf/core/features/platform/overview/queries";

export const metadata: Metadata = { title: "Platform Console" };

const DAY = 24 * 60 * 60 * 1000;
const n = (rows: { n: number }[]) => rows[0]?.n ?? 0;

/** Status donut colours match the status badges (src/config/status.ts) so the two read the same. */
const STATUS_COLOR: Record<GarageStatus, string> = {
  pending: "var(--color-warning)",
  trial: "var(--color-info)",
  active: "var(--color-success)",
  inactive: "var(--color-input)",
  suspended: "var(--color-error)",
};
/** Fewest cards in a row of stat cards. */
const MIN_STATS = 4;
const PLAN_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

export default async function AdminHome() {
  const ctx = await requirePlatform();
  await connection(); // "this month" and "trials ending in 7 days" are relative to now
  const can = (area: PlatformArea) => ctx.platform.areas.includes(area);
  const now = new Date();
  const liveGarage = isNull(garage.deletedAt);

  const [garages, jobs, plans, approvals, pendingGarages, trialsEnding, planCount, makes, facilities] = await Promise.all([
    can("garages") ? garageOverview(now) : null,
    can("garages") ? jobOverview(now) : null,
    can("garages") || can("plans") ? planOverview() : null,
    // tenant-scope: console overview: pending change requests across every garage
    can("approvals") ? db.select({ n: count() }).from(garageChangeRequest).where(eq(garageChangeRequest.status, "pending")).then(n) : null,
    can("garages") ? db.select({ n: count() }).from(garage).where(and(liveGarage, eq(garage.status, "pending"))).then(n) : null,
    can("garages")
      ? db
          .select({ n: count() })
          .from(garageSubscription)
          .innerJoin(garage, eq(garage.id, garageSubscription.garageId))
          .where(and(liveGarage, eq(garageSubscription.status, "trialing"), gte(garageSubscription.trialEndsAt, now), lte(garageSubscription.trialEndsAt, new Date(now.getTime() + 7 * DAY))))
          .then(n)
      : null,
    can("plans") ? db.select({ n: count() }).from(plan).where(isNull(plan.archivedAt)).then(n) : null,
    can("vehicle_master") ? db.select({ n: count() }).from(vehicleMake).then(n) : null,
    can("service_master") ? db.select({ n: count() }).from(facilityMaster).then(n) : null,
  ]);

  const statusCount = (s: GarageStatus) => garages?.byStatus.find((r) => r.status === s)?.n ?? 0;
  const totalGarages = garages ? garages.byStatus.reduce((t, r) => t + r.n, 0) : null;
  const usable = garages ? statusCount("active") + statusCount("trial") : null;

  const areaStats = [
    { label: "Total Garages", value: totalGarages, hint: garages ? `${formatNumber(garages.newThisMonth)} new this month` : undefined, href: "/admin/garages" },
    { label: "Active Garages", value: usable, hint: garages ? `${formatNumber(statusCount("trial"))} on trial` : undefined, href: "/admin/garages?status=active" },
    {
      label: "Monthly Recurring Revenue",
      value: plans ? plans.mrr : null,
      money: true,
      hint: plans ? `${formatNumber(plans.paying)} paying · ${formatNumber(plans.trials)} on trial` : undefined,
      href: "/admin/plans/subscriptions",
    },
    { label: "Vehicles on CarVolf", value: garages?.vehicles ?? null, hint: "Across every garage", href: "/admin/garages?sort=vehicles.desc" },
    { label: "Jobs This Month", value: jobs?.thisMonth ?? null, hint: "Opened in every garage", href: undefined },
    { label: "Pending Approvals", value: approvals, hint: "Change requests to review", href: "/admin/approvals" },
  ].filter((s) => s.value !== null) as { label: string; value: number; money?: boolean; hint?: string; href?: string }[];

  const statusSlices: DonutSlice[] = GARAGE_STATUSES.map((s) => ({
    key: s,
    label: garageStatus[s].label,
    value: statusCount(s),
    color: STATUS_COLOR[s],
    href: `/admin/garages?status=${s}`,
  }));
  const planSlices: DonutSlice[] = (plans?.byPlan ?? []).slice(0, 5).map((p, i) => ({ key: p.code, label: p.name, value: p.n, color: PLAN_COLORS[i]! }));

  const attention = [
    { label: "Change requests waiting for approval", value: approvals, href: "/admin/approvals" },
    { label: "Garages waiting to be activated", value: pendingGarages, href: "/admin/garages?status=pending" },
    { label: "Trials ending in the next 7 days", value: trialsEnding, href: "/admin/garages?status=trial" },
  ].filter((a): a is { label: string; value: number; href: string } => a.value !== null && a.value > 0);
  const watched = [approvals, pendingGarages, trialsEnding].some((v) => v !== null);
  const masters = [
    { label: "Plans", value: planCount, href: "/admin/plans" },
    { label: "Vehicle Makes", value: makes, href: "/admin/master/vehicles" },
    { label: "Facilities", value: facilities, href: "/admin/master/facilities" },
  ].filter((m): m is { label: string; value: number; href: string } => m.value !== null);

  // At least four cards (design system → Stat cards). An Admin limited to a few areas gets more from
  // those areas; still short, the row is left out: Needs Attention and its counts show the same figures.
  const extraStats: typeof areaStats = [
    ...(plans
      ? [
          { label: "Paying Garages", value: plans.paying, hint: "On a paid plan", href: "/admin/plans/subscriptions" },
          { label: "Garages on Trial", value: plans.trials, hint: "Trial still running", href: "/admin/plans/subscriptions" },
        ]
      : []),
    ...masters.map((m) => ({ ...m, hint: "On record" })),
  ];
  const filled = areaStats.length < MIN_STATS ? [...areaStats, ...extraStats].slice(0, Math.max(MIN_STATS, areaStats.length)) : areaStats;
  const stats = filled.length >= MIN_STATS ? filled : [];

  return (
    <>
      <PageHeader title="Platform Console" description={ctx.platform.role === "super_admin" ? "Super Admin · every area" : `Admin · ${ctx.platform.areas.length} of ${PLATFORM_AREAS.length} areas`} />

      {stats.length > 0 && (
        <div className={`grid grid-cols-2 gap-4 ${stats.length === MIN_STATS ? "lg:grid-cols-4" : "lg:grid-cols-3 2xl:grid-cols-6"}`}>
          {stats.map((s) => {
            const card = <StatCard label={s.label} value={s.money ? formatINR(s.value / 100) : s.value} hint={s.hint} />;
            return s.href ? (
              <Link
                key={s.label}
                href={s.href}
                className="rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&_[data-slot=card]]:h-full [&_[data-slot=card]]:transition-colors [&:hover_[data-slot=card]]:bg-accent"
              >
                {card}
              </Link>
            ) : (
              <div key={s.label} className="[&_[data-slot=card]]:h-full">
                {card}
              </div>
            );
          })}
        </div>
      )}

      {garages && (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Garages by Status</CardTitle>
              <CardDescription>Select a status to see those garages.</CardDescription>
            </CardHeader>
            <CardContent>
              <DonutChart slices={statusSlices} totalLabel="Garages" label="Garages by status" empty="No garages yet. Add one from Garages." />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Garages by Plan</CardTitle>
              <CardDescription>Live subscriptions, trials included.</CardDescription>
            </CardHeader>
            <CardContent>
              <DonutChart slices={planSlices} totalLabel="Subscriptions" label="Live subscriptions by plan" empty="No live subscriptions yet." />
            </CardContent>
          </Card>
        </div>
      )}

      {garages && jobs && (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>New Garages</CardTitle>
              <CardDescription>Garages onboarded each month, last six months.</CardDescription>
            </CardHeader>
            <CardContent>
              <TrendChart data={garages.newGarages} label="New garages per month" valueLabel="New Garages" format="count" height="h-56" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Jobs Across Garages</CardTitle>
              <CardDescription>Vehicles checked in each month, every garage together.</CardDescription>
            </CardHeader>
            <CardContent>
              <TrendChart data={jobs.series} label="Jobs opened per month across every garage" valueLabel="Jobs" format="count" height="h-56" />
            </CardContent>
          </Card>
        </div>
      )}

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {garages && (
          <Card>
            <CardHeader>
              <CardTitle>Busiest Garages</CardTitle>
              <CardDescription>By vehicles on record.</CardDescription>
            </CardHeader>
            <CardContent>
              <BarList
                label="Garages by vehicles on record"
                empty="No vehicles recorded yet."
                items={garages.topByVehicles.map((g) => ({ key: g.id, label: g.name, hint: g.code, value: g.vehicles, href: `/admin/garages/${g.id}` }))}
              />
            </CardContent>
          </Card>
        )}
        {garages && (
          <Card>
            <CardHeader>
              <CardTitle>Garages by State</CardTitle>
              <CardDescription>Where each garage&apos;s main branch is.</CardDescription>
            </CardHeader>
            <CardContent>
              <BarList
                label="Garages by state"
                empty="No garage addresses yet."
                total={totalGarages ?? undefined}
                items={garages.byState.map((s) => ({ key: s.name, label: s.name, value: s.n }))}
              />
            </CardContent>
          </Card>
        )}
        {watched && (
          <Card className="gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle>Needs Attention</CardTitle>
            </CardHeader>
            {attention.length === 0 ? (
              <p className="border-t border-border px-4 py-4 text-sm text-muted-foreground">Nothing waiting. No pending approvals, activations or trials ending this week.</p>
            ) : (
              <ul>
                {attention.map((a) => (
                  <li key={a.label} className="border-t border-border">
                    <Link href={a.href} className="flex min-h-12 items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-accent">
                      <span>{a.label}</span>
                      <span className="flex items-center gap-2">
                        <span className="text-sm font-medium tabular-nums">{formatNumber(a.value)}</span>
                        <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {masters.length > 0 && (
              <dl className="grid grid-cols-3 border-t border-border">
                {masters.map((m) => (
                  <Link key={m.label} href={m.href} className="flex flex-col-reverse px-4 py-3 hover:bg-accent [&+&]:border-l [&+&]:border-border">
                    <dt className="text-xs text-muted-foreground">{m.label}</dt>
                    <dd className="text-lg font-semibold tabular-nums text-foreground">{formatNumber(m.value)}</dd>
                  </Link>
                ))}
              </dl>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
