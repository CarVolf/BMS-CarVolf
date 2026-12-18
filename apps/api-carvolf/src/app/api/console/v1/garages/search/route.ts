import { z } from "zod";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { garageFilterOptions, garageStats, listGarages } from "@bms-carvolf/core/features/platform/garages/queries";
import { GARAGE_STATUSES } from "@bms-carvolf/core/features/platform/garages/schemas";

const schema = z.object({
  /** Name, code, GSTIN or email: in the body, so it never reaches a URL or a log. */
  q: z.string().trim().max(100).optional(),
  /** A garage status, or "archived" for archived garages instead of live ones. */
  status: z.enum([...GARAGE_STATUSES, "archived"]).optional(),
  planId: z.uuid().optional(),
  cityId: z.uuid().optional(),
  sort: z.enum(["name", "joined", "status", "vehicles"]).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  limit: z.number().int().min(1).max(50).default(25),
  /** Also return the status counts and the plan and city filter choices (first page). */
  withSummary: z.boolean().default(false),
});

/**
 * POST /api/console/v1/garages/search: the Garages list, filtered, sorted and paged as on the web.
 * Rows carry what the list shows; contact details stay on the garage's own screen.
 */
export const POST = consoleRoute({ area: "garages", read: true }, async (request) => {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the filters.", fieldErrorsFrom(parsed.error));
  const f = parsed.data;
  const archived = f.status === "archived";
  const { rows, total } = await listGarages(
    { q: f.q || undefined, page: f.page, size: f.limit, sort: f.sort ? { field: f.sort, dir: f.dir ?? "asc" } : undefined },
    { q: f.q || undefined, status: f.status === "archived" ? undefined : f.status, archived, planId: f.planId, cityId: f.cityId },
  );
  const [stats, filters] = f.withSummary ? await Promise.all([garageStats(), garageFilterOptions()]) : [null, null];
  return ok({
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      code: r.code,
      status: r.status,
      ownerName: r.ownerName,
      city: r.city,
      state: r.state,
      planName: r.planName,
      cycle: r.cycle,
      vehicles: r.vehicles,
      createdAt: r.createdAt.toISOString(),
      archivedAt: r.archivedAt?.toISOString() ?? null,
    })),
    page: f.page,
    limit: f.limit,
    total,
    stats,
    filters,
  });
});
