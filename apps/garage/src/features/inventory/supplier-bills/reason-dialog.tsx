"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Label } from "@bms-carvolf/ui/label";
import { Textarea } from "@bms-carvolf/ui/textarea";
import type { ActionResult } from "@bms-carvolf/core/lib/action";

/** Asks before undoing something, with a reason that stays on record. Render it inside <Presence>. */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  keep,
  go,
  placeholder,
  action,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** The button that changes nothing. */
  keep: string;
  go: string;
  placeholder: string;
  action: (reason: string) => Promise<ActionResult<unknown>>;
  /** What follows, when the page itself is gone. Otherwise it reloads. */
  onDone?: () => void;
}) {
  const router = useRouter();
  const id = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>Reason</Label>
          <Textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
          {error && (
            <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{keep}</Button>
          </DialogClose>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const r = await action(reason);
                if (!r.ok) return setError(r.message);
                toast.success(r.message);
                onOpenChange(false);
                if (onDone) onDone();
                else router.refresh();
              })
            }
          >
            {pending ? "Saving…" : go}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
