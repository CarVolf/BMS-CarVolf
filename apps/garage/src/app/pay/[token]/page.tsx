import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BrandLogo } from "@/components/brand/brand-logo";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { CopyButton } from "@/features/garage-profile/copy-button";
import { HistoryVisits } from "@/features/payments-to-carvolf/history-visits";
import { ReferenceForm } from "@/features/payments-to-carvolf/reference-form";
import { Button } from "@bms-carvolf/ui/button";
import { Skeleton } from "@bms-carvolf/ui/skeleton";
import { getPayPage, type PayPage } from "@bms-carvolf/core/features/platform/payments/queries";
import { acceptedMethods, PAYMENT_METHODS } from "@bms-carvolf/core/features/platform/payments/schemas";
import { limitByIp, RATE_LIMITS, tooManyMessage } from "@bms-carvolf/core/server/rate-limit";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { platformPaymentStatus } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Pay CarVolf", robots: { index: false, follow: false } };

/**
 * Public payment page: the amount, CarVolf's UPI QR and bank details, and a form for the transfer's
 * reference number. No login; the random token is the key. A bought service history opens here, for
 * whoever holds this link, once a Super Admin has confirmed the payment.
 */
export default function PayPageRoute({ params }: PageProps<"/pay/[token]">) {
  return (
    <div className="flex flex-1 flex-col bg-background">
      <main className="mx-auto flex w-full max-w-md flex-col gap-6 px-4 py-8">
        <BrandLogo className="w-36" eager />
        <Suspense fallback={<Skeleton className="h-96 w-full rounded-xl" />}>
          <Payment params={params} />
        </Suspense>
      </main>
    </div>
  );
}

async function Payment({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const allowed = await limitByIp("public-payment", RATE_LIMITS.publicVehicleIp);
  if (!allowed.allowed) {
    return (
      <section role="alert" className="rounded-xl border border-border bg-card p-5">
        <h1 className="text-sm font-medium">Payment Page Unavailable</h1>
        <p className="mt-1 text-sm text-muted-foreground">{tooManyMessage(allowed.retryAfter, "requests from this network")}</p>
      </section>
    );
  }
  const p = await getPayPage(token);
  if (!p) notFound();
  const tag = platformPaymentStatus[p.status];
  return (
    <>
      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-sm text-muted-foreground">{p.description}</h1>
          {p.status !== "awaiting" && p.status !== "submitted" && <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>}
        </div>
        <p className="mt-1 text-2xl font-semibold tabular-nums">{formatINR(p.amount / 100)}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Payment code <span className="font-mono text-foreground">{p.code}</span>
        </p>
        <StatusNote p={p} />
      </section>
      {(p.status === "awaiting" || p.status === "rejected") && (
        <>
          {p.payTo ? (
            <PayTo payTo={p.payTo} />
          ) : (
            <p className="text-sm text-muted-foreground">CarVolf isn&apos;t taking payments right now. Keep this link and try again later. If you have already paid, enter the reference number below.</p>
          )}
          <ReferenceForm token={token} methods={p.payTo ? acceptedMethods(p.payTo) : [...PAYMENT_METHODS]} />
        </>
      )}
      {p.history && <HistoryVisits {...p.history} />}
    </>
  );
}

function StatusNote({ p }: { p: PayPage }) {
  const text = {
    awaiting: null,
    submitted: `CarVolf is checking your payment, reference ${p.reference}. Keep this link and open it again to see the result; no message is sent to you.`,
    confirmed: `Received${p.reviewedAt ? ` on ${formatDate(p.reviewedAt)}` : ""}, reference ${p.reference}.${p.history ? " Keep this link: it is the only way back to the history below." : ""}`,
    rejected: `CarVolf couldn't confirm reference ${p.reference}. ${(p.reviewNote ?? "").replace(/[^.!?]$/, "$&.")} If you have already paid, don't pay again; check the number and enter it below.`,
    cancelled: "Don't pay on this link. If you already have, contact CarVolf with the payment code.",
  }[p.status];
  if (!text) return null;
  return (
    <p role="status" className="mt-4 border-t border-border pt-4 text-sm">
      {text}
    </p>
  );
}

function PayTo({ payTo }: { payTo: NonNullable<PayPage["payTo"]> }) {
  const bank: [string, string, boolean][] = payTo.accountNumber
    ? [
        ["Account Holder", payTo.payeeName ?? "", false],
        ["Bank", payTo.bankName ?? "", false],
        ["Account Number", payTo.accountNumber, true],
        ["IFSC", payTo.ifsc ?? "", true],
      ]
    : [];
  return (
    <>
      {payTo.upiUrl && payTo.upiQr && (
        <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
          <div>
            <h2 className="text-sm font-medium">Pay by UPI</h2>
            <p className="mt-1 text-sm text-muted-foreground">Scan with any UPI app. Check that it shows {payTo.payeeName}.</p>
          </div>
          <div role="img" aria-label={`UPI QR code to pay ${payTo.payeeName}`} className="mx-auto w-52 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: payTo.upiQr }} />
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 font-mono text-sm break-all">{payTo.upiId}</span>
            <CopyButton value={payTo.upiId!} label="Copy UPI ID" />
          </div>
          <Button asChild variant="outline" size="lg" className="sm:hidden">
            <a href={payTo.upiUrl}>Open UPI App</a>
          </Button>
        </section>
      )}
      {bank.length > 0 && (
        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="text-sm font-medium">Pay by Bank Transfer</h2>
          <p className="mt-1 text-sm text-muted-foreground">Put the payment code in the remarks.</p>
          <dl className="mt-4 flex flex-col gap-3 text-sm">
            {bank.map(([label, value, copy]) => (
              <div key={label} className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className={copy ? "font-mono break-all" : undefined}>{value}</dd>
                </div>
                {copy && <CopyButton value={value} label={`Copy ${label}`} />}
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}
