"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Camera, LogOut, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { FormField } from "@/components/forms/form-field";
import { FormDatePicker, FormSelect } from "@/components/forms/fields";
import { useImageUpload } from "@/components/forms/image-slot";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { IMAGE_TYPES, UPLOAD_MAX_BYTES } from "@bms-carvolf/core/lib/images";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { changeMyPassword, removeMyPhoto, signOutOtherDevices, updateMyProfile, uploadMyPhoto } from "@bms-carvolf/core/features/account/profile-actions";
import { GENDER_LABELS, GENDERS, passwordChangeSchema, profileSchema, type PasswordChangeInput, type ProfileInput } from "@bms-carvolf/core/features/account/schemas";
import { PHOTO_MAX_BYTES } from "@bms-carvolf/utils/image-fit";

export const GENDER_OPTIONS = [{ value: "", label: "Not set" }, ...GENDERS.map((g) => ({ value: g, label: GENDER_LABELS[g] }))];

/** Square photo with Upload/Replace and Remove; initials when there's none. */
export function ProfilePhoto({ name, image }: { name: string; image: string | null }) {
  const { input, pending, onPick, onRemove } = useImageUpload({ types: IMAGE_TYPES, maxBytes: UPLOAD_MAX_BYTES, fitBytes: PHOTO_MAX_BYTES, upload: uploadMyPhoto, remove: removeMyPhoto });
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
  return (
    <div className="flex items-center gap-4">
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- user-uploaded photo from storage
        <img src={image} alt={`Photo of ${name}`} className="size-16 shrink-0 rounded-md border border-border object-cover" />
      ) : (
        <span aria-hidden className="flex size-16 shrink-0 items-center justify-center rounded-md bg-primary text-lg font-medium text-primary-foreground">
          {initials}
        </span>
      )}
      <div className="flex flex-col gap-1.5">
        <input ref={input} type="file" accept={IMAGE_TYPES.join(",")} className="sr-only" aria-label="Upload profile photo" tabIndex={-1} onChange={(e) => onPick(e.target.files?.[0])} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => input.current?.click()}>
            <Camera />
            {pending ? "Uploading…" : image ? "Change Photo" : "Upload Photo"}
          </Button>
          {image && (
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onRemove}>
              <Trash2 />
              Remove
            </Button>
          )}
        </div>
        <span className="text-xs text-muted-foreground">PNG, JPG or WebP; larger photos are reduced to 256 KB.</span>
      </div>
    </div>
  );
}

type Result = { ok: boolean; message?: string; fieldErrors?: Record<string, string[]> };

/** Name, mobile and recovery email; the sign-in email is shown read-only because it's the ID. */
export function PersonalDetailsForm({ defaults, email, emailHelp, mobileRequired, showDepartment = true }: { defaults: ProfileInput; email: string; emailHelp: string; mobileRequired: boolean; showDepartment?: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<ProfileInput>({ resolver: zodResolver(profileSchema, undefined, { raw: true }) as never, defaultValues: defaults });
  const { register, handleSubmit, setError, formState, reset } = form;
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);

  function submit(values: ProfileInput) {
    startTransition(async () => {
      const r: Result = await updateMyProfile(values);
      if (!r.ok) {
        for (const [k, m] of Object.entries(r.fieldErrors ?? {})) setError(k as keyof ProfileInput, { message: m[0] });
        toast.error(r.message ?? "Couldn't save. Try again.");
        return;
      }
      toast.success(r.message ?? "Saved.");
      reset(values);
      router.refresh();
    });
  }

  return (
    <form method="post" noValidate onSubmit={handleSubmit(submit)} className="flex flex-col gap-4">
      <FormField label="Full Name" required error={errors.name?.message}>
        {(p) => <Input {...p} {...register("name")} autoComplete="name" />}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Mobile" required={mobileRequired} error={errors.phone?.message}>
          {(p) => <Input {...p} {...register("phone")} inputMode="tel" autoComplete="tel" placeholder="98765 43210" />}
        </FormField>
        <FormField label="Email" help={emailHelp}>
          {(p) => <Input {...p} value={email} readOnly disabled />}
        </FormField>
      </div>
      <FormField label="Recovery Email" help="A second email to confirm it's you if you lose access. Must differ from your sign-in email." error={errors.recoveryEmail?.message}>
        {(p) => <Input {...p} {...register("recoveryEmail")} type="email" inputMode="email" autoComplete="off" placeholder="name@gmail.com" />}
      </FormField>
      <PersonalFields form={form} showDepartment={showDepartment} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending || !formState.isDirty}>
          {pending ? "Saving…" : "Save Changes"}
        </Button>
      </div>
      {unsaved.dialog}
    </form>
  );
}

type PersonalForm = { dateOfBirth?: string; gender?: string; department?: string; bio?: string };

/**
 * Date of birth, gender, department and about: shared by My Profile and Admin Users. Console admins
 * have no department (their console role says what they do), so the console hides it; a value
 * saved before stays as it is.
 */
export function PersonalFields<T extends PersonalForm>({ form, showDepartment = true }: { form: ReturnType<typeof useForm<T>>; showDepartment?: boolean }) {
  const f = form as unknown as ReturnType<typeof useForm<PersonalForm>>;
  const errors = f.formState.errors;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <FormField label="Date of Birth" error={errors.dateOfBirth?.message}>
          {(p) => <FormDatePicker {...p} control={f.control} name="dateOfBirth" fromYear={1940} toYear={new Date().getFullYear() - 14} />}
        </FormField>
        <FormField label="Gender" error={errors.gender?.message}>
          {(p) => <FormSelect {...p} control={f.control} name="gender" options={GENDER_OPTIONS} />}
        </FormField>
        {showDepartment && (
          <FormField label="Department" error={errors.department?.message}>
            {(p) => <Input {...p} {...f.register("department")} maxLength={80} placeholder="Operations" />}
          </FormField>
        )}
      </div>
      <FormField label="About" error={errors.bio?.message} help="A line or two your team sees on your profile.">
        {(p) => <Textarea {...p} {...f.register("bio")} rows={2} maxLength={500} placeholder="Handles garage onboarding for Pune and Mumbai." />}
      </FormField>
    </>
  );
}

const EMPTY_PASSWORD: PasswordChangeInput = { current: "", password: "", confirm: "" };

/** Current password, then the new one twice. Clears itself after saving (it holds secrets). */
export function ChangePasswordForm() {
  const [pending, startTransition] = useTransition();
  const form = useForm<PasswordChangeInput>({ resolver: zodResolver(passwordChangeSchema, undefined, { raw: true }) as never, defaultValues: EMPTY_PASSWORD });
  const { register, handleSubmit, setError, formState, reset } = form;
  const errors = formState.errors;

  function submit(values: PasswordChangeInput) {
    startTransition(async () => {
      const r: Result = await changeMyPassword(values);
      if (!r.ok) {
        for (const [k, m] of Object.entries(r.fieldErrors ?? {})) setError(k as keyof PasswordChangeInput, { message: m[0] });
        if (!r.fieldErrors) toast.error(r.message ?? "Couldn't change the password. Try again.");
        return;
      }
      reset(EMPTY_PASSWORD);
      toast.success(r.message ?? "Password changed.");
    });
  }

  return (
    <form method="post" noValidate onSubmit={handleSubmit(submit)} className="flex flex-col gap-4">
      <FormField label="Current Password" required error={errors.current?.message}>
        {(p) => <Input {...p} {...register("current")} type="password" autoComplete="current-password" />}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="New Password" required error={errors.password?.message} help="At least 8 characters.">
          {(p) => <Input {...p} {...register("password")} type="password" autoComplete="new-password" />}
        </FormField>
        <FormField label="Confirm New Password" required error={errors.confirm?.message}>
          {(p) => <Input {...p} {...register("confirm")} type="password" autoComplete="new-password" />}
        </FormField>
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">Other devices are signed out; this one stays signed in.</p>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Change Password"}
        </Button>
      </div>
    </form>
  );
}

/** Ends every other session for this login. */
export function SignOutOthersButton({ count }: { count: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [left, setLeft] = useState(count);
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending || left === 0}
      onClick={() =>
        startTransition(async () => {
          const r: Result = await signOutOtherDevices();
          if (!r.ok) {
            toast.error(r.message ?? "Couldn't sign out other devices.");
            return;
          }
          setLeft(0);
          toast.success(r.message ?? "Signed out.");
          router.refresh();
        })
      }
    >
      <LogOut />
      {pending ? "Signing Out…" : "Sign Out Other Devices"}
    </Button>
  );
}
