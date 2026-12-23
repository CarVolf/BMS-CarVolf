import Link from "next/link";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import type { jobClaim } from "@bms-carvolf/core/features/claims/queries";
import { CLAIM_STATUSES, decisionTotals, type DecidableLine } from "@bms-carvolf/core/features/claims/schemas";
import { formatINR } from "@bms-carvolf/utils/format";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

/**
 * The job's insurance claim, on its job card and estimate: the claim, or a way to add one. With the
 * estimate's `lines`, also what the insurer pays for and what is left for the customer.
 */
export function JobClaimCard({ jobId, data, lines }: { jobId: string; data: Awaited<ReturnType<typeof jobClaim>>; lines?: DecidableLine[] }) {
  if (!data) return null;
  const { claim } = data;
  const totals = claim?.decidedLines.length && lines ? decisionTotals(lines, claim.decidedLines) : null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Insurance Claim</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-2 text-sm">
        {claim ? (
          <>
            <StatusBadge tone={CLAIM_STATUSES[claim.status].tone}>{CLAIM_STATUSES[claim.status].label}</StatusBadge>
            <p>
              <Link href={`/claims/${claim.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                {claim.number}
              </Link>{" "}
              · {claim.insurerName}
            </p>
            {totals && (
              <dl className="flex w-full flex-col gap-2 border-t border-border pt-2">
                {(
                  [
                    ["Insurer approved", totals.approved],
                    ["Not approved", totals.notApproved],
                    ["Compulsory excess", claim.excess],
                  ] as const
                ).map(([label, paise]) => (
                  <div key={label} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="tabular-nums">{formatINR(paise / 100)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {totals && (
              <p className="text-xs text-muted-foreground">
                {claim.kind === "cashless" ? "Before GST. The customer pays what isn't approved and the excess." : "Before GST. The customer pays the full bill and claims this back."}
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-muted-foreground">No claim on this job. The customer pays for all of it.</p>
            <Button size="sm" variant="outline" asChild>
              <Link href={`/claims/new?job=${jobId}`}>Add Claim</Link>
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
