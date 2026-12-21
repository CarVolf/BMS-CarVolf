"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Archive, MessageCircle, Pencil, Plus } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import { archiveCustomer } from "@bms-carvolf/core/features/customers/actions";
import { CustomerForm } from "./customer-form";
import type { CustomerInput } from "@bms-carvolf/core/features/customers/schemas";
import { Presence } from "@bms-carvolf/ui/presence";
import { CallButton } from "@/components/carvolf/call-button";

/** Profile header actions: Call, WhatsApp, Edit, Add Vehicle, Archive — each shown only with the right. */
export function CustomerProfileActions({
  customerId,
  name,
  phone,
  whatsapp,
  defaults,
  locations,
  can,
}: {
  customerId: string;
  name: string;
  phone: string | null;
  whatsapp: string | null;
  defaults: Partial<CustomerInput>;
  locations: LocationOptions;
  can: { edit: boolean; archive: boolean; addVehicle: boolean };
}) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <>
      <CallButton phone={phone} name={name} />
      {whatsapp && (
        <Button
          variant="outline" asChild><a href={`https://wa.me/${whatsapp.replace(/^\+/, "")}`} target="_blank" rel="noreferrer"><MessageCircle />WhatsApp</a></Button>
      )}
      {can.archive && (
        <Button variant="ghost" onClick={() => setArchiveOpen(true)}>
          <Archive />
          Archive
        </Button>
      )}
      {can.edit && (
        <Button variant="outline" onClick={() => setEditOpen(true)}>
          <Pencil />
          Edit
        </Button>
      )}
      {can.addVehicle && (
        <Button onClick={() => router.push(`/vehicles/new?customer=${customerId}`)}>
          <Plus />
          Add Vehicle
        </Button>
      )}
      <Presence open={editOpen}>{(o) => <CustomerForm open={o} onOpenChange={setEditOpen} locations={locations} customerId={customerId} defaults={defaults} />}</Presence>
      <Dialog open={archiveOpen} onOpenChange={setArchiveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive {name}?</DialogTitle>
            <DialogDescription>
              They&apos;ll be hidden from lists and search. Their vehicles, jobs and invoices stay on record.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const r = await archiveCustomer(customerId);
                  if (!r.ok) {
                    toast.error(r.message);
                    return;
                  }
                  toast.success(r.message);
                  router.push("/vehicles");
                })
              }
            >
              Archive Customer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
