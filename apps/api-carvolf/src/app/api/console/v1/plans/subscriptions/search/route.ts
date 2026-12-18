import { z } from "zod";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { listSubscriptions } from "@bms-carvolf/core/features/platform/plans/queries";
import { SUBSCRIPTION_FILTERS } from "@bms-carvolf/core/features/platform/plans/schemas";

const schema = z.object({
  /** Garage name or code: in the body, so it never reaches a URL or a log. */
  q: z.string().trim().max(100).optional(),
  status: z.enum(SUBSCRIPTION_FILTERS.status).default("all"),
  cycle: z.enum(SUBSCRIPTION_FILTERS.cycle).optional(),
  planId: z.uuid().optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  limit: z.number().int().min(1).max(50).default(25),
});

/** POST /api/console/v1/plans/subscriptions/search: every garage's subscription, filtered and paged as on the web. */
export const POST = consoleRoute({ area: "plans", read: true }, async (request) => {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the filters.", fieldErrorsFrom(parsed.error));
  const f = parsed.data;
  const { rows, total } = await listSubscriptions({ status: f.status, cycle: f.cycle, planId: f.planId }, f.q || undefined, f.page, f.limit);
  return ok({
    items: rows.map((r) => ({
      id: r.id,
      garage: r.garage,
      planName: r.planName,
      cycle: r.cycle,
      status: r.status,
      mrr: r.mrr,
      periodEnd: r.periodEnd.toISOString(),
      trialEndsAt: r.trialEndsAt?.toISOString() ?? null,
      seatsUsed: r.seatsUsed,
      maxStaff: r.maxStaff,
      lapsed: r.lapsed,
    })),
    page: f.page,
    limit: f.limit,
    total,
  });
});
