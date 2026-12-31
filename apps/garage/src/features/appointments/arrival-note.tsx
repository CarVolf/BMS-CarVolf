import { CalendarClock } from "lucide-react";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import type { Arrival } from "@bms-carvolf/core/features/appointments/queries";

/** On Check-In and Create Job Card: which booking this visit is for. */
export function ArrivalNote({ arrival: a }: { arrival: Arrival }) {
  return (
    <p className="flex items-start gap-2 rounded-md border border-info/30 bg-info-subtle px-3 py-2 text-sm text-info-text">
      <CalendarClock className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        Appointment for <span className="font-medium">{a.name}</span>, <span className="tabular-nums">{formatMobile(a.phone)}</span>, {formatDateTime(a.scheduledFor)}
        {a.registrationNo && (
          <>
            . Vehicle <span className="font-mono">{a.registrationNo}</span>
            {a.vehicle ? "" : ", not in your garage yet"}
          </>
        )}
        .
      </span>
    </p>
  );
}
