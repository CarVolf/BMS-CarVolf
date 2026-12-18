import { z } from "zod";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { approvalCounts, listApprovals, type DisplayValue } from "@bms-carvolf/core/features/platform/approvals/queries";
import { CHANGE_STATUSES } from "@bms-carvolf/core/features/platform/approvals/schemas";

const schema = z.object({
  status: z.enum(CHANGE_STATUSES).default("pending"),
  page: z.number().int().min(1).max(10_000).default(1),
  limit: z.number().int().min(1).max(50).default(20),
});

const value = (v: DisplayValue) => ({ text: v.text, mono: v.mono ?? false, empty: v.empty ?? false });

/**
 * POST /api/console/v1/approvals/search: the Pending Approvals queue, as on the web. Pending requests come oldest
 * first and show today's value beside the requested one; decided ones come newest first. Approving and rejecting
 * are approvals/{id}/approve and /reject. The supporting file is named, not served.
 */
export const POST = consoleRoute({ area: "approvals", read: true }, async (request) => {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the filters.", fieldErrorsFrom(parsed.error));
  const f = parsed.data;
  const [counts, { rows, total }] = await Promise.all([approvalCounts(), listApprovals(f.status, f.page, f.limit)]);
  return ok({
    items: rows.map((r) => ({
      id: r.id,
      status: r.status,
      garage: r.garage,
      branchName: r.branchName,
      type: r.type,
      label: r.label,
      requestedBy: r.requestedBy,
      createdAt: r.createdAt.toISOString(),
      reviewedBy: r.reviewedBy,
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      reviewNote: r.reviewNote,
      fileName: r.file?.name ?? null,
      current: value(r.current),
      requested: value(r.requested),
      filed: value(r.filed),
      stale: r.stale,
      targetMissing: r.targetMissing,
      invalid: r.invalid,
      warnings: r.warnings,
    })),
    page: f.page,
    limit: f.limit,
    total,
    counts,
  });
});
