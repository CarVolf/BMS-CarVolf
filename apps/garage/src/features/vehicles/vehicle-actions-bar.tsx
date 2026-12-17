"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Archive, ClipboardPlus, Pencil, Plus, Power, QrCode, UserRoundPen } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";
import { archiveVehicle, changeVehicleOwner, setVehicleStatus } from "@bms-carvolf/core/features/vehicles/actions";
import { OwnerPicker } from "./owner-picker";
import { EditVehicleSheet } from "./vehicle-form";
import type { OwnerOption, VehicleInput } from "@bms-carvolf/core/features/vehicles/schemas";
import { Presence } from "@bms-carvolf/ui/presence";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

/** The list page's primary action: a customer always comes in with their vehicle. */
export function AddVehicleButton() {
  return (
    <Button asChild><Link href="/vehicles/new"><Plus />Add Vehicle</Link></Button>
  );
}

/** Profile header actions, each shown only with the right. Primary action (Create Job Card) last. */
export function VehicleProfileActions({
  vehicleId,
  registrationNo,
  status,
  owner,
  hasOpenJob,
  master,
  defaults,
  can,
}: {
  vehicleId: string;
  registrationNo: string;
  status: "active" | "inactive";
  owner: OwnerOption;
  hasOpenJob: boolean;
  master: VehicleMasterOptions;
  defaults: Partial<VehicleInput>;
  can: { edit: boolean; archive: boolean; createJob: boolean; createCustomer: boolean };
}) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [newOwner, setNewOwner] = useState<OwnerOption | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<{ ok: boolean; message?: string }>, after?: () => void) {
    startTransition(async () => {
      const r = await action();
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      if (after) after();
      else router.refresh();
    });
  }

  return (
    <>
      {can.archive && (
        <Button variant="ghost" onClick={() => setArchiveOpen(true)}>
          <Archive />
          Archive
        </Button>
      )}
      {can.edit && (
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => run(() => setVehicleStatus(vehicleId, status === "active" ? "inactive" : "active"))}
        >
          <Power />
          {status === "active" ? "Mark Inactive" : "Mark Active"}
        </Button>
      )}
      {can.edit && (
        <Button variant="outline" onClick={() => setOwnerOpen(true)}>
          <UserRoundPen />
          Change Owner
        </Button>
      )}
      <Button variant="outline" asChild><Link href={`/vehicles/${vehicleId}/sticker`} {...NEW_TAB}><QrCode />Print QR Sticker</Link></Button>
      {can.edit && (
        <Button variant="outline" onClick={() => setEditOpen(true)}>
          <Pencil />
          Edit
        </Button>
      )}
      {can.createJob && (
        <Button asChild><Link href={`/job-sheets/new?vehicle=${vehicleId}`}><ClipboardPlus />Create Job Card</Link></Button>
      )}

      <Presence open={editOpen}>{(o) => <EditVehicleSheet open={o} onOpenChange={setEditOpen} master={master} vehicleId={vehicleId} defaults={defaults} />}</Presence>

      <Dialog
        open={ownerOpen}
        onOpenChange={(open) => {
          setOwnerOpen(open);
          if (!open) setNewOwner(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Change Owner of {registrationNo}</DialogTitle>
            <DialogDescription>Current owner: {owner.name}. Past jobs stay with the vehicle; the ownership history keeps both names.</DialogDescription>
          </DialogHeader>
          <OwnerPicker value={newOwner} onChange={setNewOwner} canCreateCustomer={can.createCustomer} excludeId={owner.id} />
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button
              disabled={pending || !newOwner}
              onClick={() =>
                newOwner &&
                run(
                  () => changeVehicleOwner(vehicleId, { customerId: newOwner.id }),
                  () => {
                    setOwnerOpen(false);
                    setNewOwner(null);
                    router.refresh();
                  },
                )
              }
            >
              Change Owner
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={archiveOpen} onOpenChange={setArchiveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive {registrationNo}?</DialogTitle>
            <DialogDescription>
              {hasOpenJob
                ? "This vehicle is in the workshop. Close its job before archiving."
                : "It will be hidden from lists and search. Its jobs and invoices stay on record."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button variant="destructive" disabled={pending || hasOpenJob} onClick={() => run(() => archiveVehicle(vehicleId), () => router.push("/vehicles"))}>
              Archive Vehicle
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
