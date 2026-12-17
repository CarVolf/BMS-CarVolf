"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { Input } from "@bms-carvolf/ui/input";

/**
 * Debounced search box bound to ?q=. The search always comes first and the filters (`children`)
 * after it, on every page (since 17 Dec 2026; before, the search was last). With `title`, the
 * card's heading sits on the left and the search and filters face it on the right. With `inline`,
 * it is the group for the `filters` slot of `TabsRow` (same line as the tabs and buttons). Inline
 * only: `leading` sits at the far left of the group, before the search.
 */
export function TableToolbar({
  placeholder = "Search…",
  title,
  inline = false,
  leading,
  children,
}: {
  placeholder?: string;
  title?: string;
  inline?: boolean;
  leading?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [value, setValue] = useState(params.get("q") ?? "");

  useEffect(() => {
    const current = params.get("q") ?? "";
    if (value === current) return;
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (value) next.set("q", value);
      else next.delete("q");
      next.delete("page");
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    }, 300);
    return () => clearTimeout(t);
  }, [value, params, pathname, router]);

  const search = (
    // One search box everywhere: 320px, shrinking to 192px when the row runs out of room.
    <div className="relative w-80 min-w-48 shrink">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input aria-label="Search" value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} className="pl-9" />
    </div>
  );
  if (inline) {
    return (
      <div role="search" className="flex max-w-full flex-wrap items-center justify-end gap-2 md:flex-nowrap">
        {leading}
        {search}
        {children}
      </div>
    );
  }
  if (title) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:flex-nowrap">
        <h2 className="shrink-0 text-base font-medium text-foreground">{title}</h2>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
          {search}
          {children}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 p-4">
      {search}
      {children}
    </div>
  );
}
