import type { Metadata } from "next";
import { connection } from "next/server";
import Link from "next/link";
import { BookUser, Car, Users } from "lucide-react";
import { Pagination } from "@/components/data-table/pagination";
import { TableToolbar } from "@/components/data-table/table-toolbar";
import { UrlSelectFilter } from "@/components/data-table/url-select-filter";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageTabs } from "@/components/layout/page-tabs";
import { TabsRow } from "@/components/layout/tabs-row";
import { Card } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { ExitDirectoryButton, OpenDirectoryForm } from "@/features/platform/directory/directory-ui";
import { requireDirectoryPage } from "@bms-carvolf/core/features/platform/directory/access";
import { directoryGarages, listDirectoryCustomers, listDirectoryVehicles } from "@bms-carvolf/core/features/platform/directory/queries";
import { DIRECTORY_GRANT_MINUTES, parseDirectoryFilters, parseDirectoryTab } from "@bms-carvolf/core/features/platform/directory/schemas";
import { parseListParams } from "@bms-carvolf/core/lib/list-params";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatDate, formatDateTime } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Vehicles & Customers" };

const TITLE = "Vehicles & Customers";
const DESCRIPTION = "Vehicles and customers added by every garage. Each view is logged.";

export default async function DirectoryPage({ searchParams }: PageProps<"/admin/directory">) {
  // Request time only: every view writes an audit row (Cache Components must not prerender it).
  await connection();
  const { grant } = await requireDirectoryPage();

  if (!grant) {
    return (
      <>
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <Card className="p-6">
          <div className="mb-4 flex items-start gap-3">
            <BookUser aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">Give a reason to see vehicles and customers</h2>
              <p className="mt-1 max-w-xl text-sm text-muted-foreground">
                This shows customer names, phone numbers and vehicles from every garage, without the garage&apos;s support code. Every list and profile you open is logged, and the garage&apos;s activity log shows each customer you view.
              </p>
            </div>
          </div>
          <OpenDirectoryForm minutes={DIRECTORY_GRANT_MINUTES} />
        </Card>
      </>
    );
  }

  const sp = await searchParams;
  const tab = parseDirectoryTab(sp);
  const params = parseListParams(sp);
  const filters = parseDirectoryFilters(sp);
  const filtered = Boolean(params.q || filters.garageId);
  const garages = await directoryGarages();

  return (
    <>
      <PageHeader title={TITLE} description={`${DESCRIPTION} Open until ${formatDateTime(grant.expiresAt)}.`} />
      <PageTabs
        label="Vehicles & Customers"
        tabs={[
          { href: "/admin/directory", label: "Customers" },
          { href: "/admin/directory?tab=vehicles", label: "Vehicles" },
        ]}
        actions={<ExitDirectoryButton />}
      />
      <TabsRow
        filters={
          <TableToolbar inline placeholder={tab === "vehicles" ? "Registration, make, model or owner" : "Name, customer code or mobile"}>
            <UrlSelectFilter param="garage" label="Garage" options={garages.map((g) => ({ value: g.id, label: `${g.name} (${g.code})` }))} />
          </TableToolbar>
        }
      />
      <Card className="gap-0 py-0">
        {tab === "vehicles" ? <VehiclesTable sp={sp} filtered={filtered} /> : <CustomersTable sp={sp} filtered={filtered} />}
      </Card>
    </>
  );
}

type SP = Record<string, string | string[] | undefined>;

async function CustomersTable({ sp, filtered }: { sp: SP; filtered: boolean }) {
  const params = parseListParams(sp);
  const { rows, total, size } = await listDirectoryCustomers(params, parseDirectoryFilters(sp));
  if (rows.length === 0) {
    return filtered ? (
      <EmptyState icon={Users} title="No customers match" description="Try a name, customer code or at least 4 digits of the mobile, or clear the filters." action={<ClearFiltersButton keep={["tab"]} />} />
    ) : (
      <EmptyState icon={Users} title="No customers yet" description="Customers appear here once a garage adds them at check-in or from a vehicle." />
    );
  }
  return (
    <>
      <Table label="Customers">
        <TableHeader>
          <TableRow>
            <TableHead>Customer</TableHead>
            <TableHead>Mobile</TableHead>
            <TableHead>Garage</TableHead>
            <TableHead>Vehicles</TableHead>
            <TableHead>Last Visit</TableHead>
            <TableHead>Added</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((c) => (
            <TableRow key={c.id}>
              <TableCell>
                <Link href={`/admin/directory/customers/${c.id}`} className="font-medium text-primary hover:underline">
                  {c.name}
                </Link>
                <div className="font-mono text-xs text-muted-foreground">{c.code}{c.companyName ? <span className="font-sans"> · {c.companyName}</span> : null}</div>
              </TableCell>
              <TableCell className="font-mono whitespace-nowrap tabular-nums">{c.phone}</TableCell>
              <TableCell>
                <Link href={`/admin/garages/${c.garage.id}`} {...NEW_TAB} className="hover:underline">
                  {c.garage.name}
                </Link>
                <div className="font-mono text-xs text-muted-foreground">{c.garage.code}</div>
              </TableCell>
              <TableCell>
                {c.linkedVehicles.length === 0 ? (
                  <span className="text-muted-foreground">No vehicles</span>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {c.linkedVehicles.map((v) => (
                      <li key={v.id} className="whitespace-nowrap">
                        <span className="font-mono">{v.registrationNo}</span> <span className="text-xs text-muted-foreground">{v.vehicle}</span>
                      </li>
                    ))}
                    {c.vehicles > c.linkedVehicles.length && (
                      <li>
                        <Link href={`/admin/directory/customers/${c.id}`} className="text-xs text-primary hover:underline">
                          {c.vehicles - c.linkedVehicles.length} more
                        </Link>
                      </li>
                    )}
                  </ul>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">{c.lastVisit ? formatDate(c.lastVisit) : "—"}</TableCell>
              <TableCell className="whitespace-nowrap">{formatDate(c.addedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Pagination total={total} page={params.page} size={size} />
    </>
  );
}

async function VehiclesTable({ sp, filtered }: { sp: SP; filtered: boolean }) {
  const params = parseListParams(sp);
  const { rows, total, size } = await listDirectoryVehicles(params, parseDirectoryFilters(sp));
  if (rows.length === 0) {
    return filtered ? (
      <EmptyState icon={Car} title="No vehicles match" description="Try a registration number, make, model or owner name, or clear the filters." action={<ClearFiltersButton keep={["tab"]} />} />
    ) : (
      <EmptyState icon={Car} title="No vehicles yet" description="Vehicles appear here once a garage adds them." />
    );
  }
  return (
    <>
      <Table label="Vehicles">
        <TableHeader>
          <TableRow>
            <TableHead>Registration</TableHead>
            <TableHead>Vehicle</TableHead>
            <TableHead>Owner</TableHead>
            <TableHead>Garage</TableHead>
            <TableHead>Last Visit</TableHead>
            <TableHead>Added</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((v) => (
            <TableRow key={v.id}>
              <TableCell className="font-mono whitespace-nowrap">{v.registrationNo}</TableCell>
              <TableCell>
                {v.vehicle}
                {(v.year || v.fuel) && <div className="text-xs text-muted-foreground">{[v.year, v.fuel].filter(Boolean).join(" · ")}</div>}
              </TableCell>
              <TableCell>
                <Link href={`/admin/directory/customers/${v.owner.id}`} className="text-primary hover:underline">
                  {v.owner.name}
                </Link>
              </TableCell>
              <TableCell>
                <Link href={`/admin/garages/${v.garage.id}`} {...NEW_TAB} className="hover:underline">
                  {v.garage.name}
                </Link>
                <div className="font-mono text-xs text-muted-foreground">{v.garage.code}</div>
              </TableCell>
              <TableCell className="whitespace-nowrap">{v.lastVisit ? formatDate(v.lastVisit) : "—"}</TableCell>
              <TableCell className="whitespace-nowrap">{formatDate(v.addedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Pagination total={total} page={params.page} size={size} />
    </>
  );
}
