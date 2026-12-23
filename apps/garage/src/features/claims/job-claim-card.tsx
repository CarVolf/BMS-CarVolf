import Link from "next/link";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import type { jobClaim } from "@bms-carvolf/core/features/claims/queries";
import { CLAIM_STATUSES } from "@bms-carvolf/core/features/claims/schemas";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

/** The job's insurance claim, on its job card and estimate: the claim, or a way to add one. */
export function JobClaimCard({ jobId, data }: { jobId: string; data: Awaited<ReturnType<typeof jobClaim>> }) {
  if (!data) return null;
  const { claim } = data;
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
