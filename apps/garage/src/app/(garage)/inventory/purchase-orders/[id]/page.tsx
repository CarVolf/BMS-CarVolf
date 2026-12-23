import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { PurchaseOrderActions } from "@/features/inventory/purchase-orders/po-actions";
import { getPurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { isInterState, lineGross, poTotals, remainingQty } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { ReturnButton } from "@/features/inventory/supplier-returns/return-dialog";
import { PoStatusBadge } from "@/features/inventory/purchase-orders/status-badge";
import { paymentTermsLabel } from "@bms-carvolf/core/features/inventory/suppliers/schemas";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { can } from "@bms-carvolf/authorization/access";
import { formatDate, formatINR, formatRelativeDate } from "@bms-carvolf/utils/format";
import { formatQty, fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { SuperAdminDeleteButton } from "@/features/platform/support/erase-ui";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export const metadata: Metadata = { title: "Purchase Order" };

export default async function PurchaseOrderPage({ params }: PageProps<"/inventory/purchase-orders/[id]">) {
  const ctx = await requireModule("inventory");
  const { id } = await params;
  await connection(); // timeline shows relative times
  const data = await getPurchaseOrder(id);
  if (!data) notFound();
  const { po, supplier, branch, lines } = data;
  const interState = isInterState(supplier.gstin, branch.gstin);
  const totals = poTotals(
    lines.map((l) => ({ quantity: l.quantityOrdered, unitCost: l.unitCost, taxRate: l.taxRate })),
    interState,
  );
  const anyReceived = lines.some((l) => toMilli(l.quantityReceived) > 0);
  const returnable = lines
    .map((l) => ({ id: l.id, partName: l.partName, partNumber: l.partNumber, unit: l.unit, unitCost: l.unitCost, left: fromMilli(toMilli(l.quantityReceived) - toMilli(l.quantityReturned)) }))
    .filter((l) => toMilli(l.left) > 0);
  const unpriced = lines.filter((l) => l.unitCost == null).length;

  return (
    <>
      <PageHeader back="/inventory/purchase-orders"
        title={po.number}
        description={`${supplier.name} · deliver to ${branch.name}`}
        actions={
          <>
          <PurchaseOrderActions
            poId={po.id}
            number={po.number}
            status={po.status}
            anyReceived={anyReceived}
            lines={lines.map((l) => ({
              id: l.id,
              partNumber: l.partNumber,
              partName: l.partName,
              unit: l.unit,
              remaining: remainingQty(l),
              unitCost: l.unitCost,
              keepsBatches: data.trackQuantity && l.keepsBatches,
            }))}
            can={{ edit: can(ctx.access, "inventory", "edit"), cancel: can(ctx.access, "inventory", "delete") }}
          />
            {anyReceived && can(ctx.access, "supplier_bills", "create") && ctx.branches.some((b) => b.id === branch.id) && (
              <Button variant="outline" asChild>
                <Link href={`/supplier-bills/new?supplier=${supplier.id}&branch=${branch.id}`}>Enter Bill</Link>
              </Button>
            )}
            {returnable.length > 0 && can(ctx.access, "inventory", "edit") && ctx.branches.some((b) => b.id === branch.id) && (
              <ReturnButton source={{ kind: "purchase_order", id: po.id }} supplierName={supplier.name} tracked={data.trackQuantity} lines={returnable} />
            )}
            {ctx.support && <SuperAdminDeleteButton kind="purchase_order" id={po.id} number={po.number} />}
          </>
        }
      />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="gap-0 py-0">
            <CardHeader className="py-4">
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <Table label="Order items">
              <TableHeader>
                <TableRow className="border-t">
                  <TableHead>Part</TableHead>
                  <TableHead className="text-right">Ordered</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead className="text-right">Unit Cost</TableHead>
                  <TableHead className="text-right">GST</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell>
                      <div className="text-sm font-medium">{l.partName}</div>
                      <div className="font-mono text-xs whitespace-nowrap text-muted-foreground">{l.partNumber}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(l.quantityOrdered, l.unit)}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {formatQty(l.quantityReceived)}
                      {toMilli(l.quantityReturned) > 0 && <div className="text-xs text-muted-foreground">{formatQty(l.quantityReturned)} returned</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">{formatQty(remainingQty(l))}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {l.unitCost != null ? formatINR(l.unitCost / 100) : <span className="text-muted-foreground">Not priced</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatRateBp(l.taxRate)}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {l.unitCost != null ? formatINR(lineGross(l.quantityOrdered, l.unitCost) / 100) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex justify-end border-t border-border p-4">
              <dl className="flex w-full max-w-xs flex-col gap-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Subtotal</dt>
                  <dd className="tabular-nums">{formatINR(totals.taxableAmount / 100)}</dd>
                </div>
                {interState ? (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">IGST</dt>
                    <dd className="tabular-nums">{formatINR(totals.igst / 100)}</dd>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between">
                      <dt className="text-muted-foreground">CGST</dt>
                      <dd className="tabular-nums">{formatINR(totals.cgst / 100)}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-muted-foreground">SGST</dt>
                      <dd className="tabular-nums">{formatINR(totals.sgst / 100)}</dd>
                    </div>
                  </>
                )}
                {totals.roundOff !== 0 && (
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">Round Off</dt>
                    <dd className="tabular-nums">{formatINR(totals.roundOff / 100)}</dd>
                  </div>
                )}
                <div className="flex justify-between border-t border-border pt-2 text-sm font-medium">
                  <dt>Total</dt>
                  <dd className="tabular-nums">{formatINR(totals.total / 100)}</dd>
                </div>
                {unpriced > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {unpriced} item{unpriced === 1 ? "" : "s"} not priced yet; counted as ₹0.
                  </p>
                )}
              </dl>
            </div>
          </Card>
          {po.notes && (
            <Card>
              <CardHeader>
                <CardTitle>Notes</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm whitespace-pre-line text-muted-foreground">{po.notes}</p>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <DetailList
                columns={1}
                items={[
                  ["Status", <PoStatusBadge key="s" status={po.status} />],
                  [
                    "Supplier",
                    <Link key="sup" href={`/inventory/suppliers/${supplier.id}`} {...NEW_TAB} className="text-primary hover:underline">
                      {supplier.name}
                    </Link>,
                  ],
                  ["Deliver To", branch.name],
                  ["Date", formatDate(po.createdAt)],
                  ["Expected", po.expectedDate ? formatDate(po.expectedDate) : null],
                  ["Payment Terms", paymentTermsLabel(po.paymentTermsDays)],
                  [
                    "Returns",
                    data.returns.length ? (
                      <span key="r" className="flex flex-col">
                        {data.returns.map((r) => (
                          <span key={r.id}>
                            <Link href={`/inventory/returns/${r.id}`} className="font-mono text-primary hover:underline">
                              {r.number}
                            </Link>
                            {r.cancelledAt && " (cancelled)"}
                          </span>
                        ))}
                      </span>
                    ) : null,
                  ],
                  ["Placed", po.approvedAt ? formatDate(po.approvedAt) : null],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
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
        </div>
      </div>
    </>
  );
}
