/** "₹3,499", with Indian grouping; paise only when there are some. */
export function formatPrice(paise: number): string {
  const digits = paise % 100 === 0 ? 0 : 2;
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** "About 3 hours", "About 45 minutes", "About 1.5 hours". */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `About ${minutes} minutes`;
  if (minutes === 60) return "About 1 hour";
  if (minutes % 30 === 0) return `About ${minutes / 60} hours`;
  return `About ${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

/** "SA" for "Shree Auto Care". */
export const initials = (name: string) =>
  name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
