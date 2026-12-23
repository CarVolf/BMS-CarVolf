import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { ShieldCheck } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { ClaimForm } from "@/features/claims/claim-form";
import { NewClaimForm } from "@/features/claims/new-claim-form";
import { JobStrip } from "@/features/jobs/job-strip";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { getVehicleOption } from "@bms-carvolf/core/features/check-in/queries";
import { claimableJob, claimFormOptions, claimStart } from "@bms-carvolf/core/features/claims/queries";
import { BLANK_CLAIM } from "@bms-carvolf/core/features/claims/schemas";
import { staffOptions } from "@bms-carvolf/core/features/inspections/queries";
import { getLocationOptions } from "@bms-carvolf/core/features/master/locations";
import { getVehicleMaster } from "@bms-carvolf/core/features/master/vehicle-master";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "New Claim" };

/** ?vehicle=<id> preselects the vehicle. ?job=<id> adds a claim to a body job that came in without one. */
export default async function NewClaimPage({ searchParams }: PageProps<"/claims/new">) {
  const ctx = await requireModule("claims", "create");
  const sp = await searchParams;
  await connection(); // date pickers end at this year
  const see = { vehicle: can(ctx.access, "vehicles"), customer: can(ctx.access, "customers") };

  if (typeof sp.job === "string") {
    const target = await claimableJob(ctx, sp.job);
    if (!target) notFound();
    if (target.claimId) redirect(`/claims/${target.claimId}`);
    const { job, problem } = target;
    if (problem) {
      return (
        <>
          <PageHeader back="/claims" title="New Claim" />
          <Card className="py-0">
            <EmptyState icon={ShieldCheck} title={`${job.jobNumber} can't have a claim`} description={problem} action={<Button variant="outline" asChild><Link href="/claims">Back to Claims</Link></Button>} />
          </Card>
        </>
      );
    }
    const [options, start] = await Promise.all([claimFormOptions(), claimStart(ctx, job.vehicle.id)]);
    return (
      <>
        <PageHeader back="/claims" title="New Claim" description={`Adds an insurance claim to ${job.jobNumber}.`} />
        <div className="mb-4">
          <JobStrip job={job} open={see} />
        </div>
        <ClaimForm jobId={job.id} options={options} defaults={{ ...BLANK_CLAIM, policyNo: start.policyNo, insurerId: start.insurerId }} cancelHref="/claims" />
      </>
    );
  }

  const canRegister = can(ctx.access, "vehicles", "create");
  const [staff, prefill, options, master, locations] = await Promise.all([
    staffOptions(ctx.garage.id),
    getVehicleOption(ctx.garage.id, typeof sp.vehicle === "string" ? sp.vehicle : undefined),
    claimFormOptions(),
    canRegister ? getVehicleMaster() : null,
    canRegister ? getLocationOptions() : null,
  ]);
  return (
    <>
      <PageHeader back="/claims" title="New Claim" description={`Brings an accident car in at ${ctx.branch.name} with its insurance claim.`} />
      <NewClaimForm
        staff={staff}
        prefill={prefill}
        start={prefill ? await claimStart(ctx, prefill.id) : null}
        defaultAdvisorId={ctx.staff.id}
        options={options}
        master={master}
        locations={locations}
        can={{ createCustomer: can(ctx.access, "customers", "create"), createVehicle: canRegister, changeOwner: can(ctx.access, "vehicles", "edit"), findCustomers: see.vehicle }}
      />
    </>
  );
}
