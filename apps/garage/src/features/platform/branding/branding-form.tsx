"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Logo } from "@/components/brand/logo";
import { FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { saveBranding } from "@bms-carvolf/core/features/platform/branding/actions";
import { brandingSchema, type BrandingInput } from "@bms-carvolf/core/features/platform/branding/schemas";

/* "seal" (the old artwork option) prints like "wordmark" now: Powered by + the brand logo. */
const STYLE_OPTIONS = [
  { value: "wordmark", label: "Powered by + logo" },
  { value: "text", label: "Text only" },
];

/** Console → Branding → Powered by CarVolf: what prints under the thank-you on every document. */
export type BrandingPreview = {
  /** The real CarVolf garage, or null when it doesn't exist (local databases). */
  garage: { name: string; address: string | null; gstin: string | null; icon: string | null; cover: string | null } | null;
  /** Super Admin defaults, used when the garage has no icon or cover of its own. */
  defaultIcon: string | null;
  defaultCover: string | null;
  /** Uploaded brand logo for light backgrounds, else the built-in one. */
  logoSrc: string | null;
};

export function BrandingForm({ defaults, canEdit, preview }: { defaults: BrandingInput; canEdit: boolean; preview: BrandingPreview }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const initial = { ...defaults, variant: defaults.variant === "seal" ? "wordmark" : defaults.variant } as BrandingInput;
  const { register, handleSubmit, control, formState, setError, reset } = useForm<BrandingInput>({
    resolver: zodResolver(brandingSchema, undefined, { raw: true }) as never,
    defaultValues: initial,
  });
  const e = formState.errors;
  const live = useWatch({ control }) as BrandingInput;
  const textOnly = live.variant === "text";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Powered by CarVolf</CardTitle>
        <CardDescription>Printed under &quot;For your trust&quot; on every garage document. Garages can&apos;t turn it off.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          method="post"
          noValidate
          className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
          onSubmit={handleSubmit((v) =>
            startTransition(async () => {
              const r = await saveBranding(v);
              if (!r.ok) {
                for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof BrandingInput, { message: messages[0] });
                toast.error(r.message);
                return;
              }
              toast.success(r.message ?? "Saved.");
              reset(v);
              router.refresh();
            }),
          )}
        >
          <fieldset disabled={!canEdit} className="flex flex-col gap-5">
            <FormField label="Style" required error={e.variant?.message}>
              {(p) => <FormSelect {...p} control={control} name="variant" options={STYLE_OPTIONS} disabled={!canEdit} />}
            </FormField>
            {textOnly && (
              <FormField label="Text" required error={e.text?.message}>
                {(p) => <Input {...p} {...register("text")} maxLength={40} />}
              </FormField>
            )}
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium text-foreground">Show On</span>
              <Controller
                control={control}
                name="showOnDocuments"
                render={({ field }) => (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={Boolean(field.value)} disabled={!canEdit} onCheckedChange={(v) => field.onChange(Boolean(v))} />
                    Printed documents
                  </label>
                )}
              />
              <Controller
                control={control}
                name="showOnPublicPages"
                render={({ field }) => (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={Boolean(field.value)} disabled={!canEdit} onCheckedChange={(v) => field.onChange(Boolean(v))} />
                    Public pages (vehicle QR page, shared invoice links)
                  </label>
                )}
              />
            </div>
            {canEdit && (
              <div>
                <Button type="submit" disabled={pending || !formState.isDirty}>
                  {pending ? "Saving…" : "Save"}
                </Button>
              </div>
            )}
          </fieldset>

          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-foreground">Preview</span>
            <PreviewDocument preview={preview} seal={live} />
            {!preview.garage && <span className="text-xs text-muted-foreground">No CarVolf garage (code CARVOLF) in this database, so sample details show.</span>}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** The CarVolf garage's letterhead and document foot, as garages' documents print them. */
function PreviewDocument({ preview, seal }: { preview: BrandingPreview; seal: BrandingInput }) {
  const g = preview.garage;
  const icon = g?.icon ?? preview.defaultIcon;
  const cover = g?.cover ?? preview.defaultCover;
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-white text-[#202020]">
      {cover && (
        // eslint-disable-next-line @next/next/no-img-element -- garage cover from storage
        <img src={cover} alt="" className="h-16 w-full object-cover" />
      )}
      <div className="flex flex-col gap-4 p-4">
        <div className="flex items-center gap-3">
          {icon ? (
            // eslint-disable-next-line @next/next/no-img-element -- garage icon from storage
            <img src={icon} alt="" className="h-10 w-20 shrink-0 object-contain" />
          ) : (
            <Logo className="w-20 shrink-0" />
          )}
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-semibold">{g?.name ?? "CarVolf Garage"}</span>
            <span className="truncate text-xs text-muted-foreground">{g?.address ?? "Address of the garage"}</span>
            {(g?.gstin ?? !g) && <span className="text-xs font-semibold">GSTIN {g?.gstin ?? "08ABCDE1234F1Z0"}</span>}
          </div>
        </div>
        <div className="flex items-end justify-between gap-3 border-t border-border pt-3">
          <div className="flex flex-col gap-1">
            <span className="text-[10px] tracking-[0.3em]">FOR YOUR TRUST</span>
            {seal.showOnDocuments ? (
              seal.variant === "text" ? (
                <span className="text-[10px] text-muted-foreground">{seal.text?.trim() || "Powered by CarVolf"}</span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <span className="text-[10px] text-muted-foreground">Powered by</span>
                  {preview.logoSrc ? (
                    // eslint-disable-next-line @next/next/no-img-element -- uploaded brand logo
                    <img src={preview.logoSrc} alt="CarVolf" className="h-7 w-auto max-w-20 object-contain" />
                  ) : (
                    <Logo className="w-14" />
                  )}
                </span>
              )
            ) : (
              <span className="text-[10px] text-muted-foreground">Seal hidden</span>
            )}
          </div>
          <span className="border-t border-[#0759BD] pt-1 text-[10px] text-muted-foreground">Authorized Signatory</span>
        </div>
      </div>
    </div>
  );
}
