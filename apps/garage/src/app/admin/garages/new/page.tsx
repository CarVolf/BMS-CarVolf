import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { getLocationOptions } from "@bms-carvolf/core/features/master/locations";
import { GarageWizard } from "@/features/platform/garages/garage-wizard";
import { plansForConsole, wizardServiceOptions } from "@bms-carvolf/core/features/platform/garages/queries";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Add Garage" };

export default async function NewGaragePage() {
  const ctx = await requirePlatform("garages");
  const [plans, services, locations] = await Promise.all([plansForConsole(), wizardServiceOptions(), getLocationOptions()]);
  return (
    <>
      <PageHeader back="/admin/garages" title="Add Garage" description="Garage, main branch, owner login and plan." />
      <GarageWizard plans={plans} services={services} locations={locations} superAdmin={ctx.platform.role === "super_admin"} />
    </>
  );
}
