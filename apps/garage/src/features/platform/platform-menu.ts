/** The console menu's Platform group always ends with these, in this order; anything new goes above them. */
const LAST = ["admins", "console_settings"];

export function orderPlatformItems<T extends { key: string }>(items: readonly T[]): T[] {
  const rest = items.filter((i) => !LAST.includes(i.key));
  return [...rest, ...LAST.flatMap((key) => items.filter((i) => i.key === key))];
}
