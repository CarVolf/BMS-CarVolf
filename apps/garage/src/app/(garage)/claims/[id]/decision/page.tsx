import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { DecisionForm } from "@/features/claims/decision-form";
import { JobStrip } from "@/features/jobs/job-strip";
import { can } from "@bms-carvolf/authorization/access";
import { bodyWork } from "@bms-carvolf/core/config/body-panels";
import { getClaim } from "@bms-carvolf/core/features/claims/queries";
import { standingApproval } from "@bms-carvolf/core/features/claims/schemas";
import { estimateLabel } from "@bms-carvolf/core/features/estimates/schemas";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Insurer's Decision" };

export default async function ClaimDecisionPage({ params }: PageProps<"/claims/[id]/decision">) {
  const ctx = await requireModule("claims", "edit");
  const { id } = await params;
  const data = await getClaim(id);
  if (!data) notFound();
  const { claim: c, job, estimate, lines, decidedLines } = data;
  // The claim's page says what is missing.
  if (!data.canDecide || !estimate) redirect(`/claims/${id}`);
  return (
    <>
      <PageHeader back={`/claims/${id}`} title="Insurer's Decision" description={`${c.number} · ${data.insurerName} · ${estimateLabel(estimate.number, estimate.version)}`} />
      <div className="mb-4">
        <JobStrip job={job} open={{ vehicle: can(ctx.access, "vehicles"), customer: can(ctx.access, "customers") }} />
      </div>
      <DecisionForm
        claimId={id}
        estimateId={estimate.id}
        lines={lines.map((l) => ({
          lineRef: l.lineRef!,
          name: l.description,
          detail: [bodyWork(l), l.kind === "part" ? formatQty(l.quantity, l.unit) : null].filter(Boolean).join(" · ") || null,
          taxableAmount: l.taxableAmount,
          approved: standingApproval(l, decidedLines),
          note: decidedLines.find((d) => d.lineRef === l.lineRef)?.note ?? null,
        }))}
      />
    </>
  );
}
