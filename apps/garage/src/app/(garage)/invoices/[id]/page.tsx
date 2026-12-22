import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DocumentStyles } from "@/components/documents/document";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { isOverdue, todayIST } from "@bms-carvolf/core/features/invoices/billing";
import { InvoiceHeaderActions } from "@/features/invoices/invoice-actions";
import { InvoiceDocument } from "@/features/invoices/invoice-document";
import { getInvoice, invoicePrintContext, payableInvoicesFor } from "@bms-carvolf/core/features/invoices/queries";
import { INVOICE_KIND_LABELS, invoiceDisplay, invoiceLabel } from "@bms-carvolf/core/features/invoices/schemas";
import { InvoiceStatusBadge } from "@/features/invoices/status-badge";
import { upiQrFor } from "@bms-carvolf/core/features/invoices/upi";
import { PAYMENT_METHODS } from "@bms-carvolf/core/features/payments/service";
import { daysPastDue } from "@bms-carvolf/core/features/payments/periods";
import { can } from "@bms-carvolf/authorization/access";
import { formatDate, formatDateTime, formatINR, formatRelativeDate } from "@bms-carvolf/utils/format";
import { SuperAdminDeleteButton } from "@/features/platform/support/erase-ui";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Invoice" };

type Props = { params: Promise<{ id: string }> };

export default async function InvoicePage({ params }: Props) {
  const ctx = await requireModule("invoices");
  const { id } = await params;
  await connection(); // overdue and relative times depend on today
  const data = await getInvoice(id);
  if (!data) notFound();
  const { invoice: inv } = data;
  const [print, payables] = await Promise.all([invoicePrintContext(inv.branchId), inv.status === "issued" ? payableInvoicesFor(inv.customerId) : Promise.resolve([])]);
  const upi = await upiQrFor(inv, print.upiId, print.issuer.legalName ?? print.issuer.name);
  const label = invoiceLabel(inv);
  const today = todayIST();
  const overdue = isOverdue(inv, today);
  const balance = inv.total - inv.amountPaid;
  const now = new Date();

  return (
    <>
      <DocumentStyles />
      <PageHeader back="/invoices"
        title={label}
        description={`${inv.customerName} · ${INVOICE_KIND_LABELS[inv.kind]}${data.job ? ` · ${data.job.jobNumber}` : " · Counter sale"}`}
        actions={
          <>
          <InvoiceHeaderActions
            invoiceId={inv.id}
            label={label}
            status={inv.status}
            memo={inv.kind === "payment_memo"}
            isJob={!!inv.jobId}
            total={inv.total}
            amountPaid={inv.amountPaid}
            dueDate={inv.dueDate}
            customer={{ id: inv.customerId, name: inv.customerName }}
            payables={payables}
            rebilled={data.rebilled}
            can={{
              edit: can(ctx.access, "invoices", "edit"),
              void: can(ctx.access, "invoices", "delete"),
              pay: can(ctx.access, "payments", "create"),
              payLater: can(ctx.access, "payments", "edit"),
              reissue: can(ctx.access, "invoices", "create"),
            }}
          />
            {ctx.support && <SuperAdminDeleteButton kind="invoice" id={inv.id} number={inv.number} />}
          </>
        }
      />

      {inv.status === "void" && (
        <div role="status" className="mb-4 rounded-xl border border-error/30 bg-error-subtle px-4 py-3 text-sm text-error-text">
          Voided {inv.voidedAt ? formatDateTime(inv.voidedAt) : ""}
          {inv.voidReason ? `: ${inv.voidReason}` : ""}. The number is kept on record.{" "}
          {data.rebilled ? (
            <Link href={`/invoices/${data.rebilled.id}`} className="underline">
              Open {data.rebilled.number ?? "the new draft"}
            </Link>
          ) : inv.jobId ? (
            "Reissue to bill the job again."
          ) : null}
        </div>
      )}
      {inv.status === "draft" && (
        <div role="status" className="mb-4 rounded-xl border border-border bg-muted px-4 py-3 text-sm text-muted-foreground">
          Draft: totals are worked out when you save; the number is assigned when it is issued.
        </div>
      )}

      <div className="grid items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <InvoiceDocument data={data} issuer={print.issuer} terms={inv.terms ?? (print.settings.invoiceTerms || null)} footerLine={print.settings.footerLine || null} upi={upi} />
        </div>

        <div className="grid items-start gap-4 md:grid-cols-2 2xl:grid-cols-1">
          <Card>
            <CardHeader>
              <CardTitle>Payment</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm">
              <div>
                <InvoiceStatusBadge status={invoiceDisplay(inv)} overdue={overdue} payLater={inv.payLater} />
              </div>
              <dl className="flex flex-col gap-2">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Total</dt>
                  <dd className="tabular-nums">{formatINR(inv.total / 100)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Paid</dt>
                  <dd className="tabular-nums">{formatINR(inv.amountPaid / 100)}</dd>
                </div>
                <div className="flex justify-between border-t border-border pt-2 text-sm font-medium">
                  <dt>Balance</dt>
                  <dd className="tabular-nums">{formatINR((inv.status === "issued" ? balance : 0) / 100)}</dd>
                </div>
              </dl>
              {inv.status === "issued" && inv.dueDate && balance > 0 && (
                <p className="text-muted-foreground">
                  Due {formatDate(inv.dueDate)}
                  {overdue ? `, ${daysPastDue(inv.dueDate, today)} days overdue` : ""}
                  {inv.payLater ? ". Vehicle released on Pay Later." : "."}
                </p>
              )}
              {inv.status === "issued" && !upi && balance > 0 && !print.upiId && (
                <p className="text-xs text-muted-foreground">Add a UPI ID to this branch or the main branch to print a Scan to Pay QR code for the balance.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Receipts</CardTitle>
            </CardHeader>
            <CardContent>
              {data.payments.length === 0 ? (
                <p className="text-sm text-muted-foreground">{inv.status === "issued" ? "No payments recorded yet." : "Payments are recorded once the invoice is issued."}</p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {data.payments.map((p) => (
                    <li key={p.id} className="flex items-start justify-between gap-3 text-sm">
                      <div className="min-w-0">
                        <Link href={`/payments/receipts/${p.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                          {p.receiptNumber}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {PAYMENT_METHODS[p.method]}
                          {p.reference ? ` · ${p.reference}` : ""} · {formatDate(p.receivedAt)}
                        </p>
                      </div>
                      <span className="tabular-nums">{formatINR(p.amount / 100)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Kind", INVOICE_KIND_LABELS[inv.kind]],
                  ["GST", inv.kind === "payment_memo" ? "Not charged" : inv.isInterState ? "IGST (inter-state)" : "CGST + SGST"],
                  [
                    "Job ID",
                    data.job && !can(ctx.access, "job_sheets", "view") ? (
                      <span className="font-mono">{data.job.jobNumber}</span>
                    ) : data.job ? (
                      <Link href={`/job-sheets?q=${encodeURIComponent(data.job.jobNumber)}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                        {data.job.jobNumber}
                      </Link>
                    ) : (
                      "Counter sale"
                    ),
                  ],
                  ["Issued", inv.issuedAt ? `${formatDateTime(inv.issuedAt)}${data.issuedByName ? ` by ${data.issuedByName}` : ""}` : null],
                  ["Created", formatDateTime(inv.createdAt)],
                ]}
              />
            </CardContent>
          </Card>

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
