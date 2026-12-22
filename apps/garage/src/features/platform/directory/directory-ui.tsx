"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { LogOut } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { exitDirectory, openDirectory } from "@bms-carvolf/core/features/platform/directory/actions";

/**
 * The directory's front door: a Super Admin says why they need every garage's customers before
 * any are shown. The reason is kept with the grant and in the console's activity log.
 */
export function OpenDirectoryForm({ minutes }: { minutes: number }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await openDirectory({ reason });
      if (!r.ok) {
        setError(r.fieldErrors?.reason?.[0] ?? r.message);
        return;
      }
      setReason("");
      toast.success(r.message);
      router.refresh();
    });
  }

  return (
    <form method="post" onSubmit={submit} noValidate className="flex max-w-xl flex-col gap-4">
      <FormField label="Reason" required error={error ?? undefined} help={`Kept with this access in the activity log. Access lasts ${minutes} minutes.`}>
        {(f) => <Textarea {...f} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Ticket 4821: owner can't find a customer added at the Jaipur branch." />}
      </FormField>
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Opening…" : "Open Vehicles & Customers"}
        </Button>
      </div>
    </form>
  );
}

/** Ends the directory grant now, instead of waiting for it to expire. */
export function ExitDirectoryButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const r = await exitDirectory();
          if (!r.ok) {
            toast.error(r.message);
            return;
          }
          toast.success(r.message);
          router.push("/admin/directory");
          router.refresh();
        })
      }
    >
      <LogOut />
      Close
    </Button>
  );
}
