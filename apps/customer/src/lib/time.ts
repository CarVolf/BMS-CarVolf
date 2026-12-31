/*
 * Every time in the app is India time, whatever the device is set to. A moment is written
 * "2027-01-02T10:00" and a day "2027-01-02": both sort and compare as plain text.
 */

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function indiaNow(at: Date = new Date()): string {
  // India is UTC+5:30 all year.
  return new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 16);
}

export const dayOf = (at: string) => at.slice(0, 10);
export const timeOf = (at: string) => at.slice(11, 16);

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const weekday = (day: string): Weekday => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
export const dayNumber = (day: string) => String(Number(day.slice(8, 10)));
export const shortMonth = (day: string) => MONTHS[Number(day.slice(5, 7)) - 1];

/** "10:00 am". */
export function formatTime(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** "2 Jan 2027". */
export const formatDate = (day: string) => `${dayNumber(day)} ${shortMonth(day)} ${day.slice(0, 4)}`;
/** "31 Dec, 6:12 pm". */
export const formatDayTime = (at: string) => `${dayNumber(at.slice(0, 10))} ${shortMonth(at)}, ${formatTime(timeOf(at))}`;
/** "Sat 2 Jan, 10:00 am". */
export const formatWeekdayTime = (at: string) => `${weekday(dayOf(at)).slice(0, 3)} ${formatDayTime(at)}`;
