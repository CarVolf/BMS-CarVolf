import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Lock } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { workOrderStatus } from "@bms-carvolf/core/config/status";
import { InspectionPointForm, InspectionPointList } from "@/features/job-sheets/inspection-points";
import { getJobSheet } from "@bms-carvolf/core/features/job-sheets/queries";
import { splitPoints } from "@bms-carvolf/core/features/job-sheets/photos";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Inspection" };

/**
 * Opened from the QR on a job card, usually on the engineer's phone: add inspection points with
 * a photo of each defective part. The points land on the job card straight away.
 */
export default async function InspectJobSheetPage({ params }: PageProps<"/job-sheets/[id]/inspect">) {
  const ctx = await requireModule("job_sheets");
  const { id } = await params;
  const data = await getJobSheet(id);
  if (!data) notFound();
  const { wo, job } = data;
  const { checks } = splitPoints(data.inspectionPoints);
  const tag = workOrderStatus[wo.status];
  const canEdit = can(ctx.access, "job_sheets", "edit");
  const closed = ["delivered", "rwr", "cancelled"].includes(wo.status);
  const open = canEdit && !wo.isLocked && !closed;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <PageHeader
        back={`/job-sheets/${wo.id}`}
        title={`Inspection · ${wo.number}`}
        description={
          <>
            <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
            <span>
              <span className="font-mono">{job.vehicle.registrationNo}</span> · {job.vehicle.make} {job.vehicle.model}
            </span>
          </>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle>Add Inspection Point</CardTitle>
        </CardHeader>
        <CardContent>
          {open ? (
            <InspectionPointForm woId={wo.id} large />
          ) : (
            <EmptyState
              icon={Lock}
              title={!canEdit ? "View only" : closed ? `${wo.number} is closed` : `${wo.number} is locked`}
              description={!canEdit ? "Your role can't add inspection points. Ask the service advisor." : closed ? "Points can't be added after delivery or return." : "Reopen the job card to add inspection points."}
            />
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Points on This Job Card ({checks.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {checks.length ? (
            <InspectionPointList woId={wo.id} points={checks} canRemove={open} large />
          ) : (
            <p className="text-sm text-muted-foreground">None yet. Each point you add appears here and on the job card.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
