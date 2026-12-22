import type { Metadata } from "next";
import { Car, CarFront, Users, Wrench } from "lucide-react";
import { redirect } from "next/navigation";
import { PageTabs } from "@/components/layout/page-tabs";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { TabsRow } from "@/components/layout/tabs-row";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { Card } from "@bms-carvolf/ui/card";
import { OwnersTable } from "@/features/customers/owners-table";
import { CUSTOMER_SORT, customerStats, listCustomers } from "@bms-carvolf/core/features/customers/queries";
import { CUSTOMER_TYPE_LABELS, CUSTOMER_TYPES } from "@bms-carvolf/core/features/customers/schemas";
import { can, hasModule } from "@bms-carvolf/authorization/access";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requireModule, type GarageContext } from "@bms-carvolf/core/server/auth/session";
import { seesCustomerList } from "@bms-carvolf/core/features/customers/visibility";

export const metadata: Metadata = { title: "Customers" };

type SP = Awaited<PageProps<"/customers">["searchParams"]>;

/**
 * Vehicles & Customers → Customers, for CarVolf Super Admins only: each customer with the vehicles
 * they own. No Add button: a customer is only ever added with a vehicle (Vehicles → Add Vehicle).
 */
export default async function CustomersPage({ searchParams }: PageProps<"/customers">) {
  const ctx = await requireModule("customers");
  // Garage roles reach customers only through a vehicle's owner; the list is for Super Admins.
  if (!seesCustomerList(ctx)) redirect("/vehicles");
  return <OwnersAndVehicles ctx={ctx} sp={await searchParams} />;
}

async function OwnersAndVehicles({ ctx, sp }: { ctx: GarageContext; sp: SP }) {
  const params = parseListParams(sp, CUSTOMER_SORT);
  const type = typeof sp.type === "string" ? sp.type : undefined;
  const canAddVehicle = can(ctx.access, "vehicles", "create");
  // Customers are always added with their vehicle; the old ?new=1 link opens that form.
  if (sp.new === "1" && canAddVehicle) redirect("/vehicles/new");
  const [{ rows, total }, stats] = await Promise.all([listCustomers(params, { type, withVehicles: true }, ctx), customerStats()]);

  return (
    <>
      <PageHeader title="Vehicles & Customers" description="Customers and the vehicles they own." />
      <PageTabs
        actions={
          <>
            <ExportCsvButton href="/customers/export" params={sp} access={ctx.access} module="customers" iconOnly />
          </>
        }
        tabs={[
          { href: "/vehicles", label: "Vehicles" },
          { href: "/customers", label: "Customers" },
        ]}
        label="Vehicles and customers"
      />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total Customers" value={stats.total} icon={Users} />
        {hasModule(ctx.access, "job_sheets") && <StatCard label="In Workshop" value={stats.inWorkshop} hint="Customers with an open job" icon={Wrench} />}
        <StatCard label="Vehicles" value={stats.vehicles} icon={CarFront} />
        <StatCard label="Multi-Vehicle" value={stats.multiVehicle} hint="Customers with two or more" icon={Car} />
      </div>
      <TabsRow
        filters={
          <TableToolbar inline placeholder="Search name, mobile or registration">
            <UrlSelectFilter param="type" label="Type" options={CUSTOMER_TYPES.map((t) => ({ value: t, label: CUSTOMER_TYPE_LABELS[t] }))} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        <OwnersTable
          rows={rows}
          filtered={Boolean(params.q || type)}
          canViewVehicles={can(ctx.access, "vehicles", "view")}
          canAddVehicle={canAddVehicle}
        />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
