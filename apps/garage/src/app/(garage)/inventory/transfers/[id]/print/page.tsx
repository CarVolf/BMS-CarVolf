import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocumentHeader, DocumentParties, DocumentSheet, DocumentSignatures, DocumentStyles } from "@/components/documents/document";
import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/layout/print-button";
import { getTransfer } from "@bms-carvolf/core/features/inventory/transfers/queries";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { requireModule } from "@bms-carvolf/core/server/auth/session";
import { letterhead } from "@bms-carvolf/core/server/documents/letterhead";
import { formatDate } from "@bms-carvolf/utils/format";

export const metadata: Metadata = { title: "Print Delivery Challan" };

export default async function PrintTransferPage({ params }: PageProps<"/inventory/transfers/[id]/print">) {
  const ctx = await requireModule("inventory");
  const { id } = await params;
  const data = await getTransfer(id);
  if (!data) notFound();
  const { transfer: t, from, to, lines } = data;
  const [source, target] = await Promise.all([letterhead(ctx.garage.id, from.id), letterhead(ctx.garage.id, to.id)]);
  const party = (name: string, issuer: typeof source.issuer) => [
    `${issuer.name} · ${name}`,
    issuer.address,
    issuer.gstin ? (
      <>
        GSTIN <span className="font-mono">{issuer.gstin}</span>
      </>
    ) : null,
  ];
  return (
    <>
      <DocumentStyles />
      <PageHeader back={`/inventory/transfers/${t.id}`} title={`Print ${t.number}`} description="A4. Send one copy with the goods." actions={<PrintButton label="Print Challan" />} />
      <DocumentSheet label={`Delivery challan ${t.number}`} signatures={<DocumentSignatures issuerName={source.issuer.legalName ?? source.issuer.name} customer={false} />}>
        <DocumentHeader issuer={source.issuer} title="Delivery Challan" flag={t.status === "draft" ? "Draft" : t.status === "cancelled" ? "Cancelled" : null} />
        <DocumentParties
          details={{ title: "Transfer Details", numberLabel: "Challan No.", number: t.number, meta: [{ label: "Date", value: formatDate(t.sentAt ?? t.createdAt) }, { label: "Purpose", value: "Branch transfer, not a sale" }] }}
          left={{ label: "From", lines: party(from.name, source.issuer) }}
          right={{ label: "To", lines: party(to.name, target.issuer) }}
        />
        <table className="mt-6">
          <thead>
            <tr>
              <th style={{ width: 28 }}>#</th>
              <th>Item</th>
              <th>HSN</th>
              <th className="num">Quantity</th>
              <th className="num">Received</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.id} className="avoid-break">
                <td>{i + 1}</td>
                <td>
                  <div>{l.name}</div>
                  <div className="muted font-mono text-[11px]">{l.partNumber}</div>
                </td>
                <td className="font-mono">{l.hsnCode ?? ""}</td>
                <td className="num">{formatQty(l.quantity, l.unit)}</td>
                <td className="num">
                  <span className="blank" aria-label="To be filled when received" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {t.note && <p className="mt-4 whitespace-pre-line">{t.note}</p>}
        <p className="mt-6 muted">Received by (name, date and signature):</p>
      </DocumentSheet>
    </>
  );
}
