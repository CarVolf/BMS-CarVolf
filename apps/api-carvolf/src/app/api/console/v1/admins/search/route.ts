import { z } from "zod";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { ADMIN_SORT, adminStats, listAdmins } from "@bms-carvolf/core/features/platform/admins/queries";
import { ADMIN_ROLES, ADMIN_STATUSES } from "@bms-carvolf/core/features/platform/admins/schemas";

const schema = z.object({
  /** Name or email: in the body, so it never reaches a URL or a log. */
  q: z.string().trim().max(100).optional(),
  role: z.enum(ADMIN_ROLES).optional(),
  status: z.enum(ADMIN_STATUSES).optional(),
  sort: z.enum(ADMIN_SORT).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  limit: z.number().int().min(1).max(50).default(25),
  withSummary: z.boolean().default(false),
});

/**
 * POST /api/console/v1/admins/search: who can sign in to the console, and their role and areas. Contact details,
 * personal details and sign-in set-up (password, two-step) are left out: the phone doesn't need them. Each row
 * says whether it is the caller's own (their role and access can't change here).
 */
export const POST = consoleRoute({ area: "admins", read: true }, async (request, ctx) => {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the filters.", fieldErrorsFrom(parsed.error));
  const f = parsed.data;
  const [{ rows, total }, stats] = await Promise.all([
    listAdmins({ q: f.q || undefined, page: f.page, size: f.limit, sort: f.sort ? { field: f.sort, dir: f.dir ?? "asc" } : undefined }, { role: f.role, status: f.status }),
    f.withSummary ? adminStats() : Promise.resolve(null),
  ]);
  return ok({
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      areas: r.areas,
      platformRoleId: r.platformRoleId,
      department: r.department,
      status: r.status,
      isSelf: r.userId === ctx.user.id,
      invitedByName: r.invitedByName,
      createdAt: r.createdAt.toISOString(),
    })),
    page: f.page,
    limit: f.limit,
    total,
    stats,
  });
});
