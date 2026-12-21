"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { formatNumber } from "@bms-carvolf/utils/format";
import { cn } from "@bms-carvolf/ui/utils";

export type FilterChip = { value: string; label: string; count?: number };

/**
 * Filter chips bound to one query param (?status=approved). The spec's filter control for a
 * short set of values: "filters are chips, not tabs". Keeps the other params and drops `page`
 * (plus anything in `reset`). Choosing `defaultValue` removes the param, so the plain URL is
 * the default view. Selected chip: blue border on `bg-highlight`, text in the hover blue
 * (`fg-interactive-hover`, #0759BD, 6:1 on the tint; the brand blue fails AA at 13px).
 */
export function FilterChips({
  param,
  options,
  label,
  value,
  defaultValue,
  reset = [],
  className,
}: {
  param: string;
  options: FilterChip[];
  /** Accessible name of the chip group, e.g. "Request status". */
  label: string;
  /** Current value. Defaults to the URL value, else `defaultValue`. */
  value?: string;
  /** The value shown when the param is absent; choosing it removes the param. */
  defaultValue?: string;
  /** Other params to clear when the filter changes (e.g. a selected record). */
  reset?: string[];
  className?: string;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const current = value ?? params.get(param) ?? defaultValue ?? "";
  const hrefFor = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === defaultValue) next.delete(param);
    else next.set(param, v);
    next.delete("page");
    for (const key of reset) next.delete(key);
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  return (
    <nav aria-label={label} className={cn("flex flex-wrap gap-2", className)}>
      {options.map((o) => {
        const active = o.value === current;
        return (
          <Link
            key={o.value}
            href={hrefFor(o.value)}
            replace
            scroll={false}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium whitespace-nowrap",
              active
                ? "border-ring bg-info-subtle text-info-text"
                : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {o.label}
            {o.count != null && <span className={cn("tabular-nums", !active && "text-muted-foreground")}>{formatNumber(o.count)}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
