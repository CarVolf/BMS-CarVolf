import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { asc, isNull } from "drizzle-orm";
import { IndianRupee } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { QueryTabs } from "@/components/layout/query-tabs";
import { StatCard } from "@/components/layout/stat-card";
import { TabsRow } from "@/components/layout/tabs-row";
import { PaymentsTabs } from "@/features/platform/payments/payments-tabs";
import { PaymentActions, RequestPaymentButton } from "@/features/platform/payments/payments-ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { platformPaymentStatus } from "@bms-carvolf/core/config/status";
import { garageAppUrl } from "@bms-carvolf/core/env";
import { acceptsPayments, listPayments, paymentTotals } from "@bms-carvolf/core/features/platform/payments/queries";
import { parsePaymentStatus, PAYER_TYPE_LABELS, PAYMENT_METHOD_LABELS, PAYMENT_STATUSES, type PlatformPaymentMethod, type ReceivingAccount } from "@bms-carvolf/core/features/platform/payments/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { db } from "@bms-carvolf/core/server/db";
import { garage } from "@bms-carvolf/database/schema";
import { formatDateTime, formatINR, formatNumber } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Payments" };

const inr = (paise: number) => formatINR(paise / 100);

/** "carvolf@hdfcbank" or "HDFC Bank •••• 1234": the account the payer was shown. */
function paidToLabel(method: string | null, paidTo: Record<string, unknown> | null): string | null {
  const a = paidTo as ReceivingAccount | null;
  if (!a) return null;
  return (method === "upi" ? a.upiId : [a.bankName, a.accountNumber].filter(Boolean).join(" ")) || null;
}

/** Money paid to CarVolf: check each reference against the bank statement, then confirm it. Super Admins only. */
export default async function PaymentsPage({ searchParams }: PageProps<"/admin/payments">) {
  const ctx = await requirePlatform();
  if (ctx.platform.role !== "super_admin") redirect("/admin");
  await connection();
  const sp = await searchParams;
  const status = parsePaymentStatus(sp.status);
  const { q, page, size } = parseListParams(sp);
  const [accepting, totals, { rows, total }, garages] = await Promise.all([
    acceptsPayments(),
    paymentTotals(),
    listPayments(status, q, page, size),
    db.select({ id: garage.id, name: garage.name, code: garage.code }).from(garage).where(isNull(garage.deletedAt)).orderBy(asc(garage.name)),
  ]);

  // The tab already says To Confirm or Not Paid Yet, so those lists leave out the columns that would
  // repeat it: the row's buttons then fit without scrolling.
  const showReference = status !== "awaiting";
  const showStatus = status !== "awaiting" && status !== "submitted";

  return (
    <>
      <PageHeader title="Payments" description="Money garages, customers and others pay CarVolf." />
      <PaymentsTabs
        actions={accepting ? <RequestPaymentButton garages={garages.map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} /> : undefined}
      />
      {!accepting && (
        <p role="status" className="mb-4 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">
          Nobody can pay CarVolf yet.{" "}
          <Link href="/admin/payments/receiving-account" className="font-medium underline">
            Add a UPI ID or bank account
          </Link>{" "}
          to start.
        </p>
      )}
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="To Confirm" value={totals.counts.submitted} hint={totals.counts.submitted ? inr(totals.toConfirm) : undefined} />
        <StatCard label="Confirmed This Month" value={inr(totals.confirmedThisMonth)} />
        <StatCard label="Not Paid Yet" value={totals.counts.awaiting} hint={totals.counts.awaiting ? inr(totals.notPaidYet) : undefined} />
        <StatCard label="Total Confirmed" value={inr(totals.confirmed)} hint={`${formatNumber(totals.counts.confirmed)} ${totals.counts.confirmed === 1 ? "payment" : "payments"}`} />
      </div>
      <TabsRow filters={<TableToolbar inline placeholder="Search payer, reference or code" />}>
        <QueryTabs
          param="status"
          label="Payment status"
          value={status}
          tabs={[...PAYMENT_STATUSES.map((s) => ({ value: s, label: platformPaymentStatus[s].label, count: totals.counts[s] })), { value: "all", label: "All" }]}
          className="mb-0"
        />
      </TabsRow>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {rows.length === 0 ? (
          <EmptyState
            icon={IndianRupee}
            title={q ? "No payments match this search" : status === "submitted" ? "No payments to confirm" : "No payments here"}
            description={q ? "Clear the search or pick another status." : status === "submitted" ? "A payment appears here when the payer enters its reference number." : undefined}
            action={q ? <ClearFiltersButton keep={["status"]} /> : undefined}
          />
        ) : (
          <Table label="Payments">
            <TableHeader>
              <TableRow>
                <TableHead>Payer</TableHead>
                <TableHead>Payment For</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                {showReference && <TableHead>Reference</TableHead>}
                {showStatus && <TableHead>Status</TableHead>}
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const tag = platformPaymentStatus[r.status];
                const paidTo = paidToLabel(r.method, r.paidTo);
                return (
                  <TableRow key={r.id}>
                    <TableCell>
                      {r.garageId ? (
                        <Link href={`/admin/garages/${r.garageId}`} {...NEW_TAB} className="hover:text-primary">
                          {r.payerName}
                        </Link>
                      ) : (
                        r.payerName
                      )}
                      <span className="block text-xs text-muted-foreground">{[PAYER_TYPE_LABELS[r.payerType], r.garageCode, formatMobile(r.payerPhone)].filter(Boolean).join(" · ")}</span>
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {r.description}
                      <span className="block font-mono text-xs text-muted-foreground">{r.code}</span>
                      {!showStatus && <span className="block text-xs text-muted-foreground">{formatDateTime(r.submittedAt ?? r.createdAt)}</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{inr(r.amount)}</TableCell>
                    {showReference && (
                      <TableCell>
                        {r.reference ? (
                          <>
                            <span className="font-mono">{r.reference}</span>
                            <span className="block text-xs text-muted-foreground">{[r.method ? PAYMENT_METHOD_LABELS[r.method as PlatformPaymentMethod] : null, paidTo ? `to ${paidTo}` : null].filter(Boolean).join(" ")}</span>
                            {r.repeated && <span className="block text-xs text-destructive">Same reference on another payment</span>}
                          </>
                        ) : (
                          <span className="text-muted-foreground">None yet</span>
                        )}
                      </TableCell>
                    )}
                    {showStatus && (
                      <TableCell className="whitespace-normal">
                        <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {formatDateTime(r.reviewedAt ?? r.submittedAt ?? r.createdAt)}
                          {r.reviewedBy ? ` by ${r.reviewedBy}` : ""}
                        </span>
                        {r.reviewNote && <span className="block text-xs text-muted-foreground">{r.reviewNote}</span>}
                      </TableCell>
                    )}
                    <TableCell className="py-1.5 whitespace-nowrap">
                      <PaymentActions
                        payment={{ id: r.id, code: r.code, status: r.status, amount: inr(r.amount), payerName: r.payerName, reference: r.reference, paidTo, repeated: r.repeated, url: new URL(`/pay/${r.token}`, garageAppUrl()).toString() }}
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <Pagination total={total} page={page} size={size} />
      </div>
    </>
  );
}
