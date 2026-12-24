import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { jobStage } from "@bms-carvolf/core/config/status";
import { CLOSED_STAGES } from "@bms-carvolf/core/features/jobs/service";
import { JobStrip } from "@/features/jobs/job-strip";
import { InspectionChecklist } from "@/features/inspections/checklist";
import { getInspection, partOptions } from "@bms-carvolf/core/features/inspections/queries";
import { can } from "@bms-carvolf/authorization/access";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Inspection" };

export default async function InspectionPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireModule("inspections");
  const { id } = await params;
  const data = await getInspection(ctx.garage.id, id);
  if (!data) notFound();
  const canEdit = can(ctx.access, "inspections", "edit");
  const completed = data.status === "completed";
  const closed = CLOSED_STAGES.includes(data.job.stage);
  const readOnlyReason = completed
    ? `Completed ${data.completedAt ? formatDateTime(data.completedAt) : ""}. The checklist is read-only.`
    : closed
      ? `${data.job.jobNumber} is ${jobStage[data.job.stage].label}. The checklist can't be changed.`
      : !canEdit
        ? "You can view this checklist. Ask a service advisor or technician to fill it in."
        : null;
  // Parts are picked only while the checklist is editable; a read-only view needs names only.
  const { parts, car } =
    readOnlyReason === null
      ? await partOptions(ctx.garage.id, data.job.branchId, data.job.vehicle.id)
      : {
          car: null,
          parts: data.items
            .filter((i) => i.partId && i.partName)
            .map((i) => ({ id: i.partId!, name: i.partName!, partNumber: i.partNumber ?? "", category: null, brand: null, unit: "nos", sellingPrice: 0, taxRate: 0, available: "0", inStock: false, trackQuantity: false, isUniversal: false, modelIds: [], makeIds: [], fits: "" })),
        };
  return (
    <InspectionChecklist
      key={`${data.status}-${data.updatedAt.toISOString()}`}
      inspection={{
        id: data.id,
        number: data.number,
        type: data.type,
        priority: data.priority,
        inspector: data.inspector,
        completedAt: data.completedAt ? data.completedAt.toISOString() : null,
      }}
      job={{ id: data.job.id, jobNumber: data.job.jobNumber }}
      items={data.items.map((i) => ({
        section: i.section,
        component: i.component,
        result: i.result,
        condition: i.condition,
        action: i.action,
        partId: i.partId,
        remarks: i.remarks,
      }))}
      parts={parts}
      car={car}
      workOrder={data.workOrder}
      awaitingEstimate={data.awaitingEstimate}
      readOnlyReason={readOnlyReason}
      can={{ edit: canEdit, rwr: canEdit && can(ctx.access, "rwr", "create") }}
      strip={<JobStrip job={data.job} />}
    />
  );
}
