"use client";

import { useRouter } from "next/navigation";
import { ChevronDown, LogOut, UserRound } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@bms-carvolf/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bms-carvolf/ui/dropdown-menu";
import { signOut } from "@bms-carvolf/core/lib/auth-client";

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

/**
 * The signed-in person, at the right of the top bar: the uploaded photo (initials when there's
 * none or it can't load), name and role from 768px up. Opens a menu with My Profile and Sign Out.
 */
export function ProfileMenu({ user }: { user: { name: string; image?: string | null; subtitle: string; profileHref?: string } }) {
  const router = useRouter();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex h-10 items-center gap-2.5 rounded-lg px-1.5 text-left outline-none transition-colors duration-[120ms] ease-out hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-open:bg-accent md:pr-2.5"
      >
        <Avatar className="size-8 rounded-md after:hidden">
          {user.image && <AvatarImage src={user.image} alt="" className="rounded-md" />}
          <AvatarFallback className="rounded-md bg-primary text-xs font-medium text-primary-foreground">{initials(user.name)}</AvatarFallback>
        </Avatar>
        <span className="max-w-44 min-w-0 max-md:sr-only md:block">
          <span className="block truncate text-sm font-medium text-foreground">{user.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{user.subtitle}</span>
        </span>
        <span className="sr-only">Account menu</span>
        <ChevronDown aria-hidden className="hidden size-4 text-muted-foreground md:block" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5 px-2 py-1.5">
            <span className="truncate text-sm font-medium text-foreground">{user.name}</span>
            <span className="truncate text-xs text-muted-foreground">{user.subtitle}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {user.profileHref && (
          <DropdownMenuItem onClick={() => router.push(user.profileHref!)}>
            <UserRound />
            My Profile
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onClick={async () => {
            await signOut();
            router.replace("/login");
            router.refresh();
          }}
        >
          <LogOut />
          Sign Out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
