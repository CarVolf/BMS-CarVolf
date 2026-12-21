"use client";

import { useState } from "react";
import { Menu } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@bms-carvolf/ui/sheet";

/**
 * Whether a tap inside the nav sheet should close it: only when it follows a link. Other controls
 * in the sheet (the branch switcher's trigger and its options, which React bubbles up here through
 * their portal) must leave it open, or the sheet unmounts them mid-tap.
 */
function closesNav(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest("a[href]") !== null;
}

/** Phone/tablet navigation: the sidebar content in a sheet. */
export function MobileNav({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild><Button
            variant="ghost"
            size="icon"
            aria-label="Open navigation"
            className="text-sidebar-fg hover:bg-sidebar-hover hover:text-sidebar-fg-strong"><Menu /></Button></SheetTrigger>
      <SheetContent side="left" className="w-72 bg-sidebar p-0" data-sidebar onClick={(e) => closesNav(e.target) && setOpen(false)}>
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  );
}
