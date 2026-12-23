import { customerRows, vehicleRows } from "@/components/documents/party-rows";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { DocumentHeader, DocumentParties, DocumentSheet, DocumentSignatures, DocumentStyles, DocumentTotals } from "@/components/documents/document";
import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/layout/print-button";

import { estimatePrintContext, getEstimate, type EstimateLineRow } from "@bms-carvolf/core/features/estimates/queries";
import { CHARGE_KIND_LABELS, displayStatus, estimateLabel, isInterState, lineGross, savedTotals } from "@bms-carvolf/core/features/estimates/schemas";
import { bodyWork } from "@bms-carvolf/core/config/body-panels";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatDate, formatDuration, formatINR } from "@bms-carvolf/utils/format";
import { formatQty } from "@bms-carvolf/core/lib/quantity";

import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Print Estimate" };

type Props = { params: Promise<{ id: string }> };

function Section({ title, lines, withGst, detail }: { title: string; lines: EstimateLineRow[]; withGst: boolean; detail: "qty" | "time" | "type" }) {
  if (lines.length === 0) return null;
  return (
    <section className="avoid-break mt-6">
      <p className="label">{title}</p>
      <table className="mt-1">
        <thead>
          <tr>
            <th style={{ width: 28 }}>#</th>
            <th>Description</th>
            <th>{detail === "qty" ? "HSN" : "SAC"}</th>
            <th className="num">{detail === "qty" ? "Qty" : detail === "time" ? "Time" : "Type"}</th>
            <th className="num">Price</th>
            {withGst && <th className="num">GST</th>}
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.id}>
              <td>{i + 1}</td>
              <td>
                <div>{l.description}</div>
                {bodyWork(l) && <div className="muted">{bodyWork(l)}</div>}
                {l.partNumber && <div className="muted font-mono text-[11px]">{l.partNumber}</div>}
              </td>
              <td className="font-mono">{l.hsnSac ?? ""}</td>
              <td className="num">
                {detail === "qty" ? formatQty(l.quantity, l.unit) : detail === "time" ? (l.minutes ? formatDuration(l.minutes) : "") : CHARGE_KIND_LABELS[l.kind as "labour" | "other"]}
              </td>
              <td className="num">{formatINR(l.unitPrice / 100)}</td>
              {withGst && <td className="num">{formatRateBp(l.taxRate)}</td>}
              <td className="num amount">{formatINR(lineGross(l) / 100)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default async function PrintEstimatePage({ params }: Props) {
  await requireModule("estimates");
  const { id } = await params;
  await connection(); // the "Expired" flag depends on today
  const data = await getEstimate(id);
  if (!data) notFound();
  const { estimate: e, job, lines } = data;
  const { issuer, settings } = await estimatePrintContext(job.branchId);
  const terms = settings.estimateTerms;
  const issuerGstin = issuer.gstin;
  const interState = isInterState(job.customer.gstin, issuerGstin);
  const totals = savedTotals(lines, interState);
  const status = displayStatus(e, new Date());
  const label = estimateLabel(e.number, e.version);
  const flag = !e.isCurrent ? `Superseded (version ${e.version})` : status === "draft" ? "Draft" : status === "expired" ? "Expired" : status === "rejected" ? "Rejected" : e.version > 1 ? `Version ${e.version}` : null;
  const services = lines.filter((l) => l.kind === "service");
  const parts = lines.filter((l) => l.kind === "part");
  const charges = lines.filter((l) => l.kind === "labour" || l.kind === "other");

  return (
    <>
      <DocumentStyles />
      <PageHeader back={`/estimates/${e.id}`}
        title={`Print ${label}`}
        description="A4. Print or save as PDF."
        actions={
          <>
            <PrintButton label="Print Estimate" />
          </>
        }
      />
      <DocumentSheet label={`Estimate ${label}`} signatures={<DocumentSignatures issuerName={issuer.legalName ?? issuer.name} />}>
        <DocumentHeader
          issuer={issuer}
          title="Estimate"
          flag={flag}
        />
        <DocumentParties
          details={{ title: "Service Details", numberLabel: "Estimate No.", number: label, meta: [
            { label: "Job ID", value: <span className="font-mono">{job.jobNumber}</span> },
            { label: "Date", value: formatDate(e.sentAt ?? e.createdAt) },
            ...(e.validUntil ? [{ label: "Valid Until", value: formatDate(e.validUntil) }] : []),
          ] }}
          left={{ label: "Customer Details", rows: customerRows(job.customer) }}
          right={{
            label: "Vehicle Details",
            rows: vehicleRows({ ...job.vehicle, fuel: job.vehicle.fuelType, title: [job.vehicle.make, job.vehicle.model, job.vehicle.variant].filter(Boolean).join(" "), odometerKm: job.odometerIn }),
          }}
        />
        {job.complaint && (
          <p className="mt-4">
            <span className="muted">Complaint: </span>
            {job.complaint}
          </p>
        )}

        <Section title="Services" lines={services} withGst={e.withGst} detail="time" />
        <Section title="Parts" lines={parts} withGst={e.withGst} detail="qty" />
        <Section title="Service & Other Charges" lines={charges} withGst={e.withGst} detail="type" />

        <DocumentTotals totals={totals} interState={interState} withGst={e.withGst} totalLabel="Grand Total" />

        <section className="avoid-break rule mt-6 border-t pt-4">
          <p className="font-semibold">Terms</p>
          <ol className="mt-1 list-decimal pl-5">
            {e.validUntil ? <li>This estimate is valid until {formatDate(e.validUntil)}.</li> : <li>Validity starts when the estimate is sent.</li>}
            <li>Prices are estimates; additional work found during the repair is quoted separately before it is done.</li>
            {!e.withGst && <li>Prices are shown without GST.</li>}
          </ol>
          {terms && <p className="mt-2 whitespace-pre-line">{terms}</p>}
          {e.notes && (
            <>
              <p className="mt-3 font-semibold">Notes</p>
              <p className="whitespace-pre-line">{e.notes}</p>
            </>
          )}
        </section>

      </DocumentSheet>
    </>
  );
}
