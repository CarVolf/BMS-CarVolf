import { apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { collectionsOverview } from "@bms-carvolf/core/features/payments/queries";
import { PERIODS, type Period } from "@bms-carvolf/core/features/payments/periods";

/**
 * GET /api/v1/payments?period=month|last_month|fy
 * The web's Payments page for the chosen branch: collected, today, collection rate, pending, the
 * last six months, collections by method and the ten latest receipts.
 */
export const GET = apiRoute(async (request) => {
  await assertCan("payments", "view");
  const asked = new URL(request.url).searchParams.get("period");
  const period: Period = PERIODS.includes(asked as Period) ? (asked as Period) : "month";
  const o = await collectionsOverview(period);
  // Every amount and count is a JSON number (money in paise), whatever the driver sends.
  const n = (v: unknown) => Number(v ?? 0);
  const pair = (x: { value: unknown; n: unknown }) => ({ value: n(x.value), n: n(x.n) });
  return ok({
    period,
    range: o.range,
    collected: pair(o.collected),
    today: pair(o.today),
    rate: o.rate == null ? null : n(o.rate),
    issuedValue: n(o.issuedValue),
    pending: pair(o.pending),
    trend: o.trend.map((t) => ({ month: t.month, value: n(t.value) })),
    methods: o.methods.map((m) => ({ method: m.method, value: n(m.value), n: n(m.n) })),
    recent: o.recent.map((r) => ({
      id: r.id,
      receiptNumber: r.receiptNumber,
      method: r.method,
      amount: n(r.amount),
      receivedAt: r.receivedAt,
      customerName: r.customerName,
      invoices: r.invoices,
    })),
  });
});
