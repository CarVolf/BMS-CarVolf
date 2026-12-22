import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { ExportCsvButton } from "@/components/data-table/export-button";
import { Button } from "@bms-carvolf/ui/button";
import { Card } from "@bms-carvolf/ui/card";
import { GaragesTable } from "@/features/platform/garages/garages-table";
import { GARAGE_SORT, garageFilterOptions, garageStats, listGarages, plansForConsole } from "@bms-carvolf/core/features/platform/garages/queries";
import { ARCHIVED_FILTER, GARAGE_STATUSES, parseGarageFilters } from "@bms-carvolf/core/features/platform/garages/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { requirePlatform } from "@bms-carvolf/core/server/auth/session";
import { garageStatus } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Garages" };

export default async function GaragesPage({ searchParams }: PageProps<"/admin/garages">) {
  const ctx = await requirePlatform("garages");
  const superAdmin = ctx.platform.role === "super_admin";
  const sp = await searchParams;
  const params = parseListParams(sp, GARAGE_SORT);
  const filters = parseGarageFilters(sp);
  const [{ rows, total }, stats, options, plans] = await Promise.all([listGarages(params, filters), garageStats(), garageFilterOptions(), plansForConsole()]);
  const qs = new URLSearchParams(
    Object.entries({ q: filters.q, status: filters.archived ? ARCHIVED_FILTER : filters.status, plan: filters.planId, city: filters.cityId, line: filters.product }).filter((e): e is [string, string] => Boolean(e[1])),
  ).toString();

  return (
    <>
      <PageHeader
        title="Garages"
        description="Every garage on CarVolf, its plan and status."
        actions={
          <>
            <ExportCsvButton href="/admin/garages/export" params={new URLSearchParams(qs)} />
            <Button asChild><Link href="/admin/garages/new"><Plus />Add Garage</Link></Button>
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total" value={stats.total} />
        <StatCard label="Active" value={stats.active} hint="Including trials" />
        <StatCard label="Pending Approval" value={stats.pending} />
        <StatCard label="Inactive" value={stats.inactive} hint="Including suspended" />
      </div>
      <Card className="gap-0 py-0">
        <TableToolbar placeholder="Name, code, GSTIN or owner email">
          <UrlSelectFilter
            param="status"
            label="Status"
            options={[
              ...GARAGE_STATUSES.map((s) => ({ value: s, label: garageStatus[s].label })),
              { value: ARCHIVED_FILTER, label: `Archived (${stats.archived})` },
            ]}
          />
          <UrlSelectFilter param="plan" label="Plan" options={options.plans.map((p) => ({ value: p.id, label: p.name }))} />
          <UrlSelectFilter param="city" label="City" options={options.cities.map((c) => ({ value: c.id, label: c.name }))} />
          <UrlSelectFilter param="line" label="Product Line" options={options.products.map((p) => ({ value: p.key, label: `${p.label} (${p.garages})` }))} />
        </TableToolbar>
        <GaragesTable
          rows={rows}
          plans={plans}
          superAdmin={superAdmin}
          archived={filters.archived}
          filtered={Boolean(filters.q || filters.status || filters.planId || filters.cityId || filters.product)}
        />
        <Pagination total={total} page={params.page} size={params.size} />
      </Card>
    </>
  );
}
