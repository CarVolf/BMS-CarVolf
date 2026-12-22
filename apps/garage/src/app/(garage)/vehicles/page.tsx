import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { redirect } from "next/navigation";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { TabsRow } from "@/components/layout/tabs-row";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { Card } from "@bms-carvolf/ui/card";
import { AddVehicleButton } from "@/features/vehicles/vehicle-actions-bar";
import { VehiclesTable } from "@/features/vehicles/vehicles-table";
import { listVehicles, VEHICLE_SORT, vehicleStats } from "@bms-carvolf/core/features/vehicles/queries";
import { VEHICLE_STATUSES } from "@bms-carvolf/core/features/vehicles/schemas";
import { getVehicleMaster } from "@bms-carvolf/core/features/master/vehicle-master";
import { optionChoices } from "@bms-carvolf/core/features/vehicles/options";
import { can, hasModule } from "@bms-carvolf/authorization/access";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireGarage, type GarageContext } from "@bms-carvolf/core/server/auth/session";
import { vehicleStatus } from "@bms-carvolf/core/config/status";
import { seesCustomerList } from "@bms-carvolf/core/features/customers/visibility";

export const metadata: Metadata = { title: "Vehicles & Customers" };

type SP = Awaited<PageProps<"/vehicles">["searchParams"]>;

/**
 * Vehicles: every vehicle with its owner and status. CarVolf Super Admins also get the
 * Customers tab (/customers); garage roles see vehicles only and reach a customer through the
 * vehicle's owner link.
 */
export default async function VehiclesPage({ searchParams }: PageProps<"/vehicles">) {
  const ctx = await requireGarage();
  const sp = await searchParams;
  // The old ?new=1 link opens Add Vehicle.
  if (sp.new === "1" && can(ctx.access, "vehicles", "create")) redirect("/vehicles/new");
  if (can(ctx.access, "vehicles", "view")) return <VehicleList ctx={ctx} sp={sp} />;
  if (seesCustomerList(ctx)) redirect("/customers");
  redirect("/no-access?module=vehicles");
}

async function VehicleList({ ctx, sp }: { ctx: GarageContext; sp: SP }) {
  const params = parseListParams(sp, VEHICLE_SORT);
  const fuel = typeof sp.fuel === "string" ? sp.fuel : undefined;
  const status = typeof sp.status === "string" ? sp.status : undefined;
  const [{ rows, total }, stats, master] = await Promise.all([listVehicles(params, { fuel, status }), vehicleStats(), getVehicleMaster()]);
  const canCreate = can(ctx.access, "vehicles", "create");
  const withCustomers = seesCustomerList(ctx);

  return (
    <>
      <PageHeader title={withCustomers ? "Vehicles & Customers" : "Vehicles"} description="Every vehicle with its current owner and status." />
      <PageTabs
        actions={
          <>
            <ExportCsvButton href="/vehicles/export" params={sp} access={ctx.access} module="vehicles" iconOnly />
            {canCreate && <AddVehicleButton />}
          </>
        }
        // Super Admin also gets the Customers tab; garage roles see Vehicles alone (no tab bar).
        tabs={withCustomers ? [{ href: "/vehicles", label: "Vehicles" }, { href: "/customers", label: "Customers" }] : []}
        label="Vehicles and customers"
      />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total Vehicles" value={stats.total} />
        {hasModule(ctx.access, "job_sheets") && <StatCard label="In Workshop" value={stats.inWorkshop} />}
        <StatCard label="Insurance Due" value={stats.insuranceDue} hint="Expired or due within 30 days" />
        <StatCard label="PUC Due" value={stats.pucDue} hint="Expired or due within 30 days" />
      </div>
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Registration, make, model, owner or mobile">
            <UrlSelectFilter param="fuel" label="Fuel" options={optionChoices(master.fuels, fuel)} />
            <UrlSelectFilter param="status" label="Status" options={VEHICLE_STATUSES.map((s) => ({ value: s, label: vehicleStatus[s].label }))} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <VehiclesTable rows={rows} filtered={Boolean(params.q || fuel || status)} canCreate={canCreate} canViewCustomers={can(ctx.access, "customers", "view")} />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
