import { apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { listOutstanding } from "@bms-carvolf/core/features/payments/queries";
import { AGE_BUCKETS, type AgeBucket } from "@bms-carvolf/core/features/payments/periods";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";

/**
 * GET /api/v1/payments/outstanding?age=0-30|31-60|61-90|90+&page=&size=
 * Issued invoices with money due at the chosen branch, oldest due date first, with the ageing
 * totals. No search, so names and plates stay out of the URL, and no phone numbers.
 */
export const GET = apiRoute(async (request) => {
  await assertCan("payments", "view");
  const url = new URL(request.url);
  const { q: _q, ...params } = parseListParams(Object.fromEntries(url.searchParams));
  void _q;
  const asked = url.searchParams.get("age");
  const age = AGE_BUCKETS.includes(asked as AgeBucket) ? (asked as AgeBucket) : undefined;
  const { rows, total, ageing } = await listOutstanding(params, { age });
  return ok({
    rows: rows.map((r) => ({
      id: r.id,
      number: r.number,
      customerName: r.customerName,
      vehicle: r.vehicle,
      registrationNo: r.registrationNo,
      dueDate: r.dueDate,
      daysOverdue: Number(r.daysOverdue),
      bucket: r.bucket,
      total: Number(r.total),
      amountPaid: Number(r.amountPaid),
      due: Number(r.due),
      payLater: r.payLater,
    })),
    total: Number(total),
    ageing: ageing.map((a) => ({ bucket: a.bucket, value: Number(a.value), n: Number(a.n) })),
    page: params.page,
    size: params.size,
  });
});
