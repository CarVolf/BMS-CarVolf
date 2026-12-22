"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { RadioGroup, RadioGroupItem } from "@bms-carvolf/ui/radio-group";
import { startCountAction } from "@bms-carvolf/core/features/inventory/stock-counts/actions";
import { startCountSchema, type StartCountInput } from "@bms-carvolf/core/features/inventory/stock-counts/schemas";
import { formatNumber } from "@bms-carvolf/utils/format";

type Category = { name: string; parts: number };

export function StartCountButton({ categories, branchName }: { categories: Category[]; branchName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus />
        Start Count
      </Button>
      <Presence open={open}>{(o) => <StartCountDialog open={o} onOpenChange={setOpen} categories={categories} branchName={branchName} />}</Presence>
    </>
  );
}

function StartCountDialog({ open, onOpenChange, categories, branchName }: { open: boolean; onOpenChange: (open: boolean) => void; categories: Category[]; branchName: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<StartCountInput>({
    resolver: zodResolver(startCountSchema, undefined, { raw: true }) as never,
    defaultValues: { scope: "all", categories: [], note: "" },
  });
  const { register, control, handleSubmit, setValue, formState } = form;
  const scope = useWatch({ control, name: "scope" });
  const ticked = useWatch({ control, name: "categories" }) ?? [];

  function submit(values: StartCountInput) {
    startTransition(async () => {
      const r = await startCountAction(values);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.push(`/inventory/counts/${r.data.id}`);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Start Count</DialogTitle>
          <DialogDescription>Count the store at {branchName}. Work can go on meanwhile; stock changes only when the count is approved.</DialogDescription>
        </DialogHeader>
        <form id="start-count-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium text-foreground">Parts to Count</legend>
            <RadioGroup value={scope} onValueChange={(v) => setValue("scope", v as StartCountInput["scope"])} aria-label="Parts to count" className="gap-0">
              {(
                [
                  ["all", "Every part"],
                  ["categories", "Chosen categories"],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex h-10 items-center gap-2 text-sm text-foreground">
                  <RadioGroupItem value={value} />
                  {label}
                </label>
              ))}
            </RadioGroup>
            {scope === "categories" && (
              <div className="grid max-h-60 gap-x-6 gap-y-1 overflow-y-auto rounded-md border border-border p-3 sm:grid-cols-2">
                {categories.map((c) => (
                  <label key={c.name} className="flex min-h-10 items-center gap-2 text-sm text-foreground">
                    <Checkbox
                      checked={ticked.includes(c.name)}
                      onCheckedChange={(on) => setValue("categories", on ? [...ticked, c.name] : ticked.filter((t) => t !== c.name), { shouldValidate: formState.isSubmitted })}
                    />
                    <span className="min-w-0 truncate">{c.name}</span>
                    <span className="ml-auto text-muted-foreground tabular-nums">{formatNumber(c.parts)}</span>
                  </label>
                ))}
              </div>
            )}
            {formState.errors.categories?.message && (
              <p role="alert" className="text-sm text-destructive">
                {formState.errors.categories.message}
              </p>
            )}
          </fieldset>
          <FormField label="Note" error={formState.errors.note?.message}>
            {(p) => <Input {...p} {...register("note")} maxLength={300} placeholder="Year-end count" />}
          </FormField>
        </form>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button type="submit" form="start-count-form" disabled={pending}>
            {pending ? "Starting…" : "Start Count"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
