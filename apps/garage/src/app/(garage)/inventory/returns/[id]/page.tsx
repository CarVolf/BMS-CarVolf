import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { CancelReturnButton } from "@/features/inventory/supplier-returns/cancel-return";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { can } from "@bms-carvolf/authorization/access";
import { isInterState, lineGross, poTotals } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { getSupplierReturn } from "@bms-carvolf/core/features/inventory/supplier-returns/queries";
import { returnReasonLabel } from "@bms-carvolf/core/features/inventory/supplier-returns/schemas";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Supplier Return" };

export default async function SupplierReturnPage({ params }: PageProps<"/inventory/returns/[id]">) {
  const ctx = await requireModule("inventory");
  const { id } = await params;
  const data = await getSupplierReturn(id);
  if (!data) notFound();
  const { ret, supplier, branch, lines } = data;
  const interState = isInterState(supplier.gstin, branch.gstin);
  const t = poTotals(lines, interState);
  const unpriced = lines.filter((l) => l.unitCost === null).length;
  const cancelled = ret.cancelledAt !== null;
  const sums: [string, number][] = [
    ["Subtotal", t.taxableAmount],
    ...((interState ? [["IGST", t.igst]] : [["CGST", t.cgst], ["SGST", t.sgst]]) as [string, number][]),
    ...((t.roundOff !== 0 ? [["Round Off", t.roundOff]] : []) as [string, number][]),
  ];
  return (
    <>
      <PageHeader
        back="/inventory/returns"
        title={ret.number}
        description={`Returned to ${supplier.name} from ${branch.name}`}
        actions={!cancelled && can(ctx.access, "inventory", "delete") ? <CancelReturnButton id={ret.id} number={ret.number} stockMoved={ret.stockMoved} /> : undefined}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="min-w-0 gap-0 py-0">
          <CardHeader className="py-4">
            <CardTitle>Items</CardTitle>
          </CardHeader>
          <Table label="Returned items">
            <TableHeader>
              <TableRow className="border-t">
                <TableHead>Part</TableHead>
                <TableHead className="text-right">Returned</TableHead>
                <TableHead className="text-right">Price Paid</TableHead>
                <TableHead className="text-right">GST</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    <Link href={`/inventory/parts/${l.partId}`} className="text-sm font-medium hover:underline">
                      {l.name}
                    </Link>
                    <div className="font-mono text-xs whitespace-nowrap text-muted-foreground">{l.partNumber}</div>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{formatQty(l.quantity, l.unit)}</TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{l.unitCost === null ? <span className="text-muted-foreground">Not recorded</span> : formatINR(l.unitCost / 100)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatRateBp(l.taxRate)}</TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{l.unitCost === null ? "—" : formatINR(lineGross(l.quantity, l.unitCost) / 100)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex justify-end border-t border-border p-4">
            <dl className="flex w-full max-w-xs flex-col gap-2 text-sm">
              {sums.map(([label, paise]) => (
                <div key={label} className="flex justify-between">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{formatINR(paise / 100)}</dd>
                </div>
              ))}
              <div className="flex justify-between border-t border-border pt-2 font-medium">
                <dt>{cancelled ? "Total" : "Credit Due"}</dt>
                <dd className="tabular-nums">{formatINR(ret.total / 100)}</dd>
              </div>
              {unpriced > 0 && (
                <p className="text-xs text-muted-foreground">
                  {unpriced} item{unpriced === 1 ? "" : "s"} with no price recorded; counted as ₹0.
                </p>
              )}
            </dl>
          </div>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <DetailList
              columns={1}
              items={[
                ["Status", <StatusBadge key="s" tone={cancelled ? "neutral" : "success"}>{cancelled ? "Cancelled" : "Returned"}</StatusBadge>],
                ["Supplier", <Link key="sup" href={`/inventory/suppliers/${supplier.id}`} className="text-primary hover:underline">{supplier.name}</Link>],
                [
                  "Received On",
                  data.poNumber ? (
                    <Link key="po" href={`/inventory/purchase-orders/${ret.purchaseOrderId}`} className="font-mono text-primary hover:underline">
                      {data.poNumber}
                    </Link>
                  ) : (
                    "Part In"
                  ),
                ],
                ["Reason", returnReasonLabel(ret.reason)],
                ["Note", ret.note],
                ["Returned", `${formatDate(ret.createdAt)}${data.by ? ` by ${data.by}` : ""}`],
                ["Cancelled", ret.cancelledAt ? `${formatDate(ret.cancelledAt)}${data.cancelledBy ? ` by ${data.cancelledBy}` : ""}` : null],
              ]}
            />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
