import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { DetailList } from "@/components/layout/detail-list";
import { PageHeader } from "@/components/layout/page-header";
import { BillActions, RemoveCreditButton, UseCreditButton } from "@/features/inventory/supplier-bills/bill-actions";
import { Card, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { can } from "@bms-carvolf/authorization/access";
import { lineGross } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { getSupplierBill } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { BILL_STATES } from "@bms-carvolf/core/features/inventory/supplier-bills/schemas";
import type { BillDifference } from "@bms-carvolf/core/features/inventory/supplier-bills/statement";
import { PAYMENT_METHODS } from "@bms-carvolf/core/features/payments/service";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatQty, fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Supplier Bill" };

/** What to check with the supplier on one line, in words. */
function differences(d: BillDifference | null, unit: string | null): string[] {
  if (!d) return [];
  const q = toMilli(d.quantity);
  const out: string[] = [];
  if (q !== 0) out.push(`${formatQty(fromMilli(Math.abs(q)), unit)} ${q > 0 ? "more" : "less"} than received and not billed (${formatQty(d.expected, unit)})`);
  if (d.price) out.push(`${formatINR(Math.abs(d.price) / 100)} ${d.price > 0 ? "dearer" : "cheaper"} than on receipt`);
  return out;
}

export default async function SupplierBillPage({ params }: PageProps<"/supplier-bills/[id]">) {
  const ctx = await requireModule("supplier_bills");
  const { id } = await params;
  await connection(); // overdue depends on today's date
  const data = await getSupplierBill(id);
  if (!data) notFound();
  const { bill, supplier, branch, lines, payments, credits, creditsLeft, owed } = data;
  const state = BILL_STATES[data.state];
  const rights = { edit: can(ctx.access, "supplier_bills", "edit"), delete: can(ctx.access, "supplier_bills", "delete") };
  const seesStock = can(ctx.access, "inventory");
  const label = bill.number ?? `Bill ${bill.supplierBillNo}`;
  const off = lines.filter((l) => differences(l.difference, l.unit).length > 0).length;
  const sums: [string, number][] = [
    ["Subtotal", bill.taxableAmount],
    ...((bill.isInterState ? [["IGST", bill.igst]] : [["CGST", bill.cgst], ["SGST", bill.sgst]]) as [string, number][]),
    ...((bill.roundOff !== 0 ? [["Round Off", bill.roundOff]] : []) as [string, number][]),
  ];
  const by = (name: string | null) => (name ? ` by ${name}` : "");
  const canUseCredit = bill.status === "posted" && owed > 0 && rights.edit;
  const returnNo = (r: { returnId: string; number: string }) =>
    seesStock ? (
      <Link href={`/inventory/returns/${r.returnId}`} className="font-mono text-primary hover:underline">
        {r.number}
      </Link>
    ) : (
      <span className="font-mono">{r.number}</span>
    );
  return (
    <>
      <PageHeader
        back="/supplier-bills"
        title={label}
        description={`${supplier.name}, bill ${bill.supplierBillNo}`}
        actions={<BillActions id={id} supplierId={supplier.id} label={label} status={bill.status} owed={owed} can={rights} />}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="min-w-0 gap-0 py-0">
            <CardHeader className="py-4">
              <CardTitle>Items</CardTitle>
              {off > 0 && (
                <p className="text-sm text-warning-text">
                  {off} {off === 1 ? "line differs" : "lines differ"} from what was received.
                </p>
              )}
            </CardHeader>
            <Table label="Bill items">
              <TableHeader>
                <TableRow className="border-t">
                  <TableHead>Item</TableHead>
                  <TableHead className="text-right">Quantity</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  <TableHead className="text-right">GST</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map(({ line: l, partNumber, unit, difference }) => (
                  <TableRow key={l.id}>
                    <TableCell className="whitespace-normal">
                      {l.partId && seesStock ? (
                        <Link href={`/inventory/parts/${l.partId}`} className="text-sm font-medium hover:underline">
                          {l.description}
                        </Link>
                      ) : (
                        <span className="text-sm font-medium">{l.description}</span>
                      )}
                      {partNumber && <div className="font-mono text-xs text-muted-foreground">{partNumber}</div>}
                      {differences(difference, unit).map((d) => (
                        <div key={d} className="text-xs text-warning-text">
                          {d}
                        </div>
                      ))}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">{unit ? formatQty(l.quantity, unit) : fromMilli(toMilli(l.quantity))}</TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">{formatINR(l.unitCost / 100)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatRateBp(l.taxRate)}</TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">{formatINR(lineGross(l.quantity, l.unitCost) / 100)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex justify-end border-t border-border p-4">
              <dl className="flex w-full max-w-xs flex-col gap-2 text-sm">
                {sums.map(([name, paise]) => (
                  <div key={name} className="flex justify-between">
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd className="tabular-nums">{formatINR(paise / 100)}</dd>
                  </div>
                ))}
                <div className="flex justify-between border-t border-border pt-2 font-medium">
                  <dt>Total</dt>
                  <dd className="tabular-nums">{formatINR(bill.total / 100)}</dd>
                </div>
                {bill.status === "posted" && (
                  <>
                    <div className="flex justify-between">
                      <dt className="text-muted-foreground">Paid</dt>
                      <dd className="tabular-nums">{formatINR(bill.amountPaid / 100)}</dd>
                    </div>
                    {bill.amountCredited > 0 && (
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">Return Credit</dt>
                        <dd className="tabular-nums">{formatINR(bill.amountCredited / 100)}</dd>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-border pt-2 font-medium">
                      <dt>Still Owed</dt>
                      <dd className="tabular-nums">{formatINR(owed / 100)}</dd>
                    </div>
                  </>
                )}
              </dl>
            </div>
          </Card>

          {(payments.length > 0 || credits.length > 0) && (
            <Card className="min-w-0 gap-0 py-0">
              <CardHeader className="py-4">
                <CardTitle>Settled By</CardTitle>
              </CardHeader>
              <ul>
                {payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
                    <div>
                      <span className="font-mono">{p.number}</span> {p.cancelled && <StatusBadge>Cancelled</StatusBadge>}
                      <p className="text-xs text-muted-foreground">{[PAYMENT_METHODS[p.method], p.reference, formatDate(p.paidOn)].filter(Boolean).join(" · ")}</p>
                    </div>
                    <span className={p.cancelled ? "text-muted-foreground tabular-nums line-through" : "tabular-nums"}>{formatINR(p.amount / 100)}</span>
                  </li>
                ))}
                {credits.map((c) => (
                  <li key={c.returnId} className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
                    <div>
                      {returnNo(c)}
                      <p className="text-xs text-muted-foreground">Credit for returned goods</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {rights.edit && <RemoveCreditButton returnId={c.returnId} billId={id} number={c.number} />}
                      <span className="tabular-nums">{formatINR(c.amount / 100)}</span>
                    </div>
                  </li>
                ))}
              </ul>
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
                  ["Status", <StatusBadge key="s" tone={state.tone}>{state.label}</StatusBadge>],
                  ["Supplier", seesStock ? <Link key="sup" href={`/inventory/suppliers/${supplier.id}`} className="text-primary hover:underline">{supplier.name}</Link> : supplier.name],
                  ["Supplier's Bill No.", <span key="no" className="font-mono">{bill.supplierBillNo}</span>],
                  ["Branch", branch.name],
                  ["Bill Date", formatDate(bill.billDate)],
                  ["Due", formatDate(bill.dueDate)],
                  ["Note", bill.note ? <span key="n" className="whitespace-normal">{bill.note}</span> : null],
                  ["Entered", `${formatDate(bill.createdAt)}${by(data.createdBy)}`],
                  ["Posted", bill.postedAt ? `${formatDate(bill.postedAt)}${by(data.postedBy)}` : null],
                  ...((bill.voidedAt ? [["Voided", <span key="v" className="whitespace-normal">{`${formatDate(bill.voidedAt)}${by(data.voidedBy)}: ${bill.voidReason}`}</span>]] : []) as [string, React.ReactNode][]),
                ]}
              />
            </CardContent>
          </Card>
          {canUseCredit && creditsLeft.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Credit You Can Use</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">{supplier.name} owes you this for returned goods.</p>
                <ul className="flex flex-col gap-3">
                  {creditsLeft.map((c) => (
                    <li key={c.returnId} className="flex items-center justify-between gap-3 text-sm">
                      <div>
                        {returnNo(c)}
                        <p className="text-xs text-muted-foreground tabular-nums">{formatINR(c.left / 100)} left</p>
                      </div>
                      <UseCreditButton returnId={c.returnId} billId={id} number={c.number} amount={Math.min(c.left, owed)} />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
