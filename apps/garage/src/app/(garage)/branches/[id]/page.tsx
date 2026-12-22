import type { Metadata } from "next";
import { PageTabs } from "@/components/layout/page-tabs";
import { notFound } from "next/navigation";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Tabs, TabsContent } from "@bms-carvolf/ui/tabs";
import { BaysTable } from "@/features/branches/bays-table";
import { BranchEditButton } from "@/features/branches/branch-edit-sheet";
import { BranchFacilitiesForm } from "@/features/branches/branch-facilities-form";
import { facilityNames } from "@bms-carvolf/core/features/platform/masters/facility-queries";
import { paymentMethods } from "@bms-carvolf/core/features/platform/console-settings/store";
import { BranchHoursForm } from "@/features/branches/branch-hours-form";
import { getBranch } from "@bms-carvolf/core/features/branches/queries";
import { formatAddress, maskAccountNumber, type AddressValue } from "@bms-carvolf/core/features/branches/schemas";
import { getLocationOptions } from "@bms-carvolf/core/features/master/locations";
import { PendingChangeNote } from "@/features/settings/pending-change";
import { can } from "@bms-carvolf/authorization/access";
import { BRANCH_LINES_ENABLED, moduleInLines } from "@bms-carvolf/config/products";
import { BranchLinesForm } from "@/features/branches/branch-lines-form";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { markerColor, recordStatus } from "@bms-carvolf/core/config/status";

export const metadata: Metadata = { title: "Branch" };

export default async function BranchPage({ params, searchParams }: PageProps<"/branches/[id]">) {
  const ctx = await requireModule("branches");
  const { id } = await params;
  const sp = await searchParams;
  const TAB_VALUES = ["overview", "lines", "bays", "hours", "facilities"] as const;
  // Tabs are URL views (?tab=), so PageTabs can link them; the first is the default.
  // Choosing lines makes sense only with more than one, and only once the gate is open.
  const showLines = BRANCH_LINES_ENABLED && ctx.products.length > 1;
  const tab = TAB_VALUES.find((t) => t === sp.tab && (t !== "lines" || showLines)) ?? TAB_VALUES[0];
  const [data, locations, facilities, methods] = await Promise.all([getBranch(id), getLocationOptions(), facilityNames(), paymentMethods()]);
  if (!data) notFound();
  const b = data.branch;
  const bank = data.details.bank;
  const canEdit = can(ctx.access, "branches", "edit");
  const masked = maskAccountNumber(bank.accountNumber);

  const gstinReq = data.pending.gstin;
  const addressReq = data.pending.address;
  const pendingGstin = gstinReq ? { requested: String(gstinReq.requestedValue ?? ""), since: gstinReq.createdAt } : null;
  const pendingAddress = addressReq ? { requested: formatAddress(addressReq.requestedValue as AddressValue, locations), since: addressReq.createdAt } : null;
  const address = formatAddress(b, locations);

  return (
    <>
      <PageHeader back="/branches"
        title={b.name}
        description={[b.code, b.type, [data.cityName, data.stateName].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}
      />
      <PageTabs
        label="Branch sections"
        tabs={[
          { href: `/branches/${id}`, label: "Overview" },
          ...(showLines ? [{ href: `/branches/${id}?tab=lines`, label: "Product Lines" }] : []),
          // Bays are where job cards are worked on.
          ...(ctx.garageModules.includes("job_sheets") && moduleInLines("job_sheets", data.lines) ? [{ href: `/branches/${id}?tab=bays`, label: `Bays (${data.bays.length})` }] : []),
          { href: `/branches/${id}?tab=hours`, label: "Hours" },
          { href: `/branches/${id}?tab=facilities`, label: "Facilities" },
        ]}
        actions={
            canEdit ? (
              <BranchEditButton
                branchId={b.id}
                isPrimary={b.isPrimary}
                locations={locations}
                maskedAccount={masked}
                pending={{ gstin: pendingGstin, address: pendingAddress }}
                defaults={{
                  name: b.name,
                  code: b.code,
                  type: b.type ?? "",
                  addressLine1: b.addressLine1 ?? "",
                  addressLine2: b.addressLine2 ?? "",
                  stateId: b.stateId ?? "",
                  cityId: b.cityId ?? "",
                  pincode: b.pincode ?? "",
                  phone: b.phone ? formatMobile(b.phone) : "",
                  email: b.email ?? "",
                  upiId: b.upiId ?? "",
                  gstin: b.gstin ?? "",
                  // The full account number never leaves the server; blank keeps it.
                  bank: { holder: bank.holder ?? "", bankName: bank.bankName ?? "", accountNumber: "", ifsc: bank.ifsc ?? "" },
                }}
              />
            ) : undefined
        }
      />

      <Tabs value={tab}>

        <TabsContent value="overview" className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card>
            <CardHeader>
              <CardTitle>Branch Details</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap gap-1.5">
                {b.isPrimary && <StatusBadge tone={markerColor}>Primary Branch</StatusBadge>}
                <StatusBadge tone={recordStatus[b.status].color}>{recordStatus[b.status].label}</StatusBadge>
              </div>
              <DetailList
                items={[
                  [b.isPrimary ? "Registered Address" : "Address", address],
                  ["Phone", b.phone ? <span key="p" className="tabular-nums">{formatMobile(b.phone)}</span> : null],
                  ["Email", b.email],
                  ["UPI ID", b.upiId],
                  ["GSTIN", b.gstin ? <span key="g" className="font-mono">{b.gstin}</span> : null],
                ]}
              />
              {pendingAddress && (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">Registered Address</span>
                  <PendingChangeNote requested={pendingAddress.requested} since={pendingAddress.since} />
                </div>
              )}
              {pendingGstin && (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">GSTIN</span>
                  <PendingChangeNote requested={pendingGstin.requested} since={pendingGstin.since} />
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Bank Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Account Holder", bank.holder],
                  ["Bank", bank.bankName],
                  ["Account Number", masked ? <span key="a" className="font-mono">{masked}</span> : null],
                  ["IFSC", bank.ifsc ? <span key="i" className="font-mono">{bank.ifsc}</span> : null],
                ]}
              />
            </CardContent>
          </Card>
        </TabsContent>

        {showLines && (
          <TabsContent value="lines" className="mt-4">
            <Card>
              <CardContent>
                <BranchLinesForm
                  key={data.lines.join()}
                  branchId={b.id}
                  lines={ctx.products}
                  current={data.lines}
                  openJobs={data.openJobs}
                  canEdit={can(ctx.access, "branches", "settings")}
                />
              </CardContent>
            </Card>
          </TabsContent>
        )}

        <TabsContent value="bays" className="mt-4">
          <BaysTable branchId={b.id} rows={data.bays} canEdit={canEdit} />
        </TabsContent>

        <TabsContent value="hours" className="mt-4">
          <Card>
            <CardContent>
              <BranchHoursForm branchId={b.id} hours={data.details.hours} canEdit={canEdit} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="facilities" className="mt-4">
          <Card>
            <CardContent>
              <BranchFacilitiesForm
                branchId={b.id}
                canEdit={canEdit}
                facilities={facilities}
                methods={methods}
                defaults={{ facilities: data.details.facilities.filter((f) => facilities.includes(f)), paymentMethods: data.details.paymentMethods.filter((m) => methods.includes(m)) }}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}
