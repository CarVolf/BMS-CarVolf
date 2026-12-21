"use client";

import { useRef } from "react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";

type Props = {
  open: boolean;
  onAnswer: (discard: boolean) => void;
  title?: string;
  description?: string;
  keepLabel?: string;
  discardLabel?: string;
};

/** The confirm step behind `useUnsavedChanges`. Keep Editing has focus, so Enter keeps the work. */
export function UnsavedChangesDialog({ open, onAnswer, title = "Discard changes?", description = "You have unsaved changes on this page.", keepLabel = "Keep Editing", discardLabel = "Discard Changes" }: Props) {
  const keepRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onAnswer(false)}>
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          keepRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={keepRef} variant="outline" onClick={() => onAnswer(false)}>
            {keepLabel}
          </Button>
          <Button variant="destructive" onClick={() => onAnswer(true)}>
            {discardLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
