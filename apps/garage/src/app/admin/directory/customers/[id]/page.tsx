import type { Metadata } from "next";
import { connection } from "next/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Car, History } from "lucide-react";
import { DetailList } from "@/components/layout/detail-list";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { requireDirectoryPage } from "@bms-carvolf/core/features/platform/directory/access";
import { getDirectoryCustomer } from "@bms-carvolf/core/features/platform/directory/queries";
import { CUSTOMER_TYPE_LABELS } from "@bms-carvolf/core/features/customers/schemas";
import { jobStage } from "@bms-carvolf/core/config/status";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatDate, formatDateTime, formatKm } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Customer · Directory" };

/** One customer from the directory: read-only. Changes go through Open Garage. Each view is logged. */
export default async function DirectoryCustomerPage({ params }: PageProps<"/admin/directory/customers/[id]">) {
  // Request time only: every view writes an audit row (Cache Components must not prerender it).
  await connection();
  const { grant } = await requireDirectoryPage();
  if (!grant) redirect("/admin/directory");
  const { id } = await params;
  const data = await getDirectoryCustomer(id);
  if (!data) notFound();
  const { customer: c, vehicles, visits } = data;
  const address = [c.addressLine1, c.addressLine2, c.cityName, c.stateName, c.pincode].filter(Boolean).join(", ");

  return (
    <>
      <PageHeader
        back="/admin/directory"
        title={c.name}
        description={
          <>
            <span className="font-mono">{c.code}</span> · {CUSTOMER_TYPE_LABELS[c.type]} ·{" "}
            <Link href={`/admin/garages/${c.garageId}`} {...NEW_TAB} className="hover:underline">
              {c.garageName}
            </Link>
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Contact</CardTitle>
          </CardHeader>
          <CardContent>
            <DetailList
              columns={3}
              items={[
                ["Mobile", <span key="m" className="font-mono tabular-nums">{formatMobile(c.phone)}</span>],
                ["WhatsApp", c.whatsapp ? <span key="w" className="font-mono tabular-nums">{formatMobile(c.whatsapp)}</span> : "—"],
                ["Email", c.email ?? "—"],
                ["Company", c.companyName ?? "—"],
                ["GSTIN", c.gstin ? <span key="g" className="font-mono">{c.gstin}</span> : "—"],
                ["Added", formatDate(c.addedAt)],
                ["Address", address || "—"],
              ]}
            />
          </CardContent>
        </Card>

        <Card className="gap-0 py-0">
          <CardHeader className="py-4">
            <CardTitle>Vehicles ({vehicles.length})</CardTitle>
          </CardHeader>
          {vehicles.length === 0 ? (
            <EmptyState icon={Car} title="No vehicles" description="The garage hasn't linked a vehicle to this customer." />
          ) : (
            <Table label="Vehicles">
              <TableHeader>
                <TableRow>
                  <TableHead>Registration</TableHead>
                  <TableHead>Vehicle</TableHead>
                  <TableHead>Fuel</TableHead>
                  <TableHead className="text-right">Odometer</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {vehicles.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell className="font-mono whitespace-nowrap">{v.registrationNo}</TableCell>
                    <TableCell>{[v.make, v.model, v.variant, v.year].filter(Boolean).join(" ")}</TableCell>
                    <TableCell>{v.fuel ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{v.odometerKm != null ? formatKm(v.odometerKm) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>

        <Card className="gap-0 py-0">
          <CardHeader className="py-4">
            <CardTitle>Recent Visits</CardTitle>
          </CardHeader>
          {visits.length === 0 ? (
            <EmptyState icon={History} title="No visits yet" description="Visits appear here from the customer's first check-in." />
          ) : (
            <Table label="Recent visits">
              <TableHeader>
                <TableRow>
                  <TableHead>Job ID</TableHead>
                  <TableHead>Checked In</TableHead>
                  <TableHead>Registration</TableHead>
                  <TableHead>Complaint</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visits.map((j) => (
                  <TableRow key={j.id}>
                    <TableCell className="font-mono whitespace-nowrap">{j.jobNumber}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatDate(j.checkedInAt)}</TableCell>
                    <TableCell className="font-mono whitespace-nowrap">{j.registrationNo}</TableCell>
                    <TableCell className="text-muted-foreground">{j.complaint ?? "—"}</TableCell>
                    <TableCell>
                      <StatusBadge tone={jobStage[j.stage].color}>{jobStage[j.stage].label}</StatusBadge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
        <p className="text-xs text-muted-foreground">
          Read-only. To change this customer, open {c.garageName} from Garages with its support code. Directory access ends at {formatDateTime(grant.expiresAt)}.
        </p>
      </div>
    </>
  );
}
