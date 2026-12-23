import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CLOSED_STAGES } from "@bms-carvolf/core/features/jobs/service";
import { JobStrip } from "@/features/jobs/job-strip";
import { EstimateForm } from "@/features/estimates/estimate-form";
import { estimateToInput } from "@bms-carvolf/core/features/estimates/form-defaults";
import { estimateFormOptions, getEstimate, issuerGstin } from "@bms-carvolf/core/features/estimates/queries";
import { editCreatesVersion, estimateLabel, isInterState } from "@bms-carvolf/core/features/estimates/schemas";
import { getDocumentSettings } from "@bms-carvolf/core/features/settings/settings-store";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Edit Estimate" };

type Props = { params: Promise<{ id: string }> };

/** Drafts are edited in place; anything sent or decided is revised into a new draft version. */
export default async function EditEstimatePage({ params }: Props) {
  const ctx = await requireModule("estimates", "edit");
  const { id } = await params;
  const data = await getEstimate(id);
  if (!data) notFound();
  const { estimate: e, job } = data;
  // Older versions and closed visits are read-only.
  if (!e.isCurrent || CLOSED_STAGES.includes(job.stage)) redirect(`/estimates/${e.id}`);

  const [options, gstin, settings] = await Promise.all([estimateFormOptions(job.branchId, job.vehicle.id), issuerGstin(job.branchId), getDocumentSettings(ctx.garage.id)]);
  const label = estimateLabel(e.number, e.version);
  const revising = editCreatesVersion(e.status);
  const next = estimateLabel(e.number, e.version + 1);

  return (
    <>
      <PageHeader back={`/estimates/${id}`}
        title={revising ? `Revise ${label}` : `Edit ${label}`}
        description={revising ? `Changes are saved as ${next}, a new draft. The customer's decision on ${label} stays on record.` : "Draft: changes replace this version."}
      />
      <div className="mb-4">
        <JobStrip job={job} />
      </div>
      <EstimateForm
        jobId={job.id}
        estimateId={e.id}
        defaults={estimateToInput(e, data.lines, options)}
        options={options}
        interState={isInterState(job.customer.gstin, gstin)}
        canSend={can(ctx.access, "estimates", "edit")}
        validityDays={settings.estimateValidityDays}
        cancelHref={`/estimates/${e.id}`}
        body={job.productKey === "body_shop"}
      />
    </>
  );
}
