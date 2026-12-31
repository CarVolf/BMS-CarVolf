import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { getVehicleOption } from "@bms-carvolf/core/features/check-in/queries";
import { getLocationOptions } from "@bms-carvolf/core/features/master/locations";
import { getVehicleMaster } from "@bms-carvolf/core/features/master/vehicle-master";
import { staffOptions } from "@bms-carvolf/core/features/inspections/queries";
import { CreateServiceOrderForm } from "@/features/job-sheets/create-service-order-form";
import { jobProducts } from "@bms-carvolf/config/products";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Create Job Card" };

/**
 * Vehicle first: find it or register it (with its owner), then the customer, visit and notes.
 * Services, parts and inspection are added on the Job Card after. ?vehicle=<id> preselects the vehicle.
 */
export default async function NewServiceOrderPage({ searchParams }: PageProps<"/job-sheets/new">) {
  const ctx = await requireModule("job_sheets", "create");
  const sp = await searchParams;
  const vehicleId = typeof sp.vehicle === "string" ? sp.vehicle : undefined;
  const canRegister = can(ctx.access, "vehicles", "create");
  const [staff, prefill, master, locations] = await Promise.all([
    staffOptions(ctx.garage.id),
    getVehicleOption(ctx.garage.id, vehicleId),
    // Register New Vehicle is the default view (and the one Change on a preselected vehicle returns to).
    canRegister ? getVehicleMaster() : null,
    canRegister ? getLocationOptions() : null,
  ]);

  return (
    <>
      <PageHeader back="/job-sheets" title="Create Job Card" description={`Opens a Job ID and its Job Card at ${ctx.branch.name}.`} />
      <CreateServiceOrderForm
        staff={staff}
        lines={jobProducts(ctx.branchProducts ?? [])}
        prefill={prefill}
        defaultAdvisorId={ctx.staff.id}
        master={master}
        locations={locations}
        can={{
          createCustomer: can(ctx.access, "customers", "create"),
          createVehicle: canRegister,
          changeOwner: can(ctx.access, "vehicles", "edit"),
        }}
      />
    </>
  );
}
