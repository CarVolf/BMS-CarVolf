"use server";

import { and, desc, eq } from "drizzle-orm";
import { db } from "../../server/db";
import { job, workOrder } from "@bms-carvolf/database/schema";
import { assertGarage } from "../../server/auth/session";
import { billClearedSql } from "../delivery/release";
import { can } from "@bms-carvolf/authorization/access";

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/*
 * Where a visit goes next, after the counter finishes one step on it: work complete → QC (or
 * Payments), QC passed → Payments, paid → Ready to Deliver with this vehicle open, delivered →
 * Completed Jobs. Read-only; returns null when the person can't open the next screen, so the
 * caller just stays and refreshes.
 */
export async function nextStepFor(ref: { jobId: string } | { workOrderId: string }): Promise<string | null> {
  const ctx = await assertGarage().catch(() => null);
  if (!ctx) return null;
  const g = ctx.garage.id;
  let jobId = "jobId" in ref ? ref.jobId : null;
  if ("workOrderId" in ref) {
    if (!isUuid(ref.workOrderId)) return null;
    const [wo] = await db.select({ jobId: workOrder.jobId }).from(workOrder).where(and(eq(workOrder.id, ref.workOrderId), eq(workOrder.garageId, g)));
    jobId = wo?.jobId ?? null;
  }
  if (!isUuid(jobId)) return null;

  const [row] = await db
    .select({ id: job.id, stage: job.stage, cleared: billClearedSql })
    .from(job)
    .where(and(eq(job.id, jobId), eq(job.garageId, g)));
  if (!row) return null;
  const [wo] = await db
    .select({ id: workOrder.id })
    .from(workOrder)
    .where(and(eq(workOrder.jobId, jobId), eq(workOrder.garageId, g)))
    .orderBy(desc(workOrder.createdAt))
    .limit(1);

  const open = (module: Parameters<typeof can>[1], href: string) => (can(ctx.access, module, "view") ? href : null);
  switch (row.stage) {
    case "in_service":
      return wo ? open("job_sheets", `/job-sheets/${wo.id}`) : null;
    case "quality_check":
      return wo ? open("qc", `/qc/${wo.id}`) : null;
    case "ready_for_delivery":
      return row.cleared ? open("delivery", `/delivery?open=${row.id}`) : open("payments", `/job-sheets/payments?pay=${row.id}`);
    case "delivered":
      return open("completed", `/completed/${row.id}`);
    default:
      return null;
  }
}
