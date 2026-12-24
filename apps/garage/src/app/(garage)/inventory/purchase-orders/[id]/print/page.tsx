import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { DocumentHeader, DocumentParties, DocumentSheet, DocumentSignatures, DocumentStyles } from "@/components/documents/document";
import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/layout/print-button";

import { getPurchaseOrder } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { isInterState, lineGross, poTotals } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { paymentTermsLabel } from "@bms-carvolf/core/features/inventory/suppliers/schemas";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { amountInWords } from "@bms-carvolf/core/lib/money";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { letterhead } from "@bms-carvolf/core/server/documents/letterhead";

export const metadata: Metadata = { title: "Print Purchase Order" };

export default async function PrintPurchaseOrderPage({ params }: PageProps<"/inventory/purchase-orders/[id]/print">) {
  const ctx = await requireModule("inventory");
  const { id } = await params;
  const data = await getPurchaseOrder(id);
  if (!data) notFound();
  const { po, supplier, branch, lines } = data;
  const { issuer } = await letterhead(ctx.garage.id, branch.id);
  const interState = isInterState(supplier?.gstin, branch.gstin);
  const totals = poTotals(
    lines.map((l) => ({ quantity: l.quantityOrdered, unitCost: l.unitCost, taxRate: l.taxRate })),
    interState,
  );
  const unpriced = lines.some((l) => l.unitCost == null);

  return (
    <>
      <DocumentStyles />
      <PageHeader back={`/inventory/purchase-orders/${po.id}`}
        title={`Print ${po.number}`}
        description="A4. Prices left blank are for the supplier to fill in."
        actions={
          <>
            <PrintButton label="Print PO" />
          </>
        }
      />
      <DocumentSheet label={`Purchase order ${po.number}`} signatures={<DocumentSignatures issuerName={issuer.legalName ?? issuer.name} customer={false} />}>
        <DocumentHeader
          issuer={issuer}
          title="Purchase Order"
          flag={po.status === "cancelled" ? "Cancelled" : null}
        />

        <DocumentParties
          details={{ title: "Order Details", numberLabel: "PO No.", number: po.number, meta: [
            { label: "Date", value: formatDate(po.approvedAt ?? po.createdAt) },
            ...(po.expectedDate ? [{ label: "Expected", value: formatDate(po.expectedDate) }] : []),
            { label: "Terms", value: paymentTermsLabel(po.paymentTermsDays) },
          ] }}
          left={{
            label: "Supplier",
            lines: supplier ? [
              supplier.name,
              supplier.address ? <span className="whitespace-pre-line">{supplier.address}</span> : null,
              supplier.contactPerson ? `Attn: ${supplier.contactPerson}` : null,
              supplier.phone ? `Phone ${formatMobile(supplier.phone)}` : null,
              supplier.gstin ? (
                <>
                  GSTIN <span className="font-mono">{supplier.gstin}</span>
                </>
              ) : null,
            ] : ["Not chosen yet"],
          }}
          right={{
            label: "Deliver To",
            lines: [`${issuer.name} · ${branch.name}`, issuer.address, branch.phone ? `Phone ${formatMobile(branch.phone)}` : null],
          }}
        />

        <table className="mt-6">
          <thead>
            <tr>
              <th style={{ width: 28 }}>#</th>
              <th>Item</th>
              <th>HSN</th>
              <th className="num">Qty</th>
              <th className="num">Unit Cost</th>
              <th className="num">GST</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.id}>
                <td>{i + 1}</td>
                <td>
                  <div>{l.partName}</div>
                  <div className="muted font-mono text-[11px]">{l.partNumber}</div>
                </td>
                <td className="font-mono">{l.hsnCode ?? ""}</td>
                <td className="num">{formatQty(l.quantityOrdered, l.unit)}</td>
                <td className="num">{l.unitCost != null ? formatINR(l.unitCost / 100) : <span className="blank" aria-label="To be filled by supplier" />}</td>
                <td className="num">{formatRateBp(l.taxRate)}</td>
                <td className="num amount">{l.unitCost != null ? formatINR(lineGross(l.quantityOrdered, l.unitCost) / 100) : <span className="blank" />}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Not DocumentTotals: unpriced lines change the total's label and suppress the amount in words. */}
        <section className="avoid-break mt-4 flex justify-end">
          <dl className="grid w-72 grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            <dt className="muted">Subtotal</dt>
            <dd className="num">{formatINR(totals.taxableAmount / 100)}</dd>
            {interState ? (
              <>
                <dt className="muted">IGST</dt>
                <dd className="num">{formatINR(totals.igst / 100)}</dd>
              </>
            ) : (
              <>
                <dt className="muted">CGST</dt>
                <dd className="num">{formatINR(totals.cgst / 100)}</dd>
                <dt className="muted">SGST</dt>
                <dd className="num">{formatINR(totals.sgst / 100)}</dd>
              </>
            )}
            {totals.roundOff !== 0 && (
              <>
                <dt className="muted">Round Off</dt>
                <dd className="num">{formatINR(totals.roundOff / 100)}</dd>
              </>
            )}
            <dt className="rule border-t pt-1 font-semibold">Total{unpriced ? " (priced items)" : ""}</dt>
            <dd className="num rule border-t pt-1 font-semibold">{formatINR(totals.total / 100)}</dd>
          </dl>
        </section>
        {!unpriced && totals.total > 0 && <p className="mt-2 text-right muted">{amountInWords(totals.total)}</p>}

        <section className="avoid-break rule mt-6 border-t pt-4">
          <p className="font-semibold">Terms</p>
          <ol className="mt-1 list-decimal pl-5">
            <li>Quote PO number {po.number} on your invoice and delivery challan.</li>
            <li>Payment: {paymentTermsLabel(po.paymentTermsDays).toLowerCase()} from receipt of goods and a valid GST invoice.</li>
            {unpriced && <li>Fill in unit costs left blank and confirm before dispatch.</li>}
            <li>Goods are accepted subject to inspection; short or damaged supplies will be returned.</li>
          </ol>
          {po.notes && <p className="mt-3 whitespace-pre-line">{po.notes}</p>}
        </section>

      </DocumentSheet>
    </>
  );
}
