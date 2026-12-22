"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Info } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Switch } from "@bms-carvolf/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { saveAlertSettings } from "@bms-carvolf/core/features/settings/actions";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import { timeSlotOptions } from "./time-slots";
import { ALERT_CHANNEL_LABELS, ALERT_CHANNELS, ALERT_EVENT_LABELS, ALERT_EVENTS, alertSettingsSchema, JOB_ALERT_EVENTS, type AlertSettings } from "@bms-carvolf/core/features/settings/settings-schemas";

/**
 * `save`: the garage's own alerts by default; Console Settings passes its own action for the platform defaults.
 * `hasJobs` false leaves out the job events (their saved values are kept).
 */
export function AlertsForm({ defaults, canEdit, hasJobs = true, save = saveAlertSettings }: { defaults: AlertSettings; canEdit: boolean; hasJobs?: boolean; save?: (v: AlertSettings) => Promise<ActionResult> }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<AlertSettings>({
    resolver: zodResolver(alertSettingsSchema, undefined, { raw: true }) as never,
    defaultValues: defaults,
  });
  const { handleSubmit, control, setError, formState } = form;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);
  const errors = formState.errors;
  const quietEnabled = useWatch({ control, name: "quietHours.enabled" });
  const quietFromOptions = timeSlotOptions(defaults.quietHours.from);
  const quietToOptions = timeSlotOptions(defaults.quietHours.to);

  function submit(values: AlertSettings) {
    startTransition(async () => {
      const result = await save(values);
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) setError(field as "quietHours.from", { message: messages[0] });
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      form.reset(values);
      router.refresh();
    });
  }

  return (
    <form method="post" onSubmit={handleSubmit(submit)} className="flex max-w-[720px] flex-col gap-4" noValidate>
      <p className="flex items-center gap-2 rounded-md bg-background p-3 text-sm text-muted-foreground">
        <Info className="size-4 shrink-0" aria-hidden />
        Email goes to customers now for {hasJobs ? "check-in, estimates, vehicle ready, invoices and payments" : "invoices and payments"}, when they have an email address. WhatsApp and SMS start in Release 2.
      </p>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <Table label="Alert channels">
          <TableHeader>
            <TableRow>
              <TableHead>Event</TableHead>
              {ALERT_CHANNELS.map((c) => (
                <TableHead key={c} className="text-center">
                  {ALERT_CHANNEL_LABELS[c]}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {ALERT_EVENTS.filter((e) => hasJobs || !JOB_ALERT_EVENTS.includes(e)).map((e) => (
              <TableRow key={e}>
                <TableCell>{ALERT_EVENT_LABELS[e]}</TableCell>
                {ALERT_CHANNELS.map((c) => (
                  <TableCell key={c} className="[&:has([role=checkbox])]:pr-4">
                    <Controller
                      control={control}
                      name={`events.${e}.${c}`}
                      render={({ field }) => (
                        <div className="flex justify-center">
                          <Checkbox
                            checked={field.value}
                            onCheckedChange={(v) => field.onChange(Boolean(v))}
                            disabled={!canEdit}
                            aria-label={`${ALERT_CHANNEL_LABELS[c]} alerts for ${ALERT_EVENT_LABELS[e]}`}
                          />
                        </div>
                      )}
                    />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
        <Controller
          control={control}
          name="quietHours.enabled"
          render={({ field }) => (
            <label className="flex items-center justify-between gap-4">
              <span>
                <span className="block text-sm font-medium text-foreground">Quiet Hours</span>
                <span className="block text-xs text-muted-foreground">Hold customer messages during these hours and send them after.</span>
              </span>
              <Switch checked={field.value} onCheckedChange={field.onChange} disabled={!canEdit} aria-label="Quiet Hours" />
            </label>
          )}
        />
        {quietEnabled && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="From" error={errors.quietHours?.from?.message}>
              {(p) => <FormSelect {...p} control={control} name="quietHours.from" options={quietFromOptions} disabled={!canEdit} className="tabular-nums" />}
            </FormField>
            <FormField label="To" error={errors.quietHours?.to?.message}>
              {(p) => <FormSelect {...p} control={control} name="quietHours.to" options={quietToOptions} disabled={!canEdit} className="tabular-nums" />}
            </FormField>
          </div>
        )}
      </div>

      {canEdit && (
        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : "Save Alert Settings"}
          </Button>
        </div>
      )}
      {unsaved.dialog}
    </form>
  );
}
