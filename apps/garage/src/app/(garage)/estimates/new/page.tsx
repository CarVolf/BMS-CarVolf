import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Button } from "@bms-carvolf/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { CLOSED_STAGES } from "@bms-carvolf/core/features/jobs/service";
import { getJobSummary } from "@bms-carvolf/core/features/jobs/queries";
import { JobStrip } from "@/features/jobs/job-strip";
import { CreateEstimateForm } from "@/features/estimates/create-estimate-form";
import { EstimateForm } from "@/features/estimates/estimate-form";
import { blankEstimateInput } from "@bms-carvolf/core/features/estimates/form-defaults";
import { JobPicker } from "@/features/estimates/job-picker";
import { currentEstimateForJob, estimateFormOptions, issuerGstin, openJobsForEstimate } from "@bms-carvolf/core/features/estimates/queries";
import { isInterState } from "@bms-carvolf/core/features/estimates/schemas";
import { getDocumentSettings } from "@bms-carvolf/core/features/settings/settings-store";
import { getVehicleOption } from "@bms-carvolf/core/features/check-in/queries";
import { staffOptions } from "@bms-carvolf/core/features/inspections/queries";
import { getLocationOptions } from "@bms-carvolf/core/features/master/locations";
import { getVehicleMaster } from "@bms-carvolf/core/features/master/vehicle-master";
import { jobStage } from "@bms-carvolf/core/config/status";
import { jobProducts } from "@bms-carvolf/config/products";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Create Estimate" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Vehicle first, like Create Job Card (?vehicle=<id> preselects one). For a visit that is already
 * open: ?job=<jobId> (from Check-In "Send to Estimate") opens its builder, ?visits=1 lists them.
 */
export default async function NewEstimatePage({ searchParams }: Props) {
  const ctx = await requireModule("estimates", "create");
  const sp = await searchParams;
  const jobId = typeof sp.job === "string" ? sp.job : undefined;

  if (!jobId && sp.visits === undefined) {
    const canRegister = can(ctx.access, "vehicles", "create");
    const [staff, prefill, master, locations, settings] = await Promise.all([
      staffOptions(ctx.garage.id),
      getVehicleOption(ctx.garage.id, typeof sp.vehicle === "string" ? sp.vehicle : undefined),
      canRegister ? getVehicleMaster() : null,
      canRegister ? getLocationOptions() : null,
      getDocumentSettings(ctx.garage.id),
    ]);
    return (
      <>
        <PageHeader
          back="/estimates"
          title="Create Estimate"
          description={`Opens a Job ID and its estimate at ${ctx.branch.name}.`}
          actions={<Button variant="outline" asChild><Link href="/estimates/new?visits=1">Choose an Open Job</Link></Button>}
        />
        <CreateEstimateForm
          staff={staff}
          lines={jobProducts(ctx.branchProducts ?? [])}
          prefill={prefill}
          defaultAdvisorId={ctx.staff.id}
          master={master}
          locations={locations}
          can={{ createCustomer: can(ctx.access, "customers", "create"), createVehicle: canRegister, changeOwner: can(ctx.access, "vehicles", "edit") }}
          canSend={can(ctx.access, "estimates", "edit")}
          validityDays={settings.estimateValidityDays}
        />
      </>
    );
  }

  if (!jobId) {
    const jobs = await openJobsForEstimate();
    return (
      <>
        <PageHeader back="/estimates/new" title="Create Estimate" description="Choose the open job to quote for." />
        <JobPicker jobs={jobs} branchName={ctx.branch.name} />
      </>
    );
  }

  if (!/^[0-9a-f-]{36}$/i.test(jobId)) notFound();
  const existing = await currentEstimateForJob(jobId);
  if (existing) redirect(`/estimates/${existing}`);
  const job = await getJobSummary(ctx.garage.id, jobId);
  if (!job) notFound();
  if (CLOSED_STAGES.includes(job.stage)) {
    const jobs = await openJobsForEstimate();
    return (
      <>
        <PageHeader back="/estimates" title="Create Estimate" description={`${job.jobNumber} is ${jobStage[job.stage].label.toLowerCase()}. Choose an open job.`} />
        <JobPicker jobs={jobs} branchName={ctx.branch.name} />
      </>
    );
  }

  const [options, gstin, settings] = await Promise.all([estimateFormOptions(job.branchId, job.vehicle.id), issuerGstin(job.branchId), getDocumentSettings(ctx.garage.id)]);

  return (
    <>
      <PageHeader back="/estimates" title="Create Estimate" description="The estimate number is assigned when you first save." />
      <div className="mb-4">
        <JobStrip job={job} />
      </div>
      <EstimateForm
        jobId={job.id}
        defaults={blankEstimateInput(options)}
        options={options}
        interState={isInterState(job.customer.gstin, gstin)}
        canSend={can(ctx.access, "estimates", "edit")}
        validityDays={settings.estimateValidityDays}
        cancelHref="/estimates"
      />
    </>
  );
}
