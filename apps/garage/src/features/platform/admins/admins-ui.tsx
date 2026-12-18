"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Copy, MoreHorizontal, UserCog, UserPlus } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import {PresenceFor, useKept } from "@bms-carvolf/ui/presence-for";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@bms-carvolf/ui/dropdown-menu";
import { Input } from "@bms-carvolf/ui/input";
import { PLATFORM_AREAS, type PlatformArea } from "@bms-carvolf/config/modules";
import { formatDate } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { inviteAdmin, resendAdminInvite, setAdminStatus, updateAdmin } from "@bms-carvolf/core/features/platform/admins/actions";
import { ResetMfaDialog } from "./reset-mfa-dialog";
import { PersonalFields } from "@/features/account/profile-forms";
import { GENDERS } from "@bms-carvolf/core/features/account/schemas";
import type { AdminFormOptions, AdminRow } from "@bms-carvolf/core/features/platform/admins/queries";
import { ADMIN_ROLE_LABELS, ADMIN_ROLES, AREA_LABELS, inviteAdminSchema, updateAdminSchema, type InviteAdminInput, type InviteLink, type UpdateAdminInput } from "@bms-carvolf/core/features/platform/admins/schemas";
import { recordStatus, markerColor } from "@bms-carvolf/core/config/status";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";

const ROLE_OPTIONS = ADMIN_ROLES.map((r) => ({ value: r, label: ADMIN_ROLE_LABELS[r] }));

/** One-time set-password link. Shown once; the dialog forgets it when closed. */
function InviteLinkDialog({ name, link, onClose }: { name: string; link: InviteLink | null; onClose: () => void }) {
  // Keep showing the last value while the dialog fades out after it is cleared.
  const keptLink = useKept(link);
  return (
    <Dialog open={link !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Console Access for {name}</DialogTitle>
          <DialogDescription>{keptLink?.message}</DialogDescription>
        </DialogHeader>
        {keptLink?.url && (
          <div className="flex gap-2">
            <Input aria-label="Set-password keptLink" readOnly value={keptLink.url} className="font-mono" onFocus={(e) => e.currentTarget.select()} />
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(keptLink.url!);
                  toast.success("Link copied.");
                } catch {
                  toast.error("Couldn't copy. Select the keptLink and copy it manually.");
                }
              }}
            >
              <Copy />
              Copy Link
            </Button>
          </div>
        )}
        {keptLink?.url && <p className="text-xs text-muted-foreground">The keptLink isn&apos;t shown again. Use Resend Invite for a new one.</p>}
        <DialogFooter>
          <DialogClose asChild><Button>Done</Button></DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AreaPicker({ control, disabled, fixed }: { control: Control<{ areas: PlatformArea[] }>; disabled: boolean; fixed?: PlatformArea[] }) {
  return (
    <Controller
      control={control}
      name="areas"
      render={({ field }) => (
        <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
          {PLATFORM_AREAS.map((a) => {
            const checked = fixed ? fixed.includes(a.key) : disabled || (field.value ?? []).includes(a.key);
            return (
              <label key={a.key} className="flex min-h-10 items-center gap-2 text-sm text-foreground">
                <Checkbox
                  checked={checked}
                  disabled={disabled || Boolean(fixed)}
                  onCheckedChange={(v) => {
                    const current = new Set(field.value ?? []);
                    if (v) current.add(a.key);
                    else current.delete(a.key);
                    field.onChange(PLATFORM_AREAS.map((x) => x.key).filter((k) => current.has(k)));
                  }}
                />
                {a.label}
              </label>
            );
          })}
        </div>
      )}
    />
  );
}

function AccessFields({ control, error, options }: { control: Control<InviteAdminInput> | Control<UpdateAdminInput>; error?: string; options: AdminFormOptions }) {
  const c = control as unknown as Control<{ role: string; areas: PlatformArea[]; platformRoleId: string }>;
  const role = useWatch({ control: c, name: "role" });
  const roleId = useWatch({ control: c, name: "platformRoleId" });
  const consoleRole = role === "admin" ? options.roles.find((r) => r.id === roleId) : undefined;
  const roleOptions = [{ value: "", label: "None: tick areas below" }, ...options.roles.map((r) => ({ value: r.id, label: r.name }))];
  return (
    <>
      <FormField label="Role" required help={role === "super_admin" ? "Opens every area and manages admins." : "Opens only the areas ticked below."}>
        {(p) => <FormSelect {...p} control={c} name="role" options={ROLE_OPTIONS} />}
      </FormField>
      {role === "admin" && (
        <FormField label="Console Role" help={options.roles.length ? "Its areas apply, and follow when a Super Admin edits the role." : "Create roles in Console Settings → Roles."}>
          {(p) => <FormSelect {...p} control={c} name="platformRoleId" options={roleOptions} disabled={options.roles.length === 0} />}
        </FormField>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium text-foreground">Areas{consoleRole ? ` (from ${consoleRole.name})` : ""}</legend>
        <AreaPicker control={c as unknown as Control<{ areas: PlatformArea[] }>} disabled={role === "super_admin"} fixed={consoleRole?.areas} />
        {error && <p className="text-sm text-destructive">{error}</p>}
      </fieldset>
    </>
  );
}

export function InviteAdminButton({ options }: { options: AdminFormOptions }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ name: string; link: InviteLink } | null>(null);
  const [pending, startTransition] = useTransition();
  const form = useForm<InviteAdminInput>({
    resolver: zodResolver(inviteAdminSchema, undefined, { raw: true }) as never,
    defaultValues: { name: "", email: "", phone: "", recoveryEmail: "", role: "admin", platformRoleId: "", areas: [] },
  });
  const { register, handleSubmit, control, formState, setError, reset } = form;
  const e = formState.errors;

  function close() {
    setOpen(false);
    reset();
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <UserPlus />
        Invite Admin
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Invite Admin</DialogTitle>
            <DialogDescription>You get a one-time link to send them. They choose their own password.</DialogDescription>
          </DialogHeader>
          <form
            id="invite-admin-form"
            method="post"
            noValidate
            className="flex flex-col gap-4"
            onSubmit={handleSubmit((v) =>
              startTransition(async () => {
                const r = await inviteAdmin(v);
                if (!r.ok) {
                  for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof InviteAdminInput, { message: messages[0] });
                  toast.error(r.message);
                  return;
                }
                setResult({ name: v.name, link: r.data });
                close();
                router.refresh();
              }),
            )}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Name" required error={e.name?.message}>
                {(p) => <Input {...p} {...register("name")} placeholder="Priya Sharma" autoComplete="off" />}
              </FormField>
              <FormField label="Email" required error={e.email?.message} help="Their sign-in ID">
                {(p) => <Input {...p} {...register("email")} type="email" placeholder="priya@carvolf.in" autoComplete="off" />}
              </FormField>
            </div>
            <ContactFields register={register as never} errors={e} />
            <AccessFields control={control} error={e.areas?.message} options={options} />
          </form>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button type="submit" form="invite-admin-form" disabled={pending}>
              {pending ? "Inviting…" : "Invite Admin"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <InviteLinkDialog name={result?.name ?? ""} link={result?.link ?? null} onClose={() => setResult(null)} />
    </>
  );
}

/** Mobile and recovery email, shared by the invite and edit forms. */
function ContactFields({
  register,
  errors,
}: {
  register: (name: "phone" | "recoveryEmail") => Record<string, unknown>;
  errors: { phone?: { message?: string }; recoveryEmail?: { message?: string } };
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FormField label="Mobile" error={errors.phone?.message} help="How CarVolf reaches them">
        {(p) => <Input {...p} {...register("phone")} inputMode="tel" placeholder="98765 43210" autoComplete="off" />}
      </FormField>
      <FormField label="Recovery Email" error={errors.recoveryEmail?.message} help="Second email to confirm it's them before a reset">
        {(p) => <Input {...p} {...register("recoveryEmail")} type="email" placeholder="priya.sharma@gmail.com" autoComplete="off" />}
      </FormField>
    </div>
  );
}

function EditAccessDialog({ row, open, onClose, options }: { row: AdminRow; open: boolean; onClose: () => void; options: AdminFormOptions }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<UpdateAdminInput>({
    resolver: zodResolver(updateAdminSchema, undefined, { raw: true }) as never,
    defaultValues: {
      name: row.name,
      phone: row.phone ? formatMobile(row.phone) : "",
      recoveryEmail: row.recoveryEmail ?? "",
      dateOfBirth: row.dateOfBirth ?? "",
      gender: (GENDERS as readonly string[]).includes(row.gender ?? "") ? (row.gender as (typeof GENDERS)[number]) : "",
      department: row.department ?? "",
      bio: row.bio ?? "",
      role: row.role,
      platformRoleId: row.platformRoleId ?? "",
      areas: row.areas,
    },
  });
  const { register, handleSubmit, control, formState, setError } = form;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit {row.name}</DialogTitle>
          <DialogDescription>{row.email}</DialogDescription>
        </DialogHeader>
        <form
          id="edit-admin-form"
          method="post"
          noValidate
          className="flex max-h-[65vh] flex-col gap-4 overflow-y-auto pr-1"
          onSubmit={handleSubmit((v) =>
            startTransition(async () => {
              const r = await updateAdmin(row.id, v);
              if (!r.ok) {
                for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as keyof UpdateAdminInput, { message: messages[0] });
                toast.error(r.message);
                return;
              }
              toast.success(r.message ?? "Saved.");
              onClose();
              router.refresh();
            }),
          )}
        >
          <FormField label="Name" required error={formState.errors.name?.message}>
            {(p) => <Input {...p} {...register("name")} autoComplete="off" />}
          </FormField>
          <ContactFields register={register as never} errors={formState.errors} />
          <PersonalFields form={form} showDepartment={false} />
          <AccessFields control={control} error={formState.errors.areas?.message} options={options} />
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="edit-admin-form" disabled={pending}>
            {pending ? "Saving…" : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatusDialog({ row, open, onClose }: { row: AdminRow; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const disabling = row.status !== "disabled";
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{disabling ? `Disable console access for ${row.name}?` : `Enable console access for ${row.name}?`}</DialogTitle>
          <DialogDescription>
            {disabling
              ? "They can't open the console from their next request. Their login stays, so any garage work they do is unaffected."
              : row.hasPassword
                ? "They can open the console again with their existing password."
                : "They haven't set a password yet, so they return to Invited. Resend the invite afterwards."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button
            variant={disabling ? "destructive" : "default"}
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const r = await setAdminStatus(row.id, disabling ? "disabled" : "active");
                if (!r.ok) {
                  toast.error(r.message);
                  return;
                }
                toast.success(r.message ?? "Saved.");
                onClose();
                router.refresh();
              })
            }
          >
            {disabling ? "Disable Access" : "Enable Access"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const col = columnHelper<AdminRow>();

export function AdminsTable({ rows, filtered, canManage, selfUserId, options }: { rows: AdminRow[]; filtered: boolean; canManage: boolean; selfUserId: string; options: AdminFormOptions }) {
  const router = useRouter();
  const [editing, setEditing] = useState<AdminRow | null>(null);
  const [statusFor, setStatusFor] = useState<AdminRow | null>(null);
  const [mfaFor, setMfaFor] = useState<AdminRow | null>(null);
  const [link, setLink] = useState<{ name: string; link: InviteLink } | null>(null);
  const [, startTransition] = useTransition();

  const columns = useMemo<Columns<AdminRow>>(() => {
    function resend(row: AdminRow) {
      startTransition(async () => {
        const r = await resendAdminInvite(row.id);
        if (!r.ok) {
          toast.error(r.message);
          return;
        }
        setLink({ name: row.name, link: r.data });
        router.refresh();
      });
    }
    const base: Columns<AdminRow> = [
      col.accessor("name", {
        header: "Name",
        cell: ({ row }) => (
          <div>
            <div className="flex items-center gap-2 text-sm font-medium">
              {row.original.name}
              {row.original.userId === selfUserId && <StatusBadge tone={markerColor}>You</StatusBadge>}
            </div>
            <div className="text-xs text-muted-foreground">{row.original.email}</div>
          </div>
        ),
      }),
      col.accessor("phone", {
        header: "Mobile",
        cell: ({ row }) => (row.original.phone ? <span className="tabular-nums whitespace-nowrap">{formatMobile(row.original.phone)}</span> : <span className="text-muted-foreground">Not set</span>),
      }),
      col.accessor("recoveryEmail", {
        header: "Recovery Email",
        cell: ({ row }) => (row.original.recoveryEmail ? <span className="break-all">{row.original.recoveryEmail}</span> : <span className="text-muted-foreground">Not set</span>),
      }),
      col.accessor("role", { header: "Role", cell: ({ row }) => ADMIN_ROLE_LABELS[row.original.role] }),
      col.accessor("areas", {
        header: "Areas",
        cell: ({ row }) =>
          row.original.role === "super_admin" ? (
            <span className="text-muted-foreground">All areas</span>
          ) : (
            <div className="flex max-w-md flex-wrap gap-1">
              {row.original.areas.map((a) => (
                <StatusBadge key={a} tone={markerColor}>
                  {AREA_LABELS[a] ?? a}
                </StatusBadge>
              ))}
            </div>
          ),
      }),
      col.accessor("status", {
        header: "Status",
        cell: ({ row }) => (
          <div>
            <StatusBadge tone={recordStatus[row.original.status].color}>{recordStatus[row.original.status].label}</StatusBadge>
            {row.original.status === "invited" && row.original.hasPassword && <div className="mt-1 text-xs text-muted-foreground">Password set</div>}
            {row.original.status === "active" && (
              <div className="mt-1 text-xs text-muted-foreground">{row.original.twoFactorEnabled ? "Two-step sign-in on" : "Two-step sign-in not set up"}</div>
            )}
          </div>
        ),
      }),
      col.accessor("createdAt", {
        header: "Added",
        cell: ({ row }) => (
          <div>
            <div className="tabular-nums">{formatDate(row.original.createdAt)}</div>
            {row.original.invitedByName && <div className="text-xs text-muted-foreground">by {row.original.invitedByName}</div>}
          </div>
        ),
      }),
    ];
    if (!canManage) return base;
    return [
      ...base,
      col.display({
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => {
          const r = row.original;
          const self = r.userId === selfUserId;
          if (self) return null;
          return (
            <div className="flex justify-end">
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setEditing(r)}>Edit</DropdownMenuItem>
                  {r.status === "invited" && <DropdownMenuItem onClick={() => resend(r)}>{r.hasPassword ? "Activate Access" : "Resend Invite"}</DropdownMenuItem>}
                  {r.twoFactorEnabled && r.userId !== selfUserId && <DropdownMenuItem onClick={() => setMfaFor(r)}>Reset Two-Step Sign-In</DropdownMenuItem>}
                  <DropdownMenuSeparator />
                  {r.status === "disabled" ? (
                    <DropdownMenuItem onClick={() => setStatusFor(r)}>Enable Access</DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem variant="destructive" onClick={() => setStatusFor(r)}>
                      Disable Access
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      }),
    ];
  }, [canManage, selfUserId, router]);

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption="Console admins"
        meta={{ name: { sortKey: "name" }, role: { sortKey: "role" }, status: { sortKey: "status" }, createdAt: { sortKey: "added" }, actions: { className: "w-16" } }}
        empty={
          filtered ? (
            <EmptyState icon={UserCog} title="No admins match" description="Try another name or email, or clear the filters." action={<ClearFiltersButton />} />
          ) : (
            <EmptyState icon={UserCog} title="No admins yet" description={canManage ? "Invite the people who run CarVolf with you." : "Super Admins invite console admins."} />
          )
        }
      />
      <PresenceFor value={editing}>{(row, o) => <EditAccessDialog row={row} open={o} onClose={() => setEditing(null)} options={options} />}</PresenceFor>
      <PresenceFor value={statusFor}>{(row, o) => <StatusDialog row={row} open={o} onClose={() => setStatusFor(null)} />}</PresenceFor>
      <PresenceFor value={mfaFor}>{(row, o) => <ResetMfaDialog row={row} open={o} onClose={() => setMfaFor(null)} />}</PresenceFor>
      <InviteLinkDialog name={link?.name ?? ""} link={link?.link ?? null} onClose={() => setLink(null)} />
    </>
  );
}
