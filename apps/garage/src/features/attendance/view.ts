import "server-only";
import type { MarkTarget } from "./mark-dialog";
import type { LeaveTableRow } from "./leave-table";
import { dayLabel, isShownKind } from "@bms-carvolf/core/features/attendance/register";
import { attendanceStaff, byStaffAndDay, calendarFor, getAttendanceSettings, recordsBetween, type AttendanceStaff, type LeaveRow, type StoredDay } from "@bms-carvolf/core/features/attendance/queries";
import { attendanceDay } from "@bms-carvolf/core/config/status";
import { formatDate } from "@bms-carvolf/utils/format";
import { dayIST, dayKind, durationLabel, leaveDays, minutesIST, monthDays, parseShift, summarize, timeIST, toHHMM, weekday, workedMinutes, type DayKind } from "@bms-carvolf/core/features/attendance/rules";
import { LEAVE_TYPE_LABELS, type AttendanceSettings } from "@bms-carvolf/core/features/attendance/settings";
import type { TodayRow } from "./today-board";

export const SOURCE_LABELS = { manager: "Manager", self: "Self Check-In", leave: "Leave Request" } as const;

/** Defaults for the Mark Attendance dialog from what is stored for the day. */
export function markTarget(person: Pick<AttendanceStaff, "id" | "name" | "shift">, day: string, rec: StoredDay | undefined, settings: AttendanceSettings): MarkTarget {
  const shift = parseShift(person.shift, settings);
  return {
    staffId: person.id,
    name: person.name,
    day,
    recorded: Boolean(rec),
    fromLeave: rec?.source === "leave",
    defaults: rec
      ? {
          status: rec.status === "holiday" ? "absent" : rec.status,
          checkIn: rec.checkIn ? toHHMM(minutesIST(rec.checkIn)) : "",
          checkOut: rec.checkOut ? toHHMM(minutesIST(rec.checkOut)) : "",
          leaveType: rec.leaveType ?? "",
          note: rec.note ?? "",
        }
      : { status: "present", checkIn: toHHMM(shift.start), checkOut: "", leaveType: "", note: "" },
  };
}

export type TodayCounts = { checkedIn: number; late: number; notIn: number; onLeave: number; checkedOut: number; absent: number };

export async function todayBoard(garageId: string, now = new Date()): Promise<{ rows: TodayRow[]; counts: TodayCounts; settings: AttendanceSettings; today: string }> {
  const today = dayIST(now);
  const [people, settings, records] = await Promise.all([attendanceStaff(garageId), getAttendanceSettings(garageId), recordsBetween(garageId, today, today)]);
  const cal = await calendarFor(garageId, settings, today, today, today);
  const byStaff = byStaffAndDay(records);
  const counts: TodayCounts = { checkedIn: 0, late: 0, notIn: 0, onLeave: 0, checkedOut: 0, absent: 0 };
  const rows = people.map((p): TodayRow => {
    const rec = byStaff.get(p.id)?.get(today);
    const kind = dayKind(rec, today, cal, p.joiningDate);
    const shift = parseShift(p.shift, settings);
    const live = rec?.checkIn && !rec.checkOut ? workedMinutes(rec.checkIn, now) : workedMinutes(rec?.checkIn, rec?.checkOut);
    if (rec?.checkIn) counts.checkedIn++;
    if (rec?.checkOut) counts.checkedOut++;
    if (rec && rec.lateMinutes > 0) counts.late++;
    if (kind === "open") counts.notIn++;
    if (kind === "leave") counts.onLeave++;
    if (kind === "absent") counts.absent++;
    return {
      staffId: p.id,
      name: p.name,
      employeeCode: p.employeeCode,
      role: p.roleName ?? p.designation ?? "Staff",
      shift: shift.label,
      inLabel: timeIST(rec?.checkIn),
      outLabel: timeIST(rec?.checkOut),
      worked: durationLabel(live),
      source: rec ? SOURCE_LABELS[rec.source] : "—",
      kind,
      statusLabel: dayLabel(kind, rec, cal.holidays.get(today)),
      canCheckIn: !rec?.checkIn && kind !== "leave" && kind !== "not_employed",
      canCheckOut: Boolean(rec?.checkIn && !rec.checkOut),
      mark: markTarget(p, today, rec, settings),
    };
  });
  return { rows, counts, settings, today };
}

export type CalendarCell = { day: string; n: number; kind: DayKind; label: string | null; times: string; isToday: boolean; target: MarkTarget };

/** One person's month for the calendar grid, with totals. */
export async function personMonth(garageId: string, person: AttendanceStaff, month: string, now = new Date()) {
  const today = dayIST(now);
  const days = monthDays(month);
  const from = days[0]!;
  const to = days[days.length - 1]!;
  const [settings, records] = await Promise.all([getAttendanceSettings(garageId), recordsBetween(garageId, from, to, person.id)]);
  const cal = await calendarFor(garageId, settings, today, from, to);
  const mine = new Map(records.map((r) => [r.day, r]));
  const cells: CalendarCell[] = days.map((d) => {
    const rec = mine.get(d);
    const kind = dayKind(rec, d, cal, person.joiningDate);
    const label = isShownKind(kind) ? (dayLabel(kind, rec, cal.holidays.get(d)) ?? attendanceDay[kind].label) : null;
    const times = rec?.checkIn ? `${timeIST(rec.checkIn)}${rec.checkOut ? ` – ${timeIST(rec.checkOut)}` : ""}` : "";
    return { day: d, n: Number(d.slice(8)), kind, label: kind === "open" && d === today ? "Not Checked In" : label, times, isToday: d === today, target: markTarget(person, d, rec, settings) };
  });
  return { cells, offset: weekday(from), summary: summarize(mine, days, cal, person.joiningDate), settings, cal, today, shift: parseShift(person.shift, settings) };
}

/** "2 Dec 2026", "2 Dec 2026 · Half Day" or "2 Dec 2026 – 4 Dec 2026". */
export function leaveDates(r: Pick<LeaveRow, "fromDay" | "toDay" | "halfDay">): string {
  if (r.halfDay) return `${formatDate(r.fromDay)} · Half Day`;
  return r.fromDay === r.toDay ? formatDate(r.fromDay) : `${formatDate(r.fromDay)} – ${formatDate(r.toDay)}`;
}

/** Leave requests as table rows, with the days each covers and what this person may do to it. */
export async function leaveTableRows(
  garageId: string,
  rows: LeaveRow[],
  who: { staffId: string; canEdit: boolean; canDecideOwn: boolean },
  now = new Date(),
): Promise<LeaveTableRow[]> {
  if (!rows.length) return [];
  const today = dayIST(now);
  const settings = await getAttendanceSettings(garageId);
  const from = rows.reduce((m, r) => (r.fromDay < m ? r.fromDay : m), rows[0]!.fromDay);
  const to = rows.reduce((m, r) => (r.toDay > m ? r.toDay : m), rows[0]!.toDay);
  const cal = await calendarFor(garageId, settings, today, from, to);
  return rows.map((r) => {
    const own = r.staffId === who.staffId;
    const open = r.status === "pending" || r.status === "approved";
    return {
      id: r.id,
      staffName: r.staffName,
      employeeCode: r.employeeCode,
      type: LEAVE_TYPE_LABELS[r.type],
      dates: leaveDates(r),
      days: leaveDays(r.fromDay, r.toDay, r.halfDay, cal),
      reason: r.reason,
      applied: formatDate(r.createdAt),
      status: r.status,
      canDecide: r.status === "pending" && who.canEdit && (!own || who.canDecideOwn),
      canCancel: open && (who.canEdit || (own && (r.status === "pending" || r.fromDay > today))),
    };
  });
}
