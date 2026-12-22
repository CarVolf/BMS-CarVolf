import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RouteTabs } from "@/components/layout/route-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@bms-carvolf/ui/card";
import { MasterTabs } from "@/features/platform/masters/master-tabs";
import { VEHICLE_OPTION_KINDS, type VehicleOptionKind } from "@bms-carvolf/core/features/platform/masters/schemas";
import { listVehicleOptions } from "@bms-carvolf/core/features/platform/masters/vehicle-option-queries";
import { AddVehicleOptionButton, VehicleOptionsTable } from "@/features/platform/masters/vehicle-option-ui";
import { vehicleMasterStats } from "@bms-carvolf/core/features/platform/masters/vehicle-queries";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { VEHICLE_TABS, vehicleSummary } from "../../tabs";
import { DeleteAllButton } from "@/features/platform/masters/delete-all-ui";
import { ImportButton } from "@/features/platform/masters/import-ui";

/** Imports run every row of a file in one server action (up to 2,000 rows). */
export const maxDuration = 300;

export const metadata: Metadata = { title: "Vehicle Master" };

/** Fuel types, transmissions and segments garages pick from. Only a Super Admin changes them. */
export default async function VehicleOptionsPage({ params }: PageProps<"/admin/master/vehicles/options/[kind]">) {
  const ctx = await requirePlatform("vehicle_master");
  const { kind } = await params;
  if (!(VEHICLE_OPTION_KINDS as readonly string[]).includes(kind)) notFound();
  const k = kind as VehicleOptionKind;
  const superAdmin = ctx.platform.role === "super_admin";
  const [lists, stats] = await Promise.all([listVehicleOptions(), vehicleMasterStats()]);
  return (
    <>
      <PageHeader title="Vehicle Master" description={vehicleSummary(stats)} />
      <MasterTabs actions={superAdmin ? (
          <>
            <DeleteAllButton kind={k} />
            <ImportButton kind={k} />
            <AddVehicleOptionButton kind={k} />
          </>
        ) : undefined} />
      <TabsRow>
        <RouteTabs variant="segmented" tabs={VEHICLE_TABS} label="Vehicle master views" className="mb-0" />
      </TabsRow>
      <Card className="gap-0 py-0">
        <VehicleOptionsTable kind={k} rows={lists[k]} canEdit={superAdmin} />
      </Card>
    </>
  );
}
