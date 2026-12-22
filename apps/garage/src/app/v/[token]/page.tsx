import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BrandLogo } from "@/components/brand/brand-logo";
import { BuyHistoryForm } from "@/features/payments-to-carvolf/buy-history-form";
import { Skeleton } from "@bms-carvolf/ui/skeleton";
import { FULL_HISTORY_PRICE, getPublicVehicle } from "@bms-carvolf/core/features/vehicles/history";
import { acceptsPayments } from "@bms-carvolf/core/features/platform/payments/queries";
import { vehicleTitle } from "@bms-carvolf/core/features/vehicles/schemas";
import { formatDate, formatKm, formatNumber, formatPricePaise } from "@bms-carvolf/utils/format";
import { limitByIp, RATE_LIMITS, tooManyMessage } from "@bms-carvolf/core/server/rate-limit";

export const metadata: Metadata = { title: "Service History", robots: { index: false, follow: false } };

/**
 * Public page behind the windscreen QR sticker. No login; no prices, owner name or phone.
 * Free: the last visit at any garage. The earlier visits and parts used are the paid full history.
 */
export default function PublicVehiclePage({ params }: PageProps<"/v/[token]">) {
  return (
    <div className="flex flex-1 flex-col bg-background">
    <main className="mx-auto flex w-full max-w-md flex-col gap-6 px-4 py-8">
      <BrandLogo className="w-36" eager />
      <Suspense fallback={<HistorySkeleton />}>
        <VehicleHistory params={params} />
      </Suspense>
    </main>
    </div>
  );
}

async function VehicleHistory({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Public and unauthenticated: slow down anyone walking the token space.
  const allowed = await limitByIp("public-vehicle", RATE_LIMITS.publicVehicleIp);
  if (!allowed.allowed) {
    return (
      <section role="alert" className="rounded-xl border border-border bg-card p-5">
        <h1 className="text-sm font-medium text-foreground">Service History Unavailable</h1>
        <p className="mt-1 text-sm text-muted-foreground">{tooManyMessage(allowed.retryAfter, "requests from this network")}</p>
      </section>
    );
  }
  const [v, accepting] = await Promise.all([getPublicVehicle(token), acceptsPayments()]);
  if (!v) notFound();

  return (
    <>
      <section className="rounded-xl border border-border bg-card p-5">
        <p className="text-xs text-muted-foreground">Serviced at {v.garageName}</p>
        <h1 className="mt-1 font-mono text-lg font-semibold text-foreground">{v.registrationNo}</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">{vehicleTitle(v)}</p>
        <dl className="mt-4 border-t border-border pt-3">
          <dt className="text-xs text-muted-foreground">Next Service</dt>
          <dd className="mt-0.5 text-sm font-medium text-foreground">{v.nextServiceDue ? formatDate(v.nextServiceDue) : "Not scheduled"}</dd>
        </dl>
      </section>

      <section className="rounded-xl border border-border bg-card">
        <h2 className="px-4 pt-4 pb-2 text-sm font-medium text-foreground">Last Service</h2>
        {!v.lastVisit ? (
          <p className="px-4 pb-4 text-sm text-muted-foreground">No visits recorded yet.</p>
        ) : (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border px-4 py-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Date</dt>
              <dd className="mt-0.5 text-foreground">{formatDate(v.lastVisit.checkedInAt)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Odometer</dt>
              <dd className="mt-0.5 tabular-nums text-foreground">{v.lastVisit.odometerIn != null ? formatKm(v.lastVisit.odometerIn) : "Not recorded"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Garage</dt>
              <dd className="mt-0.5 text-foreground">{v.lastVisit.garageName}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Job ID</dt>
              <dd className="mt-0.5 font-mono text-foreground">{v.lastVisit.jobNumber}</dd>
            </div>
            {v.lastVisit.complaint ? (
              <div className="col-span-2">
                <dt className="text-xs text-muted-foreground">Complaint</dt>
                <dd className="mt-0.5 text-foreground">{v.lastVisit.complaint}</dd>
              </div>
            ) : null}
            {v.lastVisit.services.length > 0 ? (
              <div className="col-span-2">
                <dt className="text-xs text-muted-foreground">Work Done</dt>
                <dd className="mt-0.5">
                  <ul className="text-foreground">
                    {v.lastVisit.services.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
          </dl>
        )}
      </section>

      {v.lastVisit ? (
        <section className="rounded-xl border border-border bg-card p-4">
          <h2 className="text-sm font-medium text-foreground">Full Service History</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {v.earlierVisits === 0 ? "The parts used at this visit" : `${formatNumber(v.earlierVisits)} earlier ${v.earlierVisits === 1 ? "visit" : "visits"} and the parts used at each`}, from every garage on CarVolf.{" "}
            <span className="tabular-nums text-foreground">{formatPricePaise(FULL_HISTORY_PRICE)}</span> including GST.
          </p>
          {accepting ? (
            <BuyHistoryForm qrToken={token} />
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">Online payment isn’t available yet. Ask {v.garageName} for your service records meanwhile.</p>
          )}
        </section>
      ) : null}
    </>
  );
}

function HistorySkeleton() {
  return (
    <div role="status" className="flex flex-col gap-4" aria-busy="true" aria-label="Loading service history">
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-48 w-full rounded-xl" />
    </div>
  );
}
