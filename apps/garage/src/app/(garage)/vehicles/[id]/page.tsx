import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { FileImage, History, NotebookPen } from "lucide-react";
import { DetailList } from "@/components/layout/detail-list";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { CallButton } from "@/components/carvolf/call-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { Tabs, TabsContent } from "@bms-carvolf/ui/tabs";
import { getVehicleMaster } from "@bms-carvolf/core/features/master/vehicle-master";
import { getVehicle } from "@bms-carvolf/core/features/vehicles/queries";
import { getVehicleServiceHistory } from "@bms-carvolf/core/features/vehicles/history";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { reminderTag, todayInIndia } from "@bms-carvolf/core/features/vehicles/reminders";
import { vehicleTitle } from "@bms-carvolf/core/features/vehicles/schemas";
import { optionLabel } from "@bms-carvolf/core/features/vehicles/options";
import { VehicleProfileActions } from "@/features/vehicles/vehicle-actions-bar";
import { jobStage, type TagColor, vehicleStatus } from "@bms-carvolf/core/config/status";
import { can } from "@bms-carvolf/authorization/access";
import { formatDate, formatKm, formatRelativeDate } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Vehicle" };

const STAGE_TAG: Record<string, { label: string; color: TagColor }> = jobStage;

export default async function VehicleProfilePage({ params, searchParams }: PageProps<"/vehicles/[id]">) {
  const ctx = await requireModule("vehicles");
  const { id } = await params;
  const sp = await searchParams;
  const TAB_VALUES = ["overview", "history", "reminders", "documents", "notes"] as const;
  // Tabs are URL views (?tab=), so PageTabs can link them; the first is the default.
  const tab = TAB_VALUES.find((t) => t === sp.tab) ?? TAB_VALUES[0];
  // Service History reads every garage's visits on this registration; only that tab needs it.
  const [data, master, history] = await Promise.all([getVehicle(id), getVehicleMaster(), tab === "history" ? getVehicleServiceHistory(id) : null]);
  if (!data) notFound();
  const v = data.vehicle;
  const tag = vehicleStatus[data.status];
  await connection(); // reminder due dates are relative to today
  const today = todayInIndia();
  const canViewCustomers = can(ctx.access, "customers", "view");

  const reminders: { label: string; date: string | null; extra?: string }[] = [
    { label: "Insurance", date: v.insuranceExpiry, extra: [v.insuranceProvider, v.insurancePolicyNo].filter(Boolean).join(" · ") || undefined },
    { label: "PUC", date: v.pucExpiry },
    { label: "RC", date: v.rcExpiry },
    { label: "Warranty", date: v.warrantyExpiry },
    { label: "Next Service", date: v.nextServiceDue, extra: v.nextServiceKm != null ? `at ${formatKm(v.nextServiceKm)}` : undefined },
  ];

  return (
    <>
      <PageHeader back="/vehicles"
        title={v.registrationNo}
        description={
          <>
            <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
            <span>
              {vehicleTitle(v)} · Owner:{" "}
              {canViewCustomers ? (
                <Link href={`/customers/${data.owner.id}`} {...NEW_TAB} className="font-medium text-foreground hover:underline">
                  {data.owner.name}
                </Link>
              ) : (
                data.owner.name
              )}
            </span>
          </>
        }
      />
      <PageTabs
        label="Vehicle sections"
        tabs={[
          { href: `/vehicles/${id}`, label: "Overview" },
          { href: `/vehicles/${id}?tab=history`, label: "Service History" },
          { href: `/vehicles/${id}?tab=reminders`, label: "Reminders" },
          { href: `/vehicles/${id}?tab=documents`, label: "Documents & Photos" },
          { href: `/vehicles/${id}?tab=notes`, label: "Notes" },
        ]}
        actions={
            <VehicleProfileActions
              vehicleId={v.id}
              registrationNo={v.registrationNo}
              status={v.status}
              owner={data.owner}
              hasOpenJob={data.openJobs > 0}
              master={master}
              can={{
                edit: can(ctx.access, "vehicles", "edit"),
                archive: can(ctx.access, "vehicles", "delete"),
                createJob: can(ctx.access, "job_sheets", "create"),
                createCustomer: can(ctx.access, "customers", "create"),
              }}
              defaults={{
                registrationNo: v.registrationNo,
                make: v.make,
                model: v.model,
                variant: v.variant ?? "",
                variantId: v.variantId ?? "",
                year: v.year != null ? String(v.year) : "",
                fuel: v.fuel ?? undefined,
                transmission: v.transmission ?? undefined,
                colour: v.colour ?? "",
                vin: v.vin ?? "",
                engineNo: v.engineNo ?? "",
                odometerKm: v.odometerKm != null ? String(v.odometerKm) : "",
                insuranceProvider: v.insuranceProvider ?? "",
                insurancePolicyNo: v.insurancePolicyNo ?? "",
                insuranceExpiry: v.insuranceExpiry ?? "",
                pucExpiry: v.pucExpiry ?? "",
                rcExpiry: v.rcExpiry ?? "",
                warrantyExpiry: v.warrantyExpiry ?? "",
                nextServiceDue: v.nextServiceDue ?? "",
                nextServiceKm: v.nextServiceKm != null ? String(v.nextServiceKm) : "",
                notes: v.notes ?? "",
              }}
            />
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Total Jobs" value={data.jobs.length} />
        <StatCard label="Last Service" value={data.lastService ? formatRelativeDate(data.lastService) : "—"} />
        <StatCard label="Odometer" value={v.odometerKm != null ? formatKm(v.odometerKm) : "—"} />
        <StatCard
          label="Next Service"
          value={v.nextServiceDue ? formatDate(v.nextServiceDue) : v.nextServiceKm != null ? formatKm(v.nextServiceKm) : "—"}
          hint={v.nextServiceDue && v.nextServiceKm != null ? `or at ${formatKm(v.nextServiceKm)}` : undefined}
        />
      </div>

      <Tabs value={tab}>

        <TabsContent value="overview" className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex flex-col gap-4">
            <Card>
              <CardHeader>
                <CardTitle>Details</CardTitle>
              </CardHeader>
              <CardContent>
                <DetailList
                  items={[
                    ["Registration", <span key="r" className="font-mono">{v.registrationNo}</span>],
                    ["Vehicle", vehicleTitle(v)],
                    ["Year", v.year],
                    ["Fuel", optionLabel(master.fuels, v.fuel)],
                    ["Transmission", optionLabel(master.transmissions, v.transmission)],
                    ["Colour", v.colour],
                    ["VIN", v.vin ? <span key="vin" className="font-mono">{v.vin}</span> : null],
                    ["Engine No.", v.engineNo ? <span key="en" className="font-mono">{v.engineNo}</span> : null],
                    ["Odometer", v.odometerKm != null ? <span key="o" className="tabular-nums">{formatKm(v.odometerKm)}</span> : null],
                    ["Insurance", [v.insuranceProvider, v.insurancePolicyNo].filter(Boolean).join(" · ")],
                    ["Added", formatDate(v.createdAt)],
                  ]}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Owner</CardTitle>
                <CardAction>
                  <CallButton phone={data.owner.phone} name={data.owner.name} />
                </CardAction>
              </CardHeader>
              <CardContent>
                <DetailList
                  items={[
                    [
                      "Name",
                      canViewCustomers ? (
                        <Link key="n" href={`/customers/${data.owner.id}`} className="text-primary hover:underline">
                          {data.owner.name}
                        </Link>
                      ) : (
                        data.owner.name
                      ),
                    ],
                    ["Mobile", <span key="m" className="tabular-nums">{formatMobile(data.owner.phone)}</span>],
                    ["Customer Code", <span key="c" className="font-mono">{data.owner.code}</span>],
                  ]}
                />
                {data.owners.length > 1 && (
                  <div className="mt-4">
                    <p className="mb-2 text-xs text-muted-foreground">Ownership History</p>
                    <ol className="flex flex-col gap-1.5 text-sm">
                      {data.owners.map((o) => (
                        <li key={o.id} className="flex justify-between gap-3">
                          <span>{o.name}</span>
                          <span className="text-muted-foreground">
                            {formatDate(o.fromAt)} – {o.toAt ? formatDate(o.toAt) : "Current"}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Recent Activity</CardTitle>
            </CardHeader>
            <CardContent>
              {data.activity.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing yet.</p>
              ) : (
                <ol className="flex flex-col gap-3">
                  {data.activity.map((a) => (
                    <li key={a.id} className="text-sm">
                      <p className="text-foreground">{a.summary}</p>
                      <p className="text-xs text-muted-foreground">
                        {a.actor} · {formatRelativeDate(a.at)}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="history" className="mt-4">
          <Card className="gap-0 py-0">
            {!history || history.length === 0 ? (
              <EmptyState icon={History} title="No visits yet" description="Visits to any garage on CarVolf appear here from the first check-in." />
            ) : (
              <Table label="Service history at every garage">
                <TableHeader>
                  <TableRow>
                    <TableHead>Job ID</TableHead>
                    <TableHead>Checked In</TableHead>
                    <TableHead>Garage</TableHead>
                    <TableHead className="text-right">Odometer</TableHead>
                    <TableHead>Complaint</TableHead>
                    <TableHead>Parts Used</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {history.map((j) => (
                    <TableRow key={j.id}>
                      <TableCell className="font-mono whitespace-nowrap">{j.jobNumber}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(j.checkedInAt)}</TableCell>
                      <TableCell className={j.isOwnGarage ? "text-foreground" : "text-muted-foreground"}>{j.isOwnGarage ? "This garage" : j.garageName}</TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">{j.odometerIn != null ? formatKm(j.odometerIn) : "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{j.complaint ?? "—"}</TableCell>
                      <TableCell className="text-muted-foreground">
                        {j.parts.length === 0 ? (
                          "—"
                        ) : (
                          <ul>
                            {j.parts.map((p, i) => (
                              <li key={i}>
                                {p.description} <span className="tabular-nums">× {formatQty(p.quantity, p.unit)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge tone={STAGE_TAG[j.stage]!.color}>{STAGE_TAG[j.stage]!.label}</StatusBadge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="reminders" className="mt-4">
          <Card className="gap-0 py-0">
            <ul>
              {reminders.map((r) => {
                const t = reminderTag(r.date, today);
                return (
                  <li key={r.label} className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 last:border-0">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{r.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {r.date ? formatDate(r.date) : "No date recorded"}
                        {r.extra ? ` · ${r.extra}` : ""}
                      </p>
                    </div>
                    <StatusBadge tone={t.color}>{t.label}</StatusBadge>
                  </li>
                );
              })}
            </ul>
          </Card>
        </TabsContent>

        <TabsContent value="documents" className="mt-4">
          <Card>
            <EmptyState icon={FileImage} title="No documents or photos" description="RC and insurance copies aren’t stored here. Inspection photos are on each inspection report." />
          </Card>
        </TabsContent>

        <TabsContent value="notes" className="mt-4">
          <Card>
            {v.notes ? (
              <CardContent>
                <p className="text-sm whitespace-pre-line text-foreground">{v.notes}</p>
              </CardContent>
            ) : (
              <EmptyState icon={NotebookPen} title="No notes" description="Add notes about this vehicle from Edit." />
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}
