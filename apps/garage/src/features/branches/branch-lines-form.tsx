"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { productDef, type ProductKey } from "@bms-carvolf/config/products";
import { saveBranchLines } from "@bms-carvolf/core/features/branches/actions";

/** Which of the garage's product lines this branch uses. Every line ticked also takes in lines added later. */
export function BranchLinesForm({ branchId, lines, current, openJobs, canEdit }: { branchId: string; lines: ProductKey[]; current: ProductKey[]; openJobs: Record<string, number>; canEdit: boolean }) {
  const router = useRouter();
  const [chosen, setChosen] = useState(current);
  const [saved, setSaved] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const unsaved = useUnsavedChanges(chosen.join() !== saved.join() && !pending);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await saveBranchLines(branchId, { products: chosen });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast.success(r.message);
      setSaved(chosen);
      router.refresh();
    });
  }

  return (
    <form method="post" onSubmit={submit} className="flex max-w-[720px] flex-col gap-4" noValidate>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium text-foreground">Product Lines at This Branch</legend>
        <p className="text-sm text-muted-foreground">Staff see the screens of the ticked lines while they work at this branch. Customers, vehicles, invoices and payments are shared by every branch.</p>
        {lines.map((key) => {
          const hidden = !chosen.includes(key) && (openJobs[key] ?? 0) > 0;
          return (
            <div key={key}>
              <label className="flex items-center gap-2 text-sm text-foreground">
                <Checkbox
                  checked={chosen.includes(key)}
                  disabled={!canEdit}
                  onCheckedChange={(on) => setChosen((was) => lines.filter((k) => (k === key ? Boolean(on) : was.includes(k))))}
                  aria-describedby={hidden ? `line-note-${key}` : undefined}
                />
                {productDef(key).label}
              </label>
              {hidden && (
                <p id={`line-note-${key}`} className="mt-1 ml-6 text-sm text-warning-text">
                  {openJobs[key]} open {openJobs[key] === 1 ? "job" : "jobs"} at this branch can&apos;t be opened or changed until this is ticked again.
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {canEdit && (
        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save Product Lines"}
          </Button>
        </div>
      )}
      {unsaved.dialog}
    </form>
  );
}
