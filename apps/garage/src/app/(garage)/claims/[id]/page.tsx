import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Lock } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { ClaimHeaderActions, ClaimStepButtons, ReinspectButton, SurveyButton } from "@/features/claims/claim-actions";
import { DecisionCard } from "@/features/claims/decision-card";
import { JobStrip } from "@/features/jobs/job-strip";
import { JobTimeline } from "@/features/jobs/job-timeline";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { can } from "@bms-carvolf/authorization/access";
import { getClaim } from "@bms-carvolf/core/features/claims/queries";
import { CLAIM_KINDS, CLAIM_STATUSES, isOpenClaim } from "@bms-carvolf/core/features/claims/schemas";
import { estimateLabel } from "@bms-carvolf/core/features/estimates/schemas";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Insurance Claim" };

export default async function ClaimPage({ params }: PageProps<"/claims/[id]">) {
  const ctx = await requireModule("claims");
  const { id } = await params;
  const data = await getClaim(id);
  if (!data) notFound();
  const { claim: c, job, estimate, jobCard, locked } = data;
  const status = CLAIM_STATUSES[c.status];
  const canEdit = can(ctx.access, "claims", "edit") && !locked;
  const canRemove = can(ctx.access, "claims", "delete") && !locked && !data.decided && !data.billed;
  const seesEstimates = can(ctx.access, "estimates");
  const surveyed = Boolean(c.surveyOn || c.surveyorName || c.surveyorPhone || c.surveyNotes);
  const wrap = (text: string) => <span className="break-words whitespace-pre-line">{text}</span>;
  return (
    <>
      <PageHeader
        back="/claims"
        title={c.number}
        description={
          <>
            <StatusBadge tone={status.tone}>{status.label}</StatusBadge> <span>{data.insurerName}</span>
          </>
        }
        actions={canEdit || canRemove ? <ClaimHeaderActions id={id} number={c.number} jobNumber={job.jobNumber} canEdit={canEdit} canRemove={canRemove} /> : undefined}
      />
      <div className="mb-4 flex flex-col gap-4">
        <JobStrip job={job} open={{ vehicle: can(ctx.access, "vehicles"), customer: can(ctx.access, "customers") }} />
        {locked && (
          <p className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            <Lock className="size-4 shrink-0" aria-hidden />
            {locked}
          </p>
        )}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Insurance</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                items={[
                  ["Insurer", wrap(data.insurerName)],
                  ["TPA", data.tpaName && wrap(data.tpaName)],
                  ["Claim Type", CLAIM_KINDS[c.kind]],
                  ["Policy Number", <span key="p" className="font-mono">{c.policyNo}</span>],
                  ["Insurer's Claim No.", c.insurerClaimNo && <span className="font-mono">{c.insurerClaimNo}</span>],
                  ["Accident Date", formatDate(c.accidentOn)],
                  ["Compulsory Excess", <span key="x" className="tabular-nums">{formatINR(c.excess / 100)}</span>],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Survey</CardTitle>
              {canEdit && (
                <CardAction>
                  <SurveyButton
                    id={id}
                    number={c.number}
                    recorded={surveyed}
                    defaults={{ surveyorName: c.surveyorName ?? "", surveyorPhone: formatMobile(c.surveyorPhone), surveyOn: c.surveyOn ?? "", surveyNotes: c.surveyNotes ?? "" }}
                  />
                </CardAction>
              )}
            </CardHeader>
            <CardContent>
              {surveyed ? (
                <div className="flex flex-col gap-4">
                  <DetailList
                    items={[
                      ["Survey Date", c.surveyOn && formatDate(c.surveyOn)],
                      ["Surveyor", c.surveyorName],
                      ["Surveyor's Phone", c.surveyorPhone && <a href={`tel:${c.surveyorPhone}`} className="tabular-nums hover:underline">{formatMobile(c.surveyorPhone)}</a>],
                    ]}
                  />
                  {c.surveyNotes && <DetailList columns={1} items={[["Notes", wrap(c.surveyNotes)]]} />}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No survey recorded yet.</p>
              )}
            </CardContent>
          </Card>
          <DecisionCard data={data} canEdit={canEdit} />
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <JobTimeline events={data.timeline} />
            </CardContent>
          </Card>
        </div>

        {/* The status comes first on a phone: it is what people open the claim to change. */}
        <div className="flex flex-col gap-4 max-lg:order-first">
          <Card>
            <CardHeader>
              <CardTitle>Status</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div>
                <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
              </div>
              {canEdit && isOpenClaim(c.status) && (
                <>
                  <ClaimStepButtons id={id} status={c.status} hasEstimate={Boolean(estimate?.hasLines)} />
                  {!estimate?.hasLines && c.status !== "estimate_sent" && <p className="text-sm text-muted-foreground">Estimate Sent needs an estimate for {job.jobNumber}.</p>}
                </>
              )}
              {canEdit && (c.status === "approved" || c.status === "partly_approved") && <ReinspectButton id={id} />}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Job</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <DetailList
                columns={1}
                items={[
                  [
                    "Estimate",
                    estimate ? (
                      seesEstimates ? (
                        <Link key="e" href={`/estimates/${estimate.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                          {estimateLabel(estimate.number, estimate.version)}
                        </Link>
                      ) : (
                        <span key="e" className="font-mono">{estimateLabel(estimate.number, estimate.version)}</span>
                      )
                    ) : (
                      "Not made yet"
                    ),
                  ],
                  [
                    "Job Card",
                    jobCard ? (
                      can(ctx.access, "job_sheets") ? (
                        <Link key="j" href={`/job-sheets/${jobCard.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                          {jobCard.number}
                        </Link>
                      ) : (
                        <span key="j" className="font-mono">{jobCard.number}</span>
                      )
                    ) : (
                      c.kind === "cashless" && isOpenClaim(c.status) ? "Opens after the insurer decides and the customer approves" : "Opens when the customer approves the estimate"
                    ),
                  ],
                  ["Complaint", job.complaint && wrap(job.complaint)],
                  ["Branch", data.branch.name],
                  ["Opened", `${formatDate(c.createdAt)}${data.openedBy ? ` by ${data.openedBy}` : ""}`],
                ]}
              />
              {!estimate && !locked && can(ctx.access, "estimates", "create") && (
                <Button variant="outline" asChild>
                  <Link href={`/estimates/new?job=${job.id}`}>Create Estimate</Link>
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
