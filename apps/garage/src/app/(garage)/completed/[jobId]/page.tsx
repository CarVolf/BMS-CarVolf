import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { RotateCcw } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { estimateStatus, inspectionStatus, invoiceStatus, warrantyTag, workOrderStatus } from "@bms-carvolf/core/config/status";
import { LatePaymentButton } from "@/features/completed/late-payment-button";
import { getCompletedJob, type CompletedJobDetail } from "@bms-carvolf/core/features/completed/queries";
import { isOverdue } from "@bms-carvolf/core/features/invoices/billing";
import { JobStrip } from "@/features/jobs/job-strip";
import { JobTimeline } from "@/features/jobs/job-timeline";
import { PAYMENT_METHOD_OPTIONS } from "@bms-carvolf/core/features/payments/schemas";
import { can } from "@bms-carvolf/authorization/access";
import { formatDate, formatDateTime, formatINR } from "@bms-carvolf/utils/format";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Completed Job" };

const money = (paise: number) => formatINR(paise / 100);

type Line = CompletedJobDetail["lines"][number];
type Doc = { key: string; kind: string; number: string; meta: React.ReactNode; view: string | null; print: string | null };

function LineTable({ lines, empty, parts }: { lines: Line[]; empty: string; parts?: boolean }) {
  if (lines.length === 0) return <p className="px-4 pb-4 text-sm text-muted-foreground">{empty}</p>;
  return (
    <Table label={parts ? "Parts" : "Services and labour"}>
      <TableHeader>
        <TableRow className="border-t">
          <TableHead>{parts ? "Part" : "Service"}</TableHead>
          <TableHead className="text-right">Qty</TableHead>
          <TableHead className="text-right">Rate</TableHead>
          <TableHead className="text-right">Amount</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((l) => (
          <TableRow key={l.id}>
            <TableCell>
              <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                {l.description}
                {l.underWarranty && <StatusBadge tone={warrantyTag.color}>{warrantyTag.label}</StatusBadge>}
              </div>
              {l.partNumber && <div className="font-mono text-xs whitespace-nowrap text-muted-foreground">{l.partNumber}</div>}
            </TableCell>
            <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(l.quantity, l.unit)}</TableCell>
            <TableCell className="text-right tabular-nums whitespace-nowrap">{money(l.unitPrice)}</TableCell>
            <TableCell className="text-right tabular-nums whitespace-nowrap">{money(l.total)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default async function CompletedJobPage({ params }: { params: Promise<{ jobId: string }> }) {
  const ctx = await requireModule("completed");
  const { jobId } = await params;
  await connection(); // overdue is relative to today
  const data = await getCompletedJob(ctx.garage.id, ctx.branches.map((b) => b.id), jobId);
  if (!data) notFound();
  const { job, totals } = data;
  const a = ctx.access;

  const docs: Doc[] = [
    ...data.inspections.map((i) => ({
      key: i.id,
      kind: "Inspection",
      number: i.number,
      meta: <StatusBadge tone={inspectionStatus[i.status].color}>{inspectionStatus[i.status].label}</StatusBadge>,
      view: can(a, "inspections") ? `/inspections/${i.id}` : null,
      print: can(a, "inspections") ? `/inspections/${i.id}/print` : null,
    })),
    ...data.estimates.map((e) => ({
      key: e.id,
      kind: e.version > 1 ? `Estimate (v${e.version})` : "Estimate",
      number: e.number,
      meta: (
        <span className="flex items-center gap-2">
          <StatusBadge tone={estimateStatus[e.status].color}>{estimateStatus[e.status].label}</StatusBadge>
          <span className="tabular-nums">{money(e.total)}</span>
        </span>
      ),
      view: can(a, "estimates") ? `/estimates/${e.id}` : null,
      print: can(a, "estimates") ? `/estimates/${e.id}/print` : null,
    })),
    ...data.sheets.map((s) => ({
      key: s.id,
      kind: "Job Card",
      number: s.number,
      meta: <StatusBadge tone={workOrderStatus[s.status].color}>{workOrderStatus[s.status].label}</StatusBadge>,
      view: can(a, "job_sheets") ? `/job-sheets/${s.id}` : null,
      print: can(a, "job_sheets") ? `/job-sheets/${s.id}/print` : null,
    })),
    ...data.invoices.map((i) => {
      const tag = i.status === "void" ? null : invoiceStatus[isOverdue(i) ? "overdue" : i.paymentStatus];
      return {
        key: i.id,
        kind: i.kind === "payment_memo" ? "Payment Memo" : "Tax Invoice",
        number: i.number ?? "—",
        meta: (
          <span className="flex items-center gap-2">
            {tag ? <StatusBadge tone={tag.color}>{tag.label}</StatusBadge> : <span className="text-muted-foreground">Void</span>}
            <span className="tabular-nums">{money(i.total)}</span>
          </span>
        ),
        view: can(a, "invoices") ? `/invoices/${i.id}` : null,
        print: can(a, "invoices") ? `/invoices/${i.id}/print` : null,
      };
    }),
    ...(data.delivery?.gatePass
      ? [
          {
            key: "gate-pass",
            kind: "Gate Pass",
            number: data.delivery.gatePass,
            meta: data.delivery.deliveredAt ? <span>Delivered {formatDateTime(data.delivery.deliveredAt)}</span> : null,
            view: null,
            print: can(a, "delivery") ? `/delivery/${job.id}/gate-pass` : null,
          },
        ]
      : []),
  ];

  const parts = data.lines.filter((l) => l.kind === "part");
  const services = data.lines.filter((l) => l.kind !== "part");
  const canPay = can(a, "payments", "create") && totals.balance > 0 && data.payable.length > 0;
  const canCheckIn = can(a, "check_in", "create");
  const methodLabel = (m: string) => PAYMENT_METHOD_OPTIONS.find((o) => o.value === m)?.label ?? m;

  return (
    <>
      <PageHeader back="/completed"
        title={job.jobNumber}
        description={`Delivered${data.delivery?.deliveredAt ? ` ${formatDate(data.delivery.deliveredAt)}` : ""} · ${job.customer.name}`}
        actions={
          <>
            {canCheckIn && (
              <Button variant="outline" asChild><Link href={`/check-in?vehicle=${job.vehicle.id}`}><RotateCcw />Check In Again</Link></Button>
            )}
            {canPay && <LatePaymentButton customerId={job.customer.id} customerName={job.customer.name} invoices={data.payable} canPayLater={can(a, "payments", "edit")} />}
          </>
        }
      />

      <div className="mb-4">
        <JobStrip job={job} />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle>Services and Labour</CardTitle>
            </CardHeader>
            <LineTable lines={services} empty="No services on the job card." />
          </Card>

          <Card className="gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle>Parts</CardTitle>
            </CardHeader>
            <LineTable lines={parts} parts empty="No parts used." />
          </Card>

          <Card className="gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle>Documents</CardTitle>
            </CardHeader>
            {docs.length === 0 ? (
              <p className="px-4 pb-4 text-sm text-muted-foreground">No documents on this visit.</p>
            ) : (
              <ul>
                {docs.map((d) => (
                  <li key={d.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-4 py-3">
                    <div className="min-w-40 flex-1">
                      <p className="text-xs text-muted-foreground">{d.kind}</p>
                      {d.view ? (
                        <Link href={d.view} {...NEW_TAB} className="font-mono text-sm font-medium hover:underline">
                          {d.number}
                        </Link>
                      ) : (
                        <p className="font-mono text-sm font-medium">{d.number}</p>
                      )}
                    </div>
                    <div className="text-sm">{d.meta}</div>
                    {d.print && (
                      <Button variant="ghost" size="sm" asChild><Link href={d.print} {...NEW_TAB}>Print</Link></Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle>Payments Received</CardTitle>
            </CardHeader>
            {data.payments.length === 0 ? (
              <p className="px-4 pb-4 text-sm text-muted-foreground">No payments recorded against this job&apos;s invoices.</p>
            ) : (
              <Table label="Payments received">
                <TableHeader>
                  <TableRow className="border-t">
                    <TableHead>Receipt</TableHead>
                    <TableHead>Received</TableHead>
                    <TableHead>Method</TableHead>
                    <TableHead>Invoice</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.payments.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-mono whitespace-nowrap">
                        {p.receiptNumber}
                        {p.status !== "received" && <span className="ml-2 font-sans text-xs text-destructive">{p.status === "bounced" ? "Bounced" : "Refunded"}</span>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(p.receivedAt)}</TableCell>
                      <TableCell>
                        {methodLabel(p.method)}
                        {p.reference && <div className="font-mono text-xs text-muted-foreground">{p.reference}</div>}
                      </TableCell>
                      <TableCell className="font-mono whitespace-nowrap">{p.invoiceNumber ?? "—"}</TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">{money(p.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Bill</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Invoiced</dt>
                <dd className="text-right tabular-nums">{money(totals.total)}</dd>
                <dt className="text-muted-foreground">Paid</dt>
                <dd className="text-right tabular-nums">{money(totals.paid)}</dd>
                <dt className="border-t border-border pt-2 text-sm font-medium text-foreground">Balance Due</dt>
                <dd className="border-t border-border pt-2 text-right text-sm font-medium tabular-nums">{money(totals.balance)}</dd>
              </dl>
              {data.invoices.every((i) => i.status !== "issued") && <p className="mt-3 text-sm text-muted-foreground">No invoice was issued for this visit.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <JobTimeline events={data.timeline} />
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
