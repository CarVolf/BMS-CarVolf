import { formatDate, formatKm } from "@bms-carvolf/utils/format";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import type { HistoryVisit } from "@bms-carvolf/core/features/vehicles/history";

/** The full service history a car owner bought. No owner, phone or price, as on the free page. */
export function HistoryVisits({ registrationNo, visits }: { registrationNo: string; visits: HistoryVisit[] }) {
  return (
    <section className="rounded-xl border border-border bg-card">
      <h2 className="px-4 pt-4 pb-3 text-sm font-medium">
        Service History of <span className="font-mono">{registrationNo}</span>
      </h2>
      {visits.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-muted-foreground">These visits are no longer on CarVolf. Contact CarVolf with your payment code.</p>
      ) : (
        <ol>
          {visits.map((v) => (
            <li key={v.id} className="border-t border-border px-4 py-3 text-sm">
              <p className="font-medium">{formatDate(v.checkedInAt)}</p>
              <p className="mt-0.5 text-muted-foreground">
                {v.garageName} · <span className="font-mono">{v.jobNumber}</span>
                {v.odometerIn != null && <span className="tabular-nums"> · {formatKm(v.odometerIn)}</span>}
              </p>
              {v.complaint && <p className="mt-2">{v.complaint}</p>}
              {v.services.length > 0 && (
                <>
                  <h3 className="mt-2 text-xs text-muted-foreground">Work Done</h3>
                  <ul>
                    {v.services.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </>
              )}
              {v.parts.length > 0 && (
                <>
                  <h3 className="mt-2 text-xs text-muted-foreground">Parts Used</h3>
                  <ul>
                    {v.parts.map((p, i) => (
                      <li key={i} className="flex justify-between gap-4">
                        <span>{p.description}</span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {formatQty(p.quantity, p.unit)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
