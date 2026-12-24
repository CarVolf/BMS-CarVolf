import { CircleCheck } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { StatCard } from "@/components/layout/stat-card";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { billState } from "@bms-carvolf/core/config/status";
import { can } from "@bms-carvolf/authorization/access";
import { formatDateTime, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import type { GarageContext } from "@bms-carvolf/core/server/auth/session";
import { AwaitingPaymentAction } from "./awaiting-payment-action";
import { listAwaitingPayment, type AwaitingPaymentRow } from "@bms-carvolf/core/features/payments/queries";

function billOf(inv: AwaitingPaymentRow["invoice"]) {
  if (!inv || inv.status === "draft") return billState.not_issued;
  return inv.amountPaid > 0 ? billState.partial : billState.unpaid;
}

/**
 * Completed vehicles held until their bill is cleared (issued and paid in full, or Pay Later).
 * Once it is, the vehicle leaves this list and appears in Ready to Deliver.
 */
export async function AwaitingPayment({ ctx }: { ctx: GarageContext }) {
  const rows = await listAwaitingPayment();
  const due = rows.reduce((sum, r) => sum + (r.invoice ? r.invoice.total - r.invoice.amountPaid : 0), 0);
  const notIssued = rows.filter((r) => !r.invoice || r.invoice.status === "draft").length;
  const partlyPaid = rows.filter((r) => r.invoice && r.invoice.status !== "draft" && r.invoice.amountPaid > 0).length;
  const rights = {
    issueInvoice: can(ctx.access, "invoices", "edit") && can(ctx.access, "delivery", "view"),
    recordPayment: can(ctx.access, "payments", "create"),
    payLater: can(ctx.access, "payments", "edit"),
    // Same rights as Reopen on Ready to Deliver.
    reopen: can(ctx.access, "job_sheets", "settings") && can(ctx.access, "delivery", "view"),
  };

  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Vehicles Held" value={formatNumber(rows.length)} hint="Completed, waiting for payment" />
        <StatCard label="Amount Due" value={formatINR(due / 100)} hint="On these vehicles, incl. GST" />
        <StatCard label="Invoices Not Issued" value={formatNumber(notIssued)} hint="Issue them to take payment" />
        <StatCard label="Partly Paid" value={formatNumber(partlyPaid)} hint="Collect the balance to release them" />
      </div>
      <Card className="gap-0 pb-0">
        <CardHeader className="pb-3">
          <CardTitle>Awaiting Payment</CardTitle>
          <p className="text-sm text-muted-foreground">A vehicle moves to Ready to Deliver once its invoice is paid in full or allowed Pay Later.</p>
        </CardHeader>
        {rows.length === 0 ? (
          <EmptyState icon={CircleCheck} title="No vehicles waiting for payment" description="Completed Job Cards appear here until their bill is paid." />
        ) : (
          <Table label="Vehicles awaiting payment">
            <TableHeader>
              <TableRow>
                <TableHead>Job ID</TableHead>
                <TableHead>Customer & Vehicle</TableHead>
                <TableHead>Job Card</TableHead>
                <TableHead>Completed</TableHead>
                <TableHead>Bill</TableHead>
                <TableHead className="text-right">Balance</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">Action</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const tag = billOf(r.invoice);
                return (
                  <TableRow key={r.jobId}>
                    <TableCell className="font-mono whitespace-nowrap">{r.jobNumber}</TableCell>
                    <TableCell>
                      {r.customerName}
                      <div className="text-xs text-muted-foreground">
                        {r.vehicle} · <span className="font-mono">{r.registrationNo}</span>
                      </div>
                    </TableCell>
                    <TableCell className="font-mono whitespace-nowrap">{r.woNumber ?? "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.completedAt ? formatDateTime(r.completedAt) : "—"}</TableCell>
                    <TableCell>
                      <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.invoice ? formatINR((r.invoice.total - r.invoice.amountPaid) / 100) : "—"}</TableCell>
                    <TableCell className="text-right">
                      <AwaitingPaymentAction row={r} can={rights} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

