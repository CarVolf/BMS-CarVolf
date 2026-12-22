import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Car, History, ReceiptText } from "lucide-react";
import { DetailList } from "@/components/layout/detail-list";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatCard } from "@/components/layout/stat-card";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { Tabs, TabsContent } from "@bms-carvolf/ui/tabs";
import { CustomerProfileActions } from "@/features/customers/customer-actions-bar";
import { getCustomer } from "@bms-carvolf/core/features/customers/queries";
import { CUSTOMER_INVOICE_LIMIT, invoicesForCustomer } from "@bms-carvolf/core/features/invoices/queries";
import { invoiceLabel } from "@bms-carvolf/core/features/invoices/schemas";
import { InvoiceStatusBadge } from "@/features/invoices/status-badge";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { CHANNEL_LABELS, CUSTOMER_TYPE_LABELS, GENDER_LABELS } from "@bms-carvolf/core/features/customers/schemas";
import { getLocationOptions } from "@bms-carvolf/core/features/master/locations";
import { jobStage, type TagColor, activeState, reminderStatus } from "@bms-carvolf/core/config/status";
import { can, hasModule } from "@bms-carvolf/authorization/access";
import { formatDate, formatINR, formatRelativeDate } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { seesCustomerList } from "@bms-carvolf/core/features/customers/visibility";

export const metadata: Metadata = { title: "Customer" };

const STAGE_TAG: Record<string, { label: string; color: TagColor }> = jobStage;

function expiryTag(date: string | null) {
  if (!date) return null;
  const days = Math.round((new Date(date).getTime() - Date.now()) / 864e5);
  if (days < 0) return reminderStatus.expired;
  if (days <= 30) return { label: `in ${days} days`, color: reminderStatus.due.color };
  return null;
}

export default async function CustomerProfilePage({ params, searchParams }: PageProps<"/customers/[id]">) {
  const ctx = await requireModule("customers");
  const { id } = await params;
  const sp = await searchParams;
  const seesInvoices = can(ctx.access, "invoices", "view");
  const TAB_VALUES = seesInvoices ? (["overview", "vehicles", "history", "invoices"] as const) : (["overview", "vehicles", "history"] as const);
  // Tabs are URL views (?tab=), so PageTabs can link them; the first is the default.
  const tab = TAB_VALUES.find((t) => t === sp.tab) ?? TAB_VALUES[0];
  await connection(); // relative dates ("3 days ago") are per request
  const [data, locations, invoices] = await Promise.all([
    getCustomer(id),
    getLocationOptions(),
    tab === "invoices" ? invoicesForCustomer(id) : Promise.resolve([]),
  ]);
  if (!data || data.customer.deletedAt) notFound();
  const c = data.customer;
  const lastVisit = data.jobs[0]?.checkedInAt;

  return (
    <>
      <PageHeader back={seesCustomerList(ctx) ? "/customers" : "/vehicles"}
        title={c.name}
        description={[c.code, CUSTOMER_TYPE_LABELS[c.type], c.companyName, `prefers ${CHANNEL_LABELS[c.preferredChannel]}`, data.cityName].filter(Boolean).join(" · ")}
      />
      <PageTabs
        label="Customer sections"
        tabs={[
          { href: `/customers/${id}`, label: "Overview" },
          { href: `/customers/${id}?tab=vehicles`, label: `Vehicles (${data.vehicles.length})` },
          { href: `/customers/${id}?tab=history`, label: "Service History" },
          ...(seesInvoices ? [{ href: `/customers/${id}?tab=invoices`, label: "Invoices" }] : []),
        ]}
        actions={
            <CustomerProfileActions
              customerId={c.id}
              name={c.name}
              phone={c.phone}
              whatsapp={c.whatsapp ?? c.phone}
              locations={locations}
              can={{
                edit: can(ctx.access, "customers", "edit"),
                archive: can(ctx.access, "customers", "delete"),
                addVehicle: can(ctx.access, "vehicles", "create"),
              }}
              defaults={{
                name: c.name,
                phone: formatMobile(c.phone),
                whatsapp: c.whatsapp ? formatMobile(c.whatsapp) : "",
                email: c.email ?? "",
                type: c.type,
                companyName: c.companyName ?? "",
                gstin: c.gstin ?? "",
                dateOfBirth: c.dateOfBirth ?? "",
                gender: (c.gender as never) ?? undefined,
                addressLine1: c.addressLine1 ?? "",
                addressLine2: c.addressLine2 ?? "",
                stateId: c.stateId ?? "",
                cityId: c.cityId ?? "",
                pincode: c.pincode ?? "",
                preferredChannel: c.preferredChannel,
                tags: c.tags.join(", "),
                notes: c.notes ?? "",
              }}
            />
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Vehicles" value={data.vehicles.length} />
        <StatCard label="Total Jobs" value={data.jobs.length} />
        <StatCard label="Total Spent" value={formatINR(data.totalSpent / 100)} />
        <StatCard label="Last Visit" value={lastVisit ? formatRelativeDate(lastVisit) : "—"} />
      </div>

      <Tabs value={tab}>

        <TabsContent value="overview" className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                items={[
                  ["Mobile", <span key="m" className="tabular-nums">{formatMobile(c.phone)}</span>],
                  ["WhatsApp", <span key="w" className="tabular-nums">{formatMobile(c.whatsapp ?? c.phone)}</span>],
                  ["Email", c.email],
                  ["GSTIN", c.gstin ? <span key="g" className="font-mono">{c.gstin}</span> : null],
                  ["Date of Birth", c.dateOfBirth ? formatDate(c.dateOfBirth) : null],
                  ["Gender", c.gender ? GENDER_LABELS[c.gender as keyof typeof GENDER_LABELS] : null],
                  ["Address", [c.addressLine1, c.addressLine2].filter(Boolean).join(", ")],
                  ["City / State", [data.cityName, data.stateName, c.pincode].filter(Boolean).join(", ")],
                  ["Tags", c.tags.length ? c.tags.join(", ") : null],
                  ["Customer Since", formatDate(c.createdAt)],
                ]}
              />
              {c.notes && <p className="mt-4 rounded-md bg-background p-3 text-sm whitespace-pre-line text-muted-foreground">{c.notes}</p>}
            </CardContent>
          </Card>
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

        <TabsContent value="vehicles" className="mt-4">
          {data.vehicles.length === 0 ? (
            <Card>
              <EmptyState icon={Car} title="No vehicles yet" description="Add a vehicle to check it in and keep its service history." />
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {data.vehicles.map((v) => {
                const ins = expiryTag(v.insuranceExpiry);
                const puc = expiryTag(v.pucExpiry);
                return (
                  <Link key={v.id} href={`/vehicles/${v.id}`} className="rounded-xl border border-border bg-card p-5 transition-colors hover:bg-accent">
                    <p className="text-sm font-medium">{[v.make, v.model, v.variant].filter(Boolean).join(" ")}</p>
                    <p className="mt-0.5 font-mono text-sm text-muted-foreground">{v.registrationNo}</p>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      <StatusBadge tone={activeState[v.status === "active" ? "active" : "inactive"].color}>{activeState[v.status === "active" ? "active" : "inactive"].label}</StatusBadge>
                      {ins && <StatusBadge tone={ins.color}>Insurance {ins.label}</StatusBadge>}
                      {puc && <StatusBadge tone={puc.color}>PUC {puc.label}</StatusBadge>}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="history" className="mt-4">
          <Card className="gap-0 py-0">
            {data.jobs.length === 0 ? (
              <EmptyState icon={History} title="No visits yet" description="Jobs appear here from the first check-in." />
            ) : (
              <Table label="Service history">
                <TableHeader>
                  <TableRow>
                    <TableHead>Job ID</TableHead>
                    <TableHead>Checked In</TableHead>
                    <TableHead>Complaint</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.jobs.map((j) => (
                    <TableRow key={j.id}>
                      <TableCell className="font-mono whitespace-nowrap">{j.jobNumber}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(j.checkedInAt)}</TableCell>
                      <TableCell className="text-muted-foreground">{j.complaint ?? "—"}</TableCell>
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

        <TabsContent value="invoices" className="mt-4">
          <Card className="gap-0 py-0">
            {invoices.length === 0 ? (
              <EmptyState
                icon={ReceiptText}
                title="No invoices yet"
                description={hasModule(ctx.access, "job_sheets") ? "A draft invoice is created when this customer's Job Card is completed." : "Counter sales to this customer appear here."}
              />
            ) : (
              <Table label="Invoices">
                <TableHeader>
                  <TableRow>
                    <TableHead>Invoice No.</TableHead>
                    <TableHead>Job ID</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invoices.map((inv) => (
                    <TableRow key={inv.id}>
                      <TableCell className="whitespace-nowrap">
                        <Link href={`/invoices/${inv.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                          {invoiceLabel(inv)}
                        </Link>
                      </TableCell>
                      <TableCell className="font-mono whitespace-nowrap">
                        {inv.jobNumber ?? <span className="font-sans text-muted-foreground">Counter sale</span>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{formatDate(inv.date)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatINR(inv.total / 100)}</TableCell>
                      <TableCell className="text-right tabular-nums">{inv.display === "draft" || inv.display === "void" ? "—" : formatINR(inv.balance / 100)}</TableCell>
                      <TableCell>
                        <InvoiceStatusBadge status={inv.display} overdue={inv.overdue} payLater={inv.payLater} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {invoices.length === CUSTOMER_INVOICE_LIMIT && (
              <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
                Showing the latest {CUSTOMER_INVOICE_LIMIT}. Search for this customer in Invoices for older ones.
              </p>
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}
