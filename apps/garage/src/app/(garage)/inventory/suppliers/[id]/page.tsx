import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ClipboardList } from "lucide-react";
import { DetailList } from "@/components/layout/detail-list";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { PoStatusBadge } from "@/features/inventory/purchase-orders/status-badge";
import { supplierOwed } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { getSupplier } from "@bms-carvolf/core/features/inventory/suppliers/queries";
import { paymentTermsLabel, SUPPLIER_TYPES } from "@bms-carvolf/core/features/inventory/suppliers/schemas";
import { SupplierProfileActions } from "@/features/inventory/suppliers/supplier-actions";
import { can } from "@bms-carvolf/authorization/access";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { activeState } from "@bms-carvolf/core/config/status";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Supplier" };

export default async function SupplierPage({ params, searchParams }: PageProps<"/inventory/suppliers/[id]">) {
  const ctx = await requireModule("inventory");
  const { id } = await params;
  const openEdit = (await searchParams).edit === "1";
  const data = await getSupplier(id);
  if (!data) notFound();
  const s = data.supplier;
  const bank = s.bankDetails;
  const seesBills = can(ctx.access, "supplier_bills");
  if (seesBills) await connection(); // overdue depends on today's date
  const owed = seesBills ? await supplierOwed(ctx, s.id) : null;

  return (
    <>
      <PageHeader back="/inventory/suppliers"
        title={s.name}
        description={[s.type, s.isDefault ? "Default supplier" : null, s.isActive ? null : "Inactive"].filter(Boolean).join(" · ") || undefined}
        actions={
          <SupplierProfileActions
            supplierId={s.id}
            name={s.name}
            openPos={data.openPos}
            openEdit={openEdit}
            can={{
              edit: can(ctx.access, "inventory", "edit"),
              delete: can(ctx.access, "inventory", "delete"),
              createPo: can(ctx.access, "inventory", "create") && s.isActive,
              editBank: data.canSeeBank,
            }}
            defaults={{
              name: s.name,
              type: (SUPPLIER_TYPES as readonly string[]).includes(s.type ?? "") ? (s.type as (typeof SUPPLIER_TYPES)[number]) : "",
              gstin: s.gstin ?? "",
              pan: s.pan ?? "",
              contactPerson: s.contactPerson ?? "",
              phone: formatMobile(s.phone),
              email: s.email ?? "",
              address: s.address ?? "",
              paymentTermsDays: s.paymentTermsDays != null ? String(s.paymentTermsDays) : "",
              creditLimit: s.creditLimit != null ? String(s.creditLimit / 100) : "",
              // Full bank values reach the browser only with the settings right.
              ...(data.canSeeBank
                ? { bankHolder: bank?.holder ?? "", bankName: bank?.bank ?? "", bankAccountNumber: bank?.accountNumber ?? "", bankIfsc: bank?.ifsc ?? "" }
                : {}),
              isDefault: s.isDefault,
              isActive: s.isActive,
            }}
          />
        }
      />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="gap-0 py-0">
          <CardHeader className="py-4">
            <CardTitle>Purchase Orders</CardTitle>
          </CardHeader>
          {data.orders.length === 0 ? (
            <EmptyState icon={ClipboardList} title="No purchase orders yet" description="Purchase orders raised with this supplier appear here." />
          ) : (
            <Table label="Purchase orders">
              <TableHeader>
                <TableRow className="border-t">
                  <TableHead>PO No.</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Expected</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.orders.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell className="whitespace-nowrap">
                      <Link href={`/inventory/purchase-orders/${o.id}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
                        {o.number}
                      </Link>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{formatDate(o.createdAt)}</TableCell>
                    <TableCell className="whitespace-nowrap">{o.expectedDate ? formatDate(o.expectedDate) : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{formatINR(o.total / 100)}</TableCell>
                    <TableCell>
                      <PoStatusBadge status={o.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>

        <div className="flex flex-col gap-4">
          {seesBills && (
            <Card>
              <CardHeader>
                <CardTitle>Bills</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <DetailList
                  columns={1}
                  items={[
                    ["Owed", formatINR((owed?.owed ?? 0) / 100)],
                    ["Overdue", owed && owed.owed > owed.ages.not_due ? formatINR((owed.owed - owed.ages.not_due) / 100) : null],
                    ["Credit to Use", owed?.creditLeft ? formatINR(owed.creditLeft / 100) : null],
                  ]}
                />
                <Link href={`/supplier-bills?supplier=${s.id}`} className="text-sm text-primary hover:underline">
                  View bills
                </Link>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Contact Person", s.contactPerson],
                  ["Phone", s.phone ? <span key="p" className="tabular-nums">{formatMobile(s.phone)}</span> : null],
                  ["Email", s.email],
                  ["GSTIN", s.gstin ? <span key="g" className="font-mono">{s.gstin}</span> : null],
                  ["PAN", s.pan ? <span key="n" className="font-mono">{s.pan}</span> : null],
                  ["Address", s.address ? <span key="a" className="whitespace-pre-line">{s.address}</span> : null],
                  ["Payment Terms", paymentTermsLabel(s.paymentTermsDays)],
                  ["Credit Limit", s.creditLimit != null ? formatINR(s.creditLimit / 100) : "No limit"],
                  ["Status", <StatusBadge key="s" tone={activeState[s.isActive ? "active" : "inactive"].color}>{activeState[s.isActive ? "active" : "inactive"].label}</StatusBadge>],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Bank Details</CardTitle>
            </CardHeader>
            <CardContent>
              {bank ? (
                <DetailList
                  columns={1}
                  items={[
                    ["Account Holder", bank.holder],
                    ["Bank", bank.bank],
                    ["Account Number", bank.accountNumber ? <span key="acc" className="font-mono">{bank.accountNumber}</span> : null],
                    ["IFSC", bank.ifsc ? <span key="ifsc" className="font-mono">{bank.ifsc}</span> : null],
                  ]}
                />
              ) : (
                <p className="text-sm text-muted-foreground">Not added.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
