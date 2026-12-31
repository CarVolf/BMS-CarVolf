"use client";

import Link from "next/link";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Select } from "@base-ui/react/select";
import { Check, ChevronDown, ChevronLeft, CircleAlert, Clock, X } from "lucide-react";
import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import type { Loaded } from "@/data/api";
import type { AppointmentStatus } from "@/data/types";
import { STATUS_LABEL } from "@/lib/appointment";
import { initials } from "@/lib/format";
import { displayRegistration } from "@/lib/validation";

/** The number plate: the app's signature. `size` is its text size in px. */
export function Plate({ registration, size = 20 }: { registration: string; size?: number }) {
  return (
    <span className="inline-flex shrink-0 items-stretch overflow-hidden border-ink bg-surface" style={{ fontSize: size, borderWidth: "0.09em", borderRadius: "0.28em" }}>
      <span aria-hidden className="flex w-[1em] flex-col items-center justify-end gap-[0.2em] bg-plate pb-[0.2em] text-surface">
        <span className="size-[0.4em] rounded-full border border-surface/70" />
        <span className="font-semibold leading-none" style={{ fontSize: "0.36em" }}>IND</span>
      </span>
      <span className="num whitespace-nowrap px-[0.45em] font-bold leading-[1.65] tracking-[0.03em]">{displayRegistration(registration) || " "}</span>
    </span>
  );
}

/** Screen title with an optional Back link. */
export function PageTitle({ title, back }: { title: string; back?: { href: string; label: string } }) {
  return (
    <header className="flex items-center gap-1 pb-5">
      {back && (
        <Link href={back.href} aria-label={`Back to ${back.label}`} className="-ml-3 grid size-11 place-items-center rounded-full hover:bg-muted">
          <ChevronLeft aria-hidden />
        </Link>
      )}
      <h1 className="min-w-0 text-[24px] leading-[30px]">{title}</h1>
    </header>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="mb-2.5 mt-7 text-[16px]">{children}</h2>;
}

export function Initials({ name, large }: { name: string; large?: boolean }) {
  return (
    <span aria-hidden className={`grid shrink-0 place-items-center rounded-xl bg-muted font-bold ${large ? "size-16 text-[20px]" : "size-12"}`}>
      {initials(name)}
    </span>
  );
}

const TAGS: Record<AppointmentStatus, { tone: string; icon: typeof Check }> = {
  requested: { tone: "bg-warn-soft text-warn", icon: Clock },
  confirmed: { tone: "bg-good-soft text-good", icon: Check },
  checked_in: { tone: "bg-good-soft text-good", icon: Check },
  declined: { tone: "bg-bad-soft text-bad", icon: X },
  cancelled: { tone: "bg-muted text-soft", icon: X },
  no_show: { tone: "bg-muted text-soft", icon: X },
};

export function StatusTag({ status }: { status: AppointmentStatus }) {
  const { tone, icon: Icon } = TAGS[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-semibold ${tone}`}>
      <Icon aria-hidden size={15} strokeWidth={2.5} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function ErrorText({ id, children }: { id?: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 flex items-start gap-1.5 px-5 text-[14px] leading-5 text-bad">
      <CircleAlert aria-hidden size={16} className="mt-0.5 shrink-0" />
      {children}
    </p>
  );
}

const LABEL = "mb-1.5 block px-5 text-[14px] font-medium";

export function TextField({ label, error, hint, lead, ...input }: { label: string; error?: string | null; hint?: string; lead?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <div className="field">
        {lead}
        <input id={id} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${id}-note` : undefined} {...input} />
      </div>
      {error ? <ErrorText id={`${id}-note`}>{error}</ErrorText> : hint && <p id={`${id}-note`} className="mt-1.5 px-5 text-[13px] leading-5 text-soft">{hint}</p>}
    </div>
  );
}

export function SelectField({ label, value, options, placeholder, onChange, error, disabled }: {
  label: string; value: string; options: readonly (string | { value: string; label: string })[]; placeholder: string; onChange: (v: string) => void; error?: string | null; disabled?: boolean;
}) {
  const items = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  const id = useId();
  return (
    <div>
      <Select.Root items={items} value={value || null} onValueChange={(v) => v && onChange(v)} disabled={disabled}>
        <Select.Label className={LABEL}>{label}</Select.Label>
        <Select.Trigger className="field justify-between data-disabled:bg-muted data-disabled:text-soft" aria-invalid={error ? true : undefined} aria-describedby={error ? id : undefined}>
          <Select.Value className="truncate data-placeholder:text-soft" placeholder={placeholder} />
          <Select.Icon><ChevronDown aria-hidden size={20} /></Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner className="z-50 outline-none" sideOffset={6} alignItemWithTrigger={false}>
            <Select.Popup className="w-(--anchor-width) rounded-card border border-line-strong bg-surface p-1.5 shadow-xl outline-none">
              <Select.List className="max-h-[min(320px,var(--available-height))] overflow-y-auto">
                {items.map((o) => (
                  <Select.Item key={o.value} value={o.value} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl px-3.5 outline-none data-highlighted:bg-muted">
                    <Select.ItemText>{o.label}</Select.ItemText>
                    <Select.ItemIndicator><Check aria-hidden size={18} /></Select.ItemIndicator>
                  </Select.Item>
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
      <ErrorText id={id}>{error}</ErrorText>
    </div>
  );
}

/** A single choice shown as pills. */
export function ChipGroup<T extends string>({ legend, hideLegend, name, options, value, onChange, className = "flex flex-wrap gap-2" }: {
  legend: string; hideLegend?: boolean; name: string; value: T | null; onChange: (v: T) => void; className?: string;
  options: readonly { value: T; label: ReactNode; disabled?: boolean; tall?: boolean }[];
}) {
  return (
    <fieldset className="min-w-0">
      <legend className={hideLegend ? "sr-only" : LABEL}>{legend}</legend>
      <div className={className}>
        {options.map((o) => (
          <label key={o.value} className={`chip relative ${o.tall ? "h-[62px] min-w-[60px] shrink-0 flex-col rounded-[20px]! px-2!" : ""}`}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} disabled={o.disabled} onChange={() => onChange(o.value)} className="absolute inset-0 cursor-pointer opacity-0" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Loading, error and ready, the same on every screen. */
export function Loadable<T>({ of, rows = 2, children }: { of: Loaded<T>; rows?: number; children: (data: T) => ReactNode }) {
  if (of.data !== undefined) return <>{children(of.data)}</>;
  if (of.error) {
    return (
      <div role="alert" className="card text-center">
        <p>{of.error}</p>
        <button type="button" className="btn btn-outline mt-4" onClick={of.retry}>Try Again</button>
      </div>
    );
  }
  return (
    <div role="status" aria-label="Loading" className="space-y-3">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="h-28 animate-pulse rounded-card bg-muted" />)}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card py-8 text-center">
      <h3 className="text-[17px]">{title}</h3>
      {children && <p className="mx-auto mt-1 max-w-[46ch] text-soft">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Asks before something that can't be undone. */
export function Confirm({ open, onOpenChange, title, text, confirm, keep, busy, error, onConfirm, children }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; text: string; confirm: string; keep: string; busy: boolean; error?: string | null; onConfirm: () => void; children?: ReactNode;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-40 bg-ink/50 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <AlertDialog.Popup className="fixed inset-x-3 bottom-3 z-40 rounded-[24px] bg-surface p-5 outline-none transition duration-150 data-ending-style:translate-y-3 data-ending-style:opacity-0 data-starting-style:translate-y-3 data-starting-style:opacity-0 sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[420px] sm:-translate-x-1/2 sm:-translate-y-1/2">
          <AlertDialog.Title className="text-[20px] leading-7">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-soft">{text}</AlertDialog.Description>
          {children && <div className="mt-4">{children}</div>}
          <ErrorText>{error}</ErrorText>
          <div className="mt-6 grid gap-2.5 sm:grid-cols-2">
            <AlertDialog.Close className="btn btn-outline px-3!">{keep}</AlertDialog.Close>
            <button type="button" className="btn btn-danger px-3!" disabled={busy} onClick={onConfirm}>{confirm}</button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
