import "server-only";
import { formatDate } from "@bms-carvolf/utils/format";
import { attendanceDay } from "../../config/status";
import { attendanceStaff, byStaffAndDay, calendarFor, getAttendanceSettings, recordsBetween, type StoredDay } from "./queries";
import { dayIST, dayKind, monthDays, summarize, timeIST, weekday, type DayKind } from "./rules";
import { LEAVE_TYPE_LABELS } from "./settings";

/*
 * The monthly attendance register, for the garage web app's page and CarVolf-API's CSV export.
 * Kept the same in both repositories, so the file matches the screen.
 */

/** Label for a day's tag when the kind alone isn't enough (checked in but not out, the leave type). */
export function dayLabel(kind: DayKind, rec: StoredDay | undefined, holidayName?: string): string | undefined {
  if (kind === "open") return "Not Checked In";
  if (kind === "holiday" && holidayName) return holidayName;
  if (rec?.leaveType && (kind === "leave" || kind === "half_day")) return kind === "half_day" ? `Half Day · ${LEAVE_TYPE_LABELS[rec.leaveType]}` : LEAVE_TYPE_LABELS[rec.leaveType];
  if (rec?.checkIn && !rec.checkOut && (kind === "present" || kind === "late" || kind === "overtime")) return kind === "late" ? "Late · Checked In" : "Checked In";
  return undefined;
}

export function isShownKind(kind: DayKind): kind is Exclude<DayKind, "open" | "not_employed"> {
  return kind !== "open" && kind !== "not_employed";
}

export type RegisterDay = { day: string; n: number; weekdayInitial: string; off: boolean; isToday: boolean };
export type RegisterRow = {
  staffId: string;
  name: string;
  employeeCode: string;
  role: string;
  cells: { day: string; kind: DayKind; title: string }[];
  summary: ReturnType<typeof summarize>;
};

const WEEKDAY_INITIAL = ["S", "M", "T", "W", "T", "F", "S"];

/** Everyone's month: one code per day plus totals. */
export async function monthRegister(garageId: string, month: string, now = new Date()) {
  const today = dayIST(now);
  const days = monthDays(month);
  const from = days[0]!;
  const to = days[days.length - 1]!;
  const [people, settings, records] = await Promise.all([attendanceStaff(garageId), getAttendanceSettings(garageId), recordsBetween(garageId, from, to)]);
  const cal = await calendarFor(garageId, settings, today, from, to);
  const byStaff = byStaffAndDay(records);
  const header: RegisterDay[] = days.map((d) => {
    const wd = weekday(d);
    return { day: d, n: Number(d.slice(8)), weekdayInitial: WEEKDAY_INITIAL[wd]!, off: cal.holidays.has(d) || cal.weekOff.includes(wd), isToday: d === today };
  });
  const rows: RegisterRow[] = people.map((p) => {
    const mine = byStaff.get(p.id) ?? new Map<string, StoredDay>();
    return {
      staffId: p.id,
      name: p.name,
      employeeCode: p.employeeCode,
      role: p.roleName ?? p.designation ?? "Staff",
      cells: days.map((d) => {
        const rec = mine.get(d);
        const kind = dayKind(rec, d, cal, p.joiningDate);
        const label = isShownKind(kind) ? (dayLabel(kind, rec, cal.holidays.get(d)) ?? attendanceDay[kind].label) : kind === "open" ? "Not marked" : "Before joining";
        const times = rec?.checkIn ? ` · ${timeIST(rec.checkIn)}${rec.checkOut ? ` – ${timeIST(rec.checkOut)}` : ""}` : "";
        return { day: d, kind, title: `${formatDate(d)} · ${label}${times}` };
      }),
      summary: summarize(mine, days, cal, p.joiningDate),
    };
  });
  return { header, rows, today };
}
