import { apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { can } from "@bms-carvolf/authorization/access";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { DEFAULT_PERIOD, OVERVIEW_PERIODS, overviewRange, type OverviewPeriod } from "@bms-carvolf/core/features/overview/periods";
import { engineerPerformance, headline, pendingQueue, ratingSummary, recentActivity, revenueSeries, type Scope } from "@bms-carvolf/core/features/overview/queries";

/**
 * GET /api/v1/overview?period=today|yesterday|7d|month|last_month|quarter|year
 * The web's Overview dashboard for the chosen branch: headline numbers, workshop status, rating,
 * the last six months' revenue, engineer performance, and, as on the web, Pending Payments only
 * with Payments view and Recent Activity (garage-wide) only for people who see every branch.
 */
export const GET = apiRoute(async (request) => {
  const ctx = await assertCan("dashboard", "view");
  const asked = new URL(request.url).searchParams.get("period");
  const period: OverviewPeriod = OVERVIEW_PERIODS.includes(asked as OverviewPeriod) ? (asked as OverviewPeriod) : DEFAULT_PERIOD;
  const today = todayIST();
  const range = overviewRange(period, today);
  const scope: Scope = { garageId: ctx.garage.id, branchIds: [ctx.branch.id] };
  const canPayments = can(ctx.access, "payments", "view");
  const [head, rating, revenue, engineers, pending, activity] = await Promise.all([
    headline(scope, range, today),
    ratingSummary(scope, range),
    revenueSeries(scope, today),
    engineerPerformance(scope, range),
    canPayments ? pendingQueue(scope, today) : Promise.resolve(null),
    ctx.seesAllBranches ? recentActivity(ctx.garage.id) : Promise.resolve(null),
  ]);
  // The route is the app's contract: every amount and count is a JSON number (money in paise), whatever the driver sends.
  const n = (v: unknown) => Number(v ?? 0);
  return ok({
    period,
    range,
    branch: { id: ctx.branch.id, name: ctx.branch.name },
    headline: {
      revenue: { value: n(head.revenue.value), invoices: n(head.revenue.invoices) },
      activeJobs: { value: n(head.activeJobs.value), awaitingParts: n(head.activeJobs.awaitingParts) },
      workshop: { value: n(head.workshop.value), ready: n(head.workshop.ready), byStage: head.workshop.byStage.map((b) => ({ stage: b.stage, n: n(b.n) })) },
      pending: { value: n(head.pending.value), invoices: n(head.pending.invoices), overdue: n(head.pending.overdue) },
    },
    rating: { garage: rating.garage == null ? null : n(rating.garage), service: rating.service == null ? null : n(rating.service), count: n(rating.count) },
    revenue: revenue.map((m) => ({ month: m.month, invoiced: n(m.invoiced), collected: n(m.collected) })),
    engineers: engineers.map((e) => ({
      staffId: e.staffId,
      name: e.name,
      completed: n(e.completed),
      active: n(e.active),
      turnaroundMinutes: e.turnaroundMinutes == null ? null : n(e.turnaroundMinutes),
      qcAttempts: n(e.qcAttempts),
      qcFails: n(e.qcFails),
    })),
    pending: pending?.map((p) => ({ id: p.id, number: p.number, customerName: p.customerName, dueDate: p.dueDate, daysOverdue: n(p.daysOverdue), due: n(p.due) })) ?? null,
    activity: activity?.map((a) => ({ id: a.id, actor: a.actor, summary: a.summary, createdAt: a.createdAt })) ?? null,
  });
});
