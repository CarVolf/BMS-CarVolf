"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { Skeleton } from "@bms-carvolf/ui/skeleton";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import type { OwnerOption } from "@bms-carvolf/core/features/vehicles/schemas";
import { customerVehicleFormOptions } from "@bms-carvolf/core/features/customers/customer-vehicle-actions";
import { CustomerVehicleForm, type CustomerVehicleStarter } from "./customer-vehicle-form";
import type { CustomerVehicleResult } from "@bms-carvolf/core/features/customers/customer-vehicle-schema";

/** Full page (/vehicles/new): vehicle first, then its owner; saves, then opens the vehicle. */
export function CustomerVehiclePage(props: { master: VehicleMasterOptions; locations: LocationOptions; initialCustomer: OwnerOption | null; canCreateCustomer: boolean }) {
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  const unsaved = useUnsavedChanges(dirty);
  return (
    <>
      <CustomerVehicleForm
        {...props}
        vehicleFirst
        onDirtyChange={setDirty}
        onSaved={(r) => {
          unsaved.markSaved();
          router.push(`/vehicles/${r.vehicleId}`);
        }}
        footer={(pending) => (
          <div className="flex justify-end gap-2">
            <Button variant="ghost" asChild><Link href="/vehicles">Cancel</Link></Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Add Vehicle"}
            </Button>
          </div>
        )}
      />
      {unsaved.dialog}
    </>
  );
}

/**
 * The same form in a side sheet, for screens that need a new customer without leaving
 * (Check-In, Job Card, Invoice). Loads the vehicle and location lists when it opens and
 * hands the new customer and vehicle back through `onSaved`.
 */
export function CustomerVehicleSheet({
  open,
  onOpenChange,
  onSaved,
  canCreateCustomer,
  vehicleFirst = false,
  starter,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (r: CustomerVehicleResult) => void;
  canCreateCustomer: boolean;
  /** Create Job Card: the vehicle first, then its owner. */
  vehicleFirst?: boolean;
  starter?: CustomerVehicleStarter | null;
}) {
  const [options, setOptions] = useState<{ master: VehicleMasterOptions; locations: LocationOptions } | null>(null);
  const [dirty, setDirty] = useState(false);
  const unsaved = useUnsavedChanges(open && dirty);
  const close = unsaved.guardOpenChange(onOpenChange);

  useEffect(() => {
    if (!open || options) return;
    void customerVehicleFormOptions().then((r) => {
      if (r.ok) setOptions(r.data);
      else toast.error(r.message);
    });
  }, [open, options]);

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:760px]">
        <SheetHeader>
          <SheetTitle>{vehicleFirst ? "Register New Vehicle" : "Add Customer & Vehicle"}</SheetTitle>
          <SheetDescription>
            {vehicleFirst
              ? "Enter the vehicle, then its owner. Search the owner's name first: picking an existing customer adds only the vehicle."
              : "Search the name first: picking an existing customer adds only the vehicle."}
          </SheetDescription>
        </SheetHeader>
        <div className="px-6 pb-6">
          {options ? (
            <CustomerVehicleForm
              id="customer-vehicle-sheet-form"
              compact
              starter={starter}
              vehicleFirst={vehicleFirst}
              master={options.master}
              locations={options.locations}
              canCreateCustomer={canCreateCustomer}
              onDirtyChange={setDirty}
              onSaved={(r) => {
                unsaved.markSaved();
                onSaved(r);
                onOpenChange(false);
              }}
              footer={() => null}
            />
          ) : (
            <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading the form">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          )}
        </div>
        <SheetFooter className="flex-row justify-end gap-2 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" form="customer-vehicle-sheet-form" disabled={!options}>
            {vehicleFirst ? "Register Vehicle" : "Add Customer & Vehicle"}
          </Button>
        </SheetFooter>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}
