"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { SelectInput } from "@/components/forms/fields";
import { cn } from "@bms-carvolf/ui/utils";

/**
 * A filter bound to one query param (?type=fleet). Resets pagination on change, plus any params in
 * `reset` (e.g. an open detail panel). `allLabel` names the no-filter choice (default "All").
 * `className` sets the width (default 192px).
 */
export function UrlSelectFilter({
  param,
  label,
  options,
  className,
  allLabel = "All",
  reset = [],
}: {
  param: string;
  label: string;
  options: { value: string; label: string; symbol?: string }[];
  className?: string;
  allLabel?: string;
  reset?: string[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const ALL = "__all";
  return (
    <div className={cn("w-48", className)}>
      <SelectInput
        aria-label={label}
        value={params.get(param) ?? ALL}
        options={[{ value: ALL, label: `${label}: ${allLabel}` }, ...options]}
        onChange={(value) => {
          const next = new URLSearchParams(params);
          if (value && value !== ALL) next.set(param, value);
          else next.delete(param);
          next.delete("page");
          for (const k of reset) next.delete(k);
          router.replace(`${pathname}?${next.toString()}`, { scroll: false });
        }}
      />
    </div>
  );
}
