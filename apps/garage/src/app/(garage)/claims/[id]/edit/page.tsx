import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { PageHeader } from "@/components/layout/page-header";
import { ClaimForm } from "@/features/claims/claim-form";
import { claimFormOptions, getClaim } from "@bms-carvolf/core/features/claims/queries";
import { paiseToRupeesInput } from "@bms-carvolf/core/features/payments/schemas";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Edit Claim" };

export default async function EditClaimPage({ params }: PageProps<"/claims/[id]/edit">) {
  await requireModule("claims", "edit");
  const { id } = await params;
  await connection(); // date pickers end at this year
  const data = await getClaim(id);
  if (!data) notFound();
  if (data.locked) redirect(`/claims/${id}`);
  const { claim: c, job } = data;
  return (
    <>
      <PageHeader back={`/claims/${id}`} title={`Edit Claim ${c.number}`} description={`${job.customer.name} · ${job.vehicle.registrationNo}`} />
      <ClaimForm
        claimId={id}
        options={await claimFormOptions(c)}
        billed={data.billed}
        decided={data.decided}
        cancelHref={`/claims/${id}`}
        defaults={{ insurerId: c.insurerId, tpaId: c.tpaId ?? "", kind: c.kind, policyNo: c.policyNo, insurerClaimNo: c.insurerClaimNo ?? "", accidentOn: c.accidentOn, excess: paiseToRupeesInput(c.excess) }}
      />
    </>
  );
}
