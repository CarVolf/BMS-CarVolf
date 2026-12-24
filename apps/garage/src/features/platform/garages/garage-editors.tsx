"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Pencil } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { FormField } from "@/components/forms/form-field";
import { ComboboxInput, FormSelect } from "@/components/forms/fields";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import { saveGarageBranch, saveGarageMember } from "@bms-carvolf/core/features/platform/garages/actions";
import { garageBranchSchema, garageMemberSchema, type GarageBranchInput, type GarageMemberInput } from "@bms-carvolf/core/features/platform/garages/schemas";

type FieldErrors = Record<string, string[]> | undefined;

// ---------- Team member ----------

/** Team tab row action: edit a member, including the email they sign in with. */
export function EditMemberButton({
  garageId,
  staffId,
  hasLogin,
  roles,
  defaults,
}: {
  garageId: string;
  staffId: string;
  hasLogin: boolean;
  roles: { id: string; name: string }[];
  defaults: GarageMemberInput;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${defaults.name}`} onClick={() => setOpen(true)}>
        <Pencil />
      </Button>
      <Presence open={open}>
        {(o) => <MemberDialog garageId={garageId} staffId={staffId} hasLogin={hasLogin} roles={roles} defaults={defaults} open={o} onOpenChange={setOpen} />}
      </Presence>
    </>
  );
}

function MemberDialog({
  garageId,
  staffId,
  hasLogin,
  roles,
  defaults,
  open,
  onOpenChange,
}: {
  garageId: string;
  staffId: string;
  hasLogin: boolean;
  roles: { id: string; name: string }[];
  defaults: GarageMemberInput;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<GarageMemberInput>({ resolver: zodResolver(garageMemberSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const { register, control, handleSubmit, setError: setFieldError, formState } = form;
  const errors = formState.errors;

  function submit(values: GarageMemberInput) {
    setError(null);
    startTransition(async () => {
      const r = await saveGarageMember(garageId, staffId, values);
      if (!r.ok) {
        const fields = Object.entries((r.fieldErrors as FieldErrors) ?? {});
        for (const [k, m] of fields) setFieldError(k as keyof GarageMemberInput, { message: m[0] });
        if (!fields.length) setError(r.message);
        return;
      }
      toast.success(r.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit {defaults.name}</DialogTitle>
          <DialogDescription>Saved straight away and recorded in the garage&apos;s history.</DialogDescription>
        </DialogHeader>
        <form id="garage-member-form" method="post" noValidate onSubmit={handleSubmit(submit)} className="flex flex-col gap-4">
          <FormField label="Full Name" required error={errors.name?.message}>
            {(p) => <Input {...p} {...register("name")} autoComplete="off" />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Mobile" required error={errors.phone?.message}>
              {(p) => <Input {...p} {...register("phone")} inputMode="tel" placeholder="98290 12345" />}
            </FormField>
            <FormField label="Status" required error={errors.status?.message}>
              {(p) => (
                <FormSelect
                  {...p}
                  control={control}
                  name="status"
                  options={[
                    { value: "active", label: "Active" },
                    { value: "disabled", label: "Inactive" },
                  ]}
                />
              )}
            </FormField>
          </div>
          <FormField
            label="Email"
            required={hasLogin}
            error={errors.email?.message}
            help={hasLogin ? "Their sign-in ID. Changing it changes how they sign in; their password stays the same." : undefined}
          >
            {(p) => <Input {...p} {...register("email")} type="email" autoComplete="off" />}
          </FormField>
          <FormField label="Role" required error={errors.roleId?.message}>
            {(p) => <FormSelect {...p} control={control} name="roleId" options={roles.map((r) => ({ value: r.id, label: r.name }))} />}
          </FormField>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="garage-member-form" disabled={pending}>
            {pending ? "Saving…" : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Branch ----------

/** Overview → Branches row action: edit a branch's contacts, GSTIN and address. */
export function EditBranchButton(props: { garageId: string; branchId: string; locations: LocationOptions; defaults: GarageBranchInput }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${props.defaults.name}`} onClick={() => setOpen(true)}>
        <Pencil />
      </Button>
      <Presence open={open}>{(o) => <BranchSheet {...props} open={o} onOpenChange={setOpen} />}</Presence>
    </>
  );
}

function BranchSheet({
  garageId,
  branchId,
  locations,
  defaults,
  open,
  onOpenChange,
}: {
  garageId: string;
  branchId: string;
  locations: LocationOptions;
  defaults: GarageBranchInput;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<GarageBranchInput>({ resolver: zodResolver(garageBranchSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const { register, control, handleSubmit, setValue, setError, formState } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(open && formState.isDirty && !pending);
  const close = unsaved.guardOpenChange(onOpenChange);
  const stateId = useWatch({ control, name: "stateId" });
  const stateOptions = useMemo(() => locations.states.map((s) => ({ value: s.id, label: s.name })), [locations.states]);
  const cityOptions = useMemo(() => locations.cities.filter((c) => c.stateId === stateId).map((c) => ({ value: c.id, label: c.name })), [locations.cities, stateId]);

  function submit(values: GarageBranchInput) {
    startTransition(async () => {
      const r = await saveGarageBranch(garageId, branchId, values);
      if (!r.ok) {
        for (const [k, m] of Object.entries((r.fieldErrors as FieldErrors) ?? {})) setError(k as keyof GarageBranchInput, { message: m[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:600px]">
        <SheetHeader>
          <SheetTitle>Edit Branch</SheetTitle>
          <SheetDescription>Saved straight away and recorded in the garage&apos;s history.</SheetDescription>
        </SheetHeader>
        <form id="garage-branch-form" method="post" noValidate onSubmit={handleSubmit(submit)} className="flex flex-col gap-5 px-6 pb-6">
          <FormField label="Branch Name" required error={errors.name?.message}>
            {(p) => <Input {...p} {...register("name")} autoComplete="off" placeholder="Main Branch · Jaipur" />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Phone" error={errors.phone?.message}>
              {(p) => <Input {...p} {...register("phone")} inputMode="tel" placeholder="0141 2345678" />}
            </FormField>
            <FormField label="Email" error={errors.email?.message}>
              {(p) => <Input {...p} {...register("email")} type="email" autoComplete="off" />}
            </FormField>
          </div>
          <FormField label="GSTIN" error={errors.gstin?.message} help="The branch's own GSTIN, when it's registered in another state.">
            {(p) => <Input {...p} {...register("gstin")} className="font-mono uppercase" maxLength={15} autoComplete="off" />}
          </FormField>
          <FormField label="Address" required error={errors.addressLine1?.message}>
            {(p) => <Input {...p} {...register("addressLine1")} placeholder="Plot 14, Tonk Road" />}
          </FormField>
          <Input aria-label="Address line 2" {...register("addressLine2")} placeholder="Area, landmark" />
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="State" required error={errors.stateId?.message}>
              {(p) => (
                <Controller
                  control={control}
                  name="stateId"
                  render={({ field }) => (
                    <ComboboxInput
                      {...p}
                      value={field.value}
                      onBlur={field.onBlur}
                      onChange={(val) => {
                        field.onChange(val);
                        setValue("cityId", "", { shouldDirty: true });
                      }}
                      options={stateOptions}
                      placeholder="Search states"
                    />
                  )}
                />
              )}
            </FormField>
            <FormField label="City" error={errors.cityId?.message}>
              {(p) => (
                <Controller
                  control={control}
                  name="cityId"
                  render={({ field }) => (
                    <ComboboxInput
                      {...p}
                      value={field.value ?? ""}
                      onBlur={field.onBlur}
                      onChange={field.onChange}
                      options={cityOptions}
                      disabled={!stateId}
                      placeholder={stateId ? "Search cities" : "Choose a state first"}
                    />
                  )}
                />
              )}
            </FormField>
            <FormField label="PIN Code" error={errors.pincode?.message}>
              {(p) => <Input {...p} {...register("pincode")} inputMode="numeric" maxLength={6} className="tabular-nums" />}
            </FormField>
          </div>
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" form="garage-branch-form" disabled={pending}>
            {pending ? "Saving…" : "Save Changes"}
          </Button>
        </SheetFooter>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}
