import Link from "next/link";
import { DetailList } from "@/components/layout/detail-list";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { bodyWork } from "@bms-carvolf/core/config/body-panels";
import type { ClaimDetail } from "@bms-carvolf/core/features/claims/queries";
import { standingApproval } from "@bms-carvolf/core/features/claims/schemas";
import { formatDateTime, formatINR } from "@bms-carvolf/utils/format";

/** What the insurer approved, against the estimate as it is now, or what recording it is waiting for. */
export function DecisionCard({ data, canEdit }: { data: ClaimDetail; canEdit: boolean }) {
  const { claim, lines, decidedLines, totals, decided } = data;
  const waiting = totals.waiting.length;
  return (
    <Card className="min-w-0 gap-0 pb-0">
      <CardHeader className="pb-4">
        <CardTitle>Insurer&apos;s Decision</CardTitle>
        {canEdit && data.canDecide && (
          <CardAction>
            <Button size="sm" variant={decided && waiting === 0 ? "outline" : "default"} asChild>
              <Link href={`/claims/${claim.id}/decision`}>{decided ? "Update Decision" : "Record Decision"}</Link>
            </Button>
          </CardAction>
        )}
      </CardHeader>
      {!decided ? (
        <CardContent className="pb-5">
          <p className="text-sm text-muted-foreground">
            Not decided yet. {data.waitsFor}
            {claim.kind === "cashless" && " No job card opens until it is recorded."}
          </p>
        </CardContent>
      ) : (
        <>
          <CardContent className="flex flex-col gap-3 pb-4">
            <DetailList
              columns={3}
              items={[
                ["Approved, before GST", <span key="a" className="tabular-nums">{formatINR(totals.approved / 100)}</span>],
                ["Not Approved", <span key="n" className="tabular-nums">{formatINR(totals.notApproved / 100)}</span>],
                ["Recorded", claim.decidedAt && `${formatDateTime(claim.decidedAt)}${data.decidedByName ? ` by ${data.decidedByName}` : ""}`],
              ]}
            />
            {waiting > 0 && (
              <p role="status" className="text-sm text-warning-text">
                {waiting === 1 ? "1 line is" : `${waiting} lines are`} new or changed since the insurer decided. The customer pays for {waiting === 1 ? "it" : "them"} until the insurer approves.
                {data.waitsFor && ` ${data.waitsFor}`}
              </p>
            )}
          </CardContent>
          <Table label="Approved by line">
            <TableHeader>
              <TableRow className="border-t">
                <TableHead>Line</TableHead>
                <TableHead className="text-right">Before GST</TableHead>
                <TableHead className="text-right">Approved</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => {
                const approved = standingApproval(l, decidedLines);
                const note = approved !== null && decidedLines.find((d) => d.lineRef === l.lineRef)?.note;
                return (
                  <TableRow key={l.id}>
                    <TableCell className="whitespace-normal">
                      <div className="text-sm font-medium">{l.description}</div>
                      {bodyWork(l) && <div className="text-xs text-muted-foreground">{bodyWork(l)}</div>}
                      {note && <div className="text-xs text-muted-foreground">{note}</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{formatINR(l.taxableAmount / 100)}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{approved === null ? <span className="text-warning-text">Not decided</span> : formatINR(approved / 100)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </>
      )}
    </Card>
  );
}
