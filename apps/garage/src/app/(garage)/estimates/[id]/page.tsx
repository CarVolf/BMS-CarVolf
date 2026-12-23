import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { RWR_REASONS } from "@bms-carvolf/core/config/checklists";
import { CLOSED_STAGES } from "@bms-carvolf/core/features/jobs/service";
import { JobClaimCard } from "@/features/claims/job-claim-card";
import { jobClaim } from "@bms-carvolf/core/features/claims/queries";
import { insurerHold } from "@bms-carvolf/core/features/claims/hold";
import { db } from "@bms-carvolf/core/server/db";
import { JobStrip } from "@/features/jobs/job-strip";
import { EstimateDecisionButtons, EstimateHeaderActions } from "@/features/estimates/estimate-actions";
import { EstimateLines } from "@/features/estimates/estimate-lines";
import { getEstimate, issuerGstin } from "@bms-carvolf/core/features/estimates/queries";
import { bucketsOf, displayStatus, estimateLabel, isInterState, savedTotals } from "@bms-carvolf/core/features/estimates/schemas";
import { EstimateStatusBadge } from "@/features/estimates/status-badge";
import { getDocumentSettings } from "@bms-carvolf/core/features/settings/settings-store";
import { can } from "@bms-carvolf/authorization/access";
import { formatDate, formatDateTime, formatINR, formatRelativeDate } from "@bms-carvolf/utils/format";
import { SuperAdminDeleteButton } from "@/features/platform/support/erase-ui";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Estimate" };

type Props = { params: Promise<{ id: string }> };

export default async function EstimatePage({ params }: Props) {
  const ctx = await requireModule("estimates");
  const { id } = await params;
  await connection(); // validity and relative times depend on today
  const data = await getEstimate(id);
  if (!data) notFound();
  const { estimate: e, job, lines, versions, workOrder } = data;
  const [gstin, settings, claim] = await Promise.all([issuerGstin(job.branchId), getDocumentSettings(ctx.garage.id), jobClaim(ctx, job.id)]);
  const hold = !workOrder && job.productKey === "body_shop" ? await insurerHold(db, ctx.garage.id, job.id) : null;
  const decided = e.isCurrent && claim?.claim?.decidedLines.length ? claim.claim.decidedLines : null;
  const now = new Date();
  const status = displayStatus(e, now);
  const label = estimateLabel(e.number, e.version);
  const interState = isInterState(job.customer.gstin, gstin);
  const totals = savedTotals(lines, interState);
  const buckets = bucketsOf(lines);
  const jobOpen = !CLOSED_STAGES.includes(job.stage);
  const canEdit = can(ctx.access, "estimates", "edit");
  const current = versions.find((v) => v.isCurrent);

  const row = (labelText: string, paise: number, strong = false) => (
    <div className={strong ? "flex justify-between border-t border-border pt-2 text-sm font-medium" : "flex justify-between"}>
      <dt className={strong ? undefined : "text-muted-foreground"}>{labelText}</dt>
      <dd className="tabular-nums">{formatINR(paise / 100)}</dd>
    </div>
  );

  return (
    <>
      <PageHeader back="/estimates"
        title={label}
        description={`${job.customer.name} · ${job.vehicle.make} ${job.vehicle.model} · created ${formatDate(e.createdAt)}`}
        actions={
          <>
          <EstimateHeaderActions
            estimateId={e.id}
            label={label}
            status={status}
            isCurrent={e.isCurrent}
            jobOpen={jobOpen}
            canEdit={canEdit}
            validityDays={settings.estimateValidityDays}
          />
            {ctx.support && <SuperAdminDeleteButton kind="estimate" id={e.id} number={e.number} />}
          </>
        }
      />

      {!e.isCurrent && current && (
        <div role="status" className="mb-4 rounded-xl border border-warning/30 bg-warning-subtle px-4 py-3 text-sm text-warning-text">
          You&apos;re viewing version {e.version}, kept for the record.{" "}
          <Link href={`/estimates/${current.id}`} className="underline">
            Open the current version ({estimateLabel(e.number, current.version)})
          </Link>
        </div>
      )}

      <div className="mb-4">
        <JobStrip job={job} />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="gap-0 py-0">
            <EstimateLines lines={lines} withGst={e.withGst} decided={decided} />
            <div className="flex justify-end border-t border-border p-4">
              <dl className="flex w-full max-w-xs flex-col gap-2 text-sm">
                {row("Labour", buckets.labour)}
                {row("Parts", buckets.parts)}
                {buckets.other > 0 && row("Other", buckets.other)}
                {totals.discount > 0 && row("Discount", -totals.discount)}
                {e.withGst &&
                  (interState ? (
                    row("IGST", totals.igst)
                  ) : (
                    <>
                      {row("CGST", totals.cgst)}
                      {row("SGST", totals.sgst)}
                    </>
                  ))}
                {totals.roundOff !== 0 && row("Round Off", totals.roundOff)}
                {row("Grand Total", totals.total, true)}
                {!e.withGst && <p className="text-xs text-muted-foreground">Estimate without GST.</p>}
              </dl>
            </div>
          </Card>
          {e.notes && (
            <Card>
              <CardHeader>
                <CardTitle>Notes</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm whitespace-pre-line text-muted-foreground">{e.notes}</p>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Customer Decision</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm">
              <div>
                <EstimateStatusBadge status={status} />
              </div>
              {!e.isCurrent ? (
                <p className="text-muted-foreground">Superseded by a later version.</p>
              ) : status === "draft" ? (
                <p className="text-muted-foreground">Send the estimate before recording the customer&apos;s decision.</p>
              ) : status === "sent" ? (
                <p className="text-muted-foreground">Waiting for the customer. Valid until {formatDate(e.validUntil!)}.</p>
              ) : status === "expired" ? (
                <p className="text-muted-foreground">Expired on {formatDate(e.validUntil!)}. Revise it to confirm prices and send it again, or record a rejection.</p>
              ) : status === "approved" ? (
                <p className="text-muted-foreground">Approved {e.decidedAt ? `on ${formatDateTime(e.decidedAt)}` : ""}.</p>
              ) : (
                <p className="text-muted-foreground">
                  Rejected {e.decidedAt ? `on ${formatDateTime(e.decidedAt)}` : ""}
                  {e.rejectionReason ? `: ${RWR_REASONS[e.rejectionReason].toLowerCase()}` : ""}.
                  {job.stage === "rwr" ? " The vehicle was returned without repair." : ""}
                </p>
              )}
              {e.isCurrent && jobOpen && canEdit && (status === "sent" || status === "expired") && (
                <EstimateDecisionButtons estimateId={e.id} label={label} jobNumber={job.jobNumber} workOrderNumber={workOrder?.number ?? null} expired={status === "expired"} hold={hold} />
              )}
              {workOrder && (
                <p>
                  Job card{" "}
                  <Link href={`/job-sheets/${workOrder.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                    {workOrder.number}
                  </Link>
                </p>
              )}
            </CardContent>
          </Card>

          <JobClaimCard jobId={job.id} data={claim} lines={e.isCurrent ? lines : undefined} />

          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Prepared By", data.preparedByName],
                  ["Created", formatDateTime(e.createdAt)],
                  ["Sent", e.sentAt ? formatDateTime(e.sentAt) : null],
                  ["Valid Until", e.validUntil ? formatDate(e.validUntil) : null],
                  ["GST", e.withGst ? (interState ? "IGST (inter-state)" : "CGST + SGST") : "Without GST"],
                ]}
              />
            </CardContent>
          </Card>

          {versions.length > 1 && (
            <Card>
              <CardHeader>
                <CardTitle>Versions</CardTitle>
              </CardHeader>
              <CardContent>
                <ol className="flex flex-col gap-3">
                  {versions.map((v) => (
                    <li key={v.id} className="flex items-center justify-between gap-3 text-sm">
                      <div className="min-w-0">
                        {v.id === e.id ? (
                          <span className="text-sm font-medium">Version {v.version} (viewing)</span>
                        ) : (
                          <Link href={`/estimates/${v.id}`} className="text-primary hover:underline">
                            Version {v.version}
                          </Link>
                        )}
                        <p className="text-xs text-muted-foreground">
                          {formatDate(v.createdAt)} · {formatINR(v.total / 100)}
                        </p>
                      </div>
                      <EstimateStatusBadge status={displayStatus(v, now)} />
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              {data.activity.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing yet.</p>
              ) : (
                <ol className="flex flex-col gap-3">
                  {data.activity.map((a) => (
                    <li key={a.id} className="text-sm">
                      <p className="text-foreground">{a.summary}</p>
                      <p className="text-xs text-muted-foreground">
                        {a.actor} · {formatRelativeDate(a.at, now)}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
