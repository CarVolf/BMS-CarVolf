"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Presence } from "@bms-carvolf/ui/presence";
import { FormField } from "@/components/forms/form-field";
import { ReasonSelect } from "@/components/forms/reason-select";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import type { BookingCalendar } from "@bms-carvolf/core/features/appointments/queries";
import { istParts, type SlotInput } from "@bms-carvolf/core/features/appointments/schemas";
import { SlotFields } from "./slot-fields";

type Trigger = { label: string; variant?: React.ComponentProps<typeof Button>["variant"]; icon?: ReactNode };
type Errors = Record<string, string | undefined>;

/** A button that asks something first: the dialog, its form, the action, the toast and the refresh. */
function ActionDialog({ trigger, title, description, submit, busy, danger, action, children }: {
  trigger: Trigger;
  title: string;
  description: string;
  submit: string;
  busy: string;
  danger?: boolean;
  action: () => Promise<ActionResult<unknown>>;
  children?: (errors: Errors) => ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    startTransition(async () => {
      const r = await action();
      if (!r.ok) {
        setErrors(Object.fromEntries(Object.entries(r.fieldErrors ?? {}).map(([k, m]) => [k, m[0]])));
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button variant={trigger.variant ?? "outline"} onClick={() => { setErrors({}); setOpen(true); }}>
        {trigger.icon}
        {trigger.label}
      </Button>
      <Presence open={open}>
        {(o) => (
          <Dialog open={o} onOpenChange={setOpen}>
            <DialogContent>
              <form method="post" onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
                <DialogHeader>
                  <DialogTitle>{title}</DialogTitle>
                  <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                {children?.(errors)}
                <DialogFooter>
                  <DialogClose asChild><Button type="button" variant="ghost">Close</Button></DialogClose>
                  <Button type="submit" variant={danger ? "destructive" : "default"} disabled={pending}>{pending ? busy : submit}</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </Presence>
    </>
  );
}

export function SlotDialog({ scheduledFor, calendar, action, ...rest }: Omit<React.ComponentProps<typeof ActionDialog>, "action" | "children" | "danger"> & {
  scheduledFor: string;
  calendar: BookingCalendar;
  action: (slot: SlotInput) => Promise<ActionResult<unknown>>;
}) {
  const [slot, setSlot] = useState<SlotInput>(() => istParts(scheduledFor));
  return (
    <ActionDialog {...rest} action={() => action(slot)}>
      {(errors) => (
        <SlotFields date={slot.date} time={slot.time} onDate={(date) => setSlot((s) => ({ ...s, date }))} onTime={(time) => setSlot((s) => ({ ...s, time }))} calendar={calendar} errors={errors} />
      )}
    </ActionDialog>
  );
}

export function ReasonDialog({ reasons, action, ...rest }: Omit<React.ComponentProps<typeof ActionDialog>, "action" | "children" | "danger"> & {
  reasons: readonly string[];
  action: (input: { reason: string }) => Promise<ActionResult<unknown>>;
}) {
  const [reason, setReason] = useState("");
  return (
    <ActionDialog {...rest} danger action={() => action({ reason })}>
      {(errors) => (
        <FormField label="Reason" required error={errors.reason}>
          {(p) => <ReasonSelect {...p} value={reason} onChange={setReason} reasons={reasons} />}
        </FormField>
      )}
    </ActionDialog>
  );
}

export const ConfirmDialog = (props: Omit<React.ComponentProps<typeof ActionDialog>, "children">) => <ActionDialog {...props} />;
