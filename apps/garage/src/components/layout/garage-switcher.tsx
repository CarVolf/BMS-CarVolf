"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Store } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@bms-carvolf/ui/dropdown-menu";
import { cn } from "@bms-carvolf/ui/utils";
import { setActiveBranch } from "@bms-carvolf/core/server/actions/context";

type Branch = { id: string; name: string };

function Label({ garageName, branchName }: { garageName: string; branchName?: string }) {
  return (
    <>
      <Store aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 text-left">
        <span className="block truncate text-sm font-medium text-foreground">{garageName}</span>
        {branchName && <span className="block truncate text-xs text-muted-foreground">{branchName}</span>}
      </span>
    </>
  );
}

/**
 * Garage name and active branch in the top bar. With two or more branches it opens a menu to
 * switch branch (the server only accepts branches this person can see); with one it's a label.
 */
export function GarageSwitcher({ garageName, branches, activeId }: { garageName: string; branches: Branch[]; activeId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const active = branches.find((b) => b.id === activeId) ?? branches[0];

  if (branches.length < 2) {
    return (
      <p className="flex h-10 max-w-52 items-center gap-2 px-1.5">
        <Label garageName={garageName} branchName={active?.name} />
      </p>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={pending}
        aria-label={`Branch: ${active?.name ?? "none"}. Switch branch`}
        className={cn(
          "flex h-10 max-w-52 items-center gap-2 rounded-lg px-1.5 pr-2.5 outline-none transition-colors duration-[120ms] ease-out hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-open:bg-accent",
          pending && "opacity-60",
        )}
      >
        <Label garageName={garageName} branchName={active?.name} />
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Switch Branch</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={active?.id}
            onValueChange={(value) => {
              if (!value || value === active?.id) return;
              startTransition(async () => {
                const r = await setActiveBranch(String(value));
                if (r.ok && r.goHome) router.push("/");
                if (r.ok) router.refresh();
              });
            }}
          >
            {branches.map((b) => (
              <DropdownMenuRadioItem key={b.id} value={b.id} className="py-1.5">
                <span className="truncate">{b.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
