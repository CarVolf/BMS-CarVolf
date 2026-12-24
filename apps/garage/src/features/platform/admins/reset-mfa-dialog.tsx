"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { FormField } from "@/components/forms/form-field";
import { ReasonSelect } from "@/components/forms/reason-select";
import { REASONS } from "@bms-carvolf/core/config/reasons";
import { resetAdminMfa } from "@bms-carvolf/core/features/platform/admins/actions";

/** Admin Users: reset someone's two-step sign-in after a lost phone (Super Admins; the server checks too). */
export function ResetMfaDialog({ row, open, onClose }: { row: { id: string; name: string }; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  function close() {
    setReason("");
    setError(null);
    onClose();
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await resetAdminMfa(row.id, { reason });
      if (!r.ok) {
        setError(r.fieldErrors?.reason?.[0] ?? r.message);
        return;
      }
      toast.success(r.message ?? "Reset.");
      close();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset two-step sign-in for {row.name}?</DialogTitle>
          <DialogDescription>
            Their authenticator and backup codes stop working and they are signed out of the console. At their next sign-in, their password opens only the set-up page. Confirm who you are talking to before you do this.
          </DialogDescription>
        </DialogHeader>
        <form id="reset-mfa-form" method="post" noValidate onSubmit={submit} className="flex flex-col gap-4">
          <FormField label="Reason" required error={error ?? undefined} help="Saved in the console activity log.">
            {(p) => <ReasonSelect {...p} value={reason} onChange={setReason} reasons={REASONS.resetMfa} />}
          </FormField>
        </form>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button type="submit" form="reset-mfa-form" variant="destructive" disabled={pending || reason.trim().length < 5}>
            {pending ? "Resetting…" : "Reset Two-Step Sign-In"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
