import Link from "next/link";
import { CarFront } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { jobStage } from "@bms-carvolf/core/config/status";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { estimateLabel } from "@bms-carvolf/core/features/estimates/schemas";
import type { PickerJob } from "@bms-carvolf/core/features/estimates/queries";

/** Open visits at the active branch. Each estimate belongs to one visit. */
export function JobPicker({ jobs, branchName }: { jobs: PickerJob[]; branchName: string }) {
  if (jobs.length === 0) {
    return (
      <Card className="py-0">
        <EmptyState
          icon={CarFront}
          title={`No open jobs at ${branchName}`}
          description="Start from the vehicle instead: Create Estimate opens its Job ID too."
          action={<Button asChild><Link href="/estimates/new">Create Estimate</Link></Button>}
        />
      </Card>
    );
  }
  return (
    <Card className="gap-0 py-0">
      <ul className="flex flex-col">
        {jobs.map((j, i) => {
          const tag = jobStage[j.stage];
          return (
            <li key={j.id} className={`flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 ${i > 0 ? "border-t border-border" : ""}`}>
              <div className="min-w-0 flex-1">
                <p className="text-sm">
                  <span className="font-mono">{j.jobNumber}</span> · {j.customerName}
                </p>
                <p className="text-xs text-muted-foreground">
                  {j.vehicle} · <span className="font-mono">{j.registrationNo}</span> · checked in {formatDateTime(j.checkedInAt)}
                  {j.complaint ? ` · ${j.complaint}` : ""}
                </p>
              </div>
              <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
              {j.estimateId ? (
                <Button variant="ghost" size="sm" asChild><Link href={`/estimates/${j.estimateId}`}>Open {estimateLabel(j.estimateNumber!, j.estimateVersion!)}</Link></Button>
              ) : (
                <Button variant="outline" size="sm" asChild><Link href={`/estimates/new?job=${j.id}`}>Create Estimate</Link></Button>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
