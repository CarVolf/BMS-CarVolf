"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@bms-carvolf/ui/select";
import { setActiveBranch } from "@bms-carvolf/core/server/actions/context";

/** Branch switcher (sidebar header, or a light surface). A single branch shows as a plain label. */
export function BranchSwitcher({
  branches,
  activeId,
  tone = "surface",
}: {
  branches: { id: string; name: string }[];
  activeId: string;
  tone?: "surface" | "sidebar";
}) {
  const sidebar = tone === "sidebar";
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (branches.length < 2) {
    return (
      <span className={sidebar ? "flex min-w-0 items-center gap-1.5 text-sm text-sidebar-fg" : "hidden items-center gap-1.5 text-sm text-muted-foreground sm:flex"}>
        <MapPin className={sidebar ? "size-4 shrink-0 text-sidebar-icon" : "size-4 text-muted-foreground"} />
        <span className="truncate">{branches[0]?.name}</span>
      </span>
    );
  }
  return (
    <Select
      value={activeId}
      disabled={pending}
      onValueChange={(value) =>
        startTransition(async () => {
          if (!value) return;
          const r = await setActiveBranch(String(value));
          if (r.ok && r.goHome) router.push("/");
          if (r.ok) router.refresh();
        })
      }
    >
      <SelectTrigger
        aria-label="Branch"
        className={
          sidebar
            ? "w-full border-sidebar-divider bg-sidebar-hover text-sidebar-fg-strong hover:bg-sidebar-hover/80 [&_svg]:text-sidebar-icon"
            : "min-w-48"
        }
      >
        <MapPin className={sidebar ? "text-sidebar-icon" : "text-muted-foreground"} />
        <span data-slot="select-value" className="truncate">{branches.find((b) => b.id === activeId)?.name}</span>
      </SelectTrigger>
      <SelectContent>
        {branches.map((b) => (
          <SelectItem key={b.id} value={b.id}>
            {b.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
