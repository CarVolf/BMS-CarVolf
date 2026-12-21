"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Copy, KeyRound, Pencil, Plus, Power, PowerOff, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Presence } from "@bms-carvolf/ui/presence";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { deleteStaff, giveLoginAccess, setStaffStatus } from "@bms-carvolf/core/features/staff/actions";
import type { StaffFormOptions } from "@bms-carvolf/core/features/staff/queries";
import type { LoginLink, StaffInput } from "@bms-carvolf/core/features/staff/schemas";
import { StaffForm, type StaffFormRights } from "./staff-form";
import { useKept } from "@bms-carvolf/ui/presence-for";

/** Shows a one-time set-password link (or the "already has a password" note) once. */
export function LoginLinkDialog({ name, link, onClose }: { name: string; link: LoginLink | null; onClose: () => void }) {
  // Keep showing the last value while the dialog fades out after it is cleared.
  const keptLink = useKept(link);
  return (
    <Dialog open={link !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Login Access for {name}</DialogTitle>
          <DialogDescription>{keptLink?.message}</DialogDescription>
        </DialogHeader>
        {keptLink?.url && (
          <div className="flex gap-2">
            <Input aria-label="Set-password link" readOnly value={keptLink.url} className="font-mono" onFocus={(e) => e.currentTarget.select()} />
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(keptLink.url!);
                  toast.success("Link copied.");
                } catch {
                  toast.error("Couldn't copy. Select the link and copy it manually.");
                }
              }}
            >
              <Copy />
              Copy Link
            </Button>
          </div>
        )}
        {keptLink?.url && <p className="text-xs text-muted-foreground">The link isn&apos;t shown again. Use Reset Access to make a new one.</p>}
        <DialogFooter>
          <DialogClose asChild><Button>Done</Button></DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Add Staff" on the directory. Disabled at the plan's staff limit. */
export function AddStaffButton({ options, rights, disabled, variant = "default" }: { options: StaffFormOptions; rights: StaffFormRights; disabled?: boolean; variant?: "default" | "outline" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<{ id: string; name: string; login: LoginLink } | null>(null);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)} disabled={disabled}>
        <Plus />
        Add Staff
      </Button>
      <Presence open={open}>
        {(o) => (
          <StaffForm
            open={o}
            onOpenChange={setOpen}
            options={options}
            rights={rights}
            onCreated={(r) => {
              if (r.login) setCreated({ id: r.id, name: r.name, login: r.login });
              else router.push(`/staff/${r.id}`);
            }}
          />
        )}
      </Presence>
      <LoginLinkDialog
        name={created?.name ?? ""}
        link={created?.login ?? null}
        onClose={() => {
          const id = created?.id;
          setCreated(null);
          if (id) router.push(`/staff/${id}`);
        }}
      />
    </>
  );
}

/** Profile header actions, each shown only with the right. */
export function StaffProfileActions({
  staffId,
  name,
  status,
  login,
  hasEmail,
  defaults,
  options,
  rights,
  can,
  openEdit = false,
}: {
  /** Open the edit form on arrival (the Edit button on the staff list links here with ?edit=1). */
  openEdit?: boolean;
  staffId: string;
  name: string;
  status: "active" | "invited" | "disabled";
  login: "active" | "pending" | "none";
  hasEmail: boolean;
  defaults: Partial<StaffInput>;
  options: StaffFormOptions;
  rights: StaffFormRights;
  can: { edit: boolean; access: boolean; manage: boolean; delete: boolean };
}) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(openEdit && can.edit && can.manage);
  const [statusOpen, setStatusOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [link, setLink] = useState<LoginLink | null>(null);
  const [pending, startTransition] = useTransition();
  const active = status === "active";
  const accessLabel = login === "none" ? "Give Login Access" : "Reset Access";

  function runAccess() {
    startTransition(async () => {
      const r = await giveLoginAccess(staffId);
      setAccessOpen(false);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      setLink(r.data);
      router.refresh();
    });
  }

  function runDelete() {
    startTransition(async () => {
      const r = await deleteStaff(staffId);
      if (!r.ok) {
        setDeleteOpen(false);
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.push("/staff");
    });
  }

  function runStatus() {
    startTransition(async () => {
      const r = await setStaffStatus(staffId, active ? "disabled" : "active");
      setStatusOpen(false);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.refresh();
    });
  }

  return (
    <>
      {can.delete && can.manage && (
        <Button variant="ghost" onClick={() => setDeleteOpen(true)}>
          <Trash2 />
          Delete
        </Button>
      )}
      {can.edit && can.manage && (
        <Button variant="ghost" onClick={() => setStatusOpen(true)}>
          {active ? <PowerOff /> : <Power />}
          {active ? "Deactivate" : "Activate"}
        </Button>
      )}
      {can.access && active && (
        <Button
          variant="outline"
          onClick={() => (hasEmail ? setAccessOpen(true) : toast.error("Add an email first. It becomes their sign-in ID."))}
        >
          <KeyRound />
          {accessLabel}
        </Button>
      )}
      {can.edit && can.manage && (
        <Button variant="outline" onClick={() => setEditOpen(true)}>
          <Pencil />
          Edit
        </Button>
      )}
      <Presence open={editOpen}>
        {(o) => (
          <StaffForm
            open={o}
            onOpenChange={setEditOpen}
            options={options}
            rights={rights}
            staffId={staffId}
            defaults={defaults}
            emailLocked={login !== "none"}
          />
        )}
      </Presence>
      <Dialog open={accessOpen} onOpenChange={setAccessOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{login === "none" ? `Give ${name} login access?` : `Reset access for ${name}?`}</DialogTitle>
            <DialogDescription>
              {login === "none"
                ? "Their email becomes their sign-in ID. We email them a one-time link, and show it to you too."
                : "You get a new one-time link to set a password. Earlier links stop working; their current password works until they set a new one."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button disabled={pending} onClick={runAccess}>
              {accessLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={statusOpen} onOpenChange={setStatusOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{active ? `Deactivate ${name}?` : `Activate ${name}?`}</DialogTitle>
            <DialogDescription>
              {active
                ? "They can't sign in to this garage and drop out of assignment lists. Their job history stays on record."
                : "They can sign in again (if they have a login) and count toward your plan's staff limit."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button variant={active ? "destructive" : "default"} disabled={pending} onClick={runStatus}>
              {active ? "Deactivate Staff" : "Activate Staff"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {name}?</DialogTitle>
            <DialogDescription>
              They leave the staff list, can&apos;t sign in to this garage and stop counting toward your plan. Job cards and other records they worked on still show their name. This can&apos;t be undone here.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button variant="destructive" disabled={pending} onClick={runDelete}>
              Delete Staff
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <LoginLinkDialog name={name} link={link} onClose={() => setLink(null)} />
    </>
  );
}
