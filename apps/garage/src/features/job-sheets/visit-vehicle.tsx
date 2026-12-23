"use client";

import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { VehicleSearch } from "@/features/check-in/new-check-in";
import { CustomerVehicleForm } from "@/features/customers/customer-vehicle-form";
import type { CheckInVehicleOption } from "@bms-carvolf/core/features/check-in/schemas";
import type { CustomerVehicleResult } from "@bms-carvolf/core/features/customers/customer-vehicle-schema";
import type { LocationOptions } from "@bms-carvolf/core/features/master/locations";
import type { VehicleMasterOptions } from "@bms-carvolf/core/features/master/vehicle-master";

/* The vehicle step of Create Job Card and New Claim. */

/** A just-registered vehicle as the picker shows it. */
function registered(r: CustomerVehicleResult): CheckInVehicleOption {
  return {
    id: r.vehicleId,
    registrationNo: r.registrationNo,
    make: r.make,
    model: r.model,
    modelId: r.modelId,
    customerId: r.customerId,
    customerName: r.customerName,
    customerPhone: r.customerPhone,
    lastOdometerKm: r.odometerKm,
    openJob: null,
  };
}

/** Until a vehicle is chosen: Find Vehicle (already in the garage), and registering a new one with its owner. */
export function FindVehicleStep({
  formId,
  onPick,
  error,
  master,
  locations,
  canCreateCustomer,
  onDirtyChange,
  cancelHref,
}: {
  formId: string;
  onPick: (v: CheckInVehicleOption) => void;
  error?: string;
  /** For Register New Vehicle; null without the Vehicles create right. */
  master: VehicleMasterOptions | null;
  locations: LocationOptions | null;
  canCreateCustomer: boolean;
  onDirtyChange: (dirty: boolean) => void;
  cancelHref: string;
}) {
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Find Vehicle</CardTitle>
        </CardHeader>
        <CardContent>
          <VehicleSearch onPick={onPick} error={error} emptyText={master ? "No vehicle matches. Register it below." : "No vehicle matches."} />
        </CardContent>
      </Card>
      {master && locations ? (
        <CustomerVehicleForm
          id={formId}
          vehicleFirst
          master={master}
          locations={locations}
          canCreateCustomer={canCreateCustomer}
          onDirtyChange={onDirtyChange}
          onSaved={(r) => onPick(registered(r))}
          footer={(saving) => (
            <div className="flex justify-end gap-2">
              <Button variant="ghost" asChild><Link href={cancelHref}>Cancel</Link></Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Registering…" : "Register Vehicle"}
              </Button>
            </div>
          )}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Registering a new vehicle needs the Vehicles create right. Search for a vehicle already in the garage.</p>
      )}
    </>
  );
}

/** The vehicle already has an open job: say so, and ask before starting a second one. */
export function OpenJobWarning({
  registrationNo,
  jobNumber,
  confirmed,
  onConfirmed,
  children,
}: {
  registrationNo: string;
  jobNumber: string;
  confirmed: boolean;
  onConfirmed: (v: boolean) => void;
  /** Another way out, such as adding the claim to that job. */
  children?: React.ReactNode;
}) {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          <span className="font-mono">{registrationNo}</span> already has an open job, <span className="font-mono">{jobNumber}</span>. Continue only if this is a separate visit.
        </span>
      </p>
      {children}
      <label className="flex items-center gap-2 text-sm font-medium">
        <Checkbox checked={confirmed} onCheckedChange={(v) => onConfirmed(Boolean(v))} />
        Start a second job for this vehicle
      </label>
    </div>
  );
}
