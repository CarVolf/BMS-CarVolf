import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { getLocationOptions } from "@bms-carvolf/core/features/master/locations";
import { getVehicleMaster } from "@bms-carvolf/core/features/master/vehicle-master";
import { CustomerVehiclePage } from "@/features/customers/customer-vehicle-shells";
import { getOwnerOption } from "@bms-carvolf/core/features/vehicles/queries";
import { can } from "@bms-carvolf/authorization/access";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Add Vehicle" };

/** The one way to add a customer: always with their vehicle, vehicle first. ?customer=<id> adds a vehicle to that customer. */
export default async function NewCustomerVehiclePage({ searchParams }: PageProps<"/vehicles/new">) {
  const ctx = await requireModule("vehicles", "create");
  const sp = await searchParams;
  const customerId = typeof sp.customer === "string" ? sp.customer : undefined;
  const [master, locations, owner] = await Promise.all([getVehicleMaster(), getLocationOptions(), getOwnerOption(customerId)]);

  return (
    <>
      <PageHeader back="/vehicles"
        title={owner ? `Add Vehicle for ${owner.name}` : "Add Vehicle"}
        description={owner ? "The vehicle is added to this customer." : "Enter the vehicle, then its owner. Search the owner first to avoid a duplicate customer."}
      />
      <CustomerVehiclePage master={master} locations={locations} initialCustomer={owner} canCreateCustomer={can(ctx.access, "customers", "create")} />
    </>
  );
}
