import { customerRows, vehicleRows } from "@/components/documents/party-rows";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import {
  DocumentHeader,
  DocumentParties,
  DocumentSectionTitle,
  DocumentSheet,
  DocumentSignatures,
  DocumentStyles,
  DocumentTotals,
} from "@/components/documents/document";
import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/layout/print-button";

import { splitPoints } from "@bms-carvolf/core/features/job-sheets/photos";
import { inspectionResult, workOrderStatus } from "@bms-carvolf/core/config/status";
import { getJobSheetForPrint } from "@bms-carvolf/core/features/job-sheets/queries";
import { requestPoints } from "@bms-carvolf/core/features/job-sheets/requests";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatDateTime, formatINR } from "@bms-carvolf/utils/format";
import { documentTotals } from "@bms-carvolf/core/lib/money";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";

import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Print Job Card" };

export default async function PrintJobSheetPage({
  params,
}: PageProps<"/job-sheets/[id]/print">) {
  await requireModule("job_sheets");
  const { id } = await params;
  const data = await getJobSheetForPrint(id);
  if (!data) notFound();
  const photos = splitPoints(data.inspectionPoints);
  const { wo, job, letterhead: lh } = data;
  const priced = data.lines;
  const requests = requestPoints(job.complaint);
  const totals = documentTotals(
    priced.map((l) => ({
      quantity: toMilli(l.quantity) / 1000,
      unitPrice: l.unitPrice,
      discount: l.discount,
      taxRate: l.taxRate,
    })),
  );
  const issuerName = lh.issuer.legalName ?? lh.issuer.name;

  return (
    <>
      <DocumentStyles />
      <PageHeader
        back={`/job-sheets/${wo.id}`}
        title={`Print ${wo.number}`}
        description="A4 job card for the workshop."
        actions={
          <>
            <PrintButton label="Print Job Card" />
          </>
        }
      />
      <DocumentSheet
        label={`Job card ${wo.number}`}
        signatures={<DocumentSignatures issuerName={issuerName} />}
      >
        <DocumentHeader
          issuer={lh.issuer}
          title="Job Card"
          flag={
            wo.status === "rwr" || wo.status === "cancelled"
              ? workOrderStatus[wo.status].label
              : wo.reopenCount > 0
                ? `Reopened ${wo.reopenCount}×`
                : null
          }
        />

        <DocumentParties
          details={{
            title: "Service Details",
            numberLabel: "Job Card No.",
            number: wo.number,
            meta: [
              {
                label: "Advisor",
                value: job.advisor?.name ?? <span className="blank" />,
              },
              {
                label: "Engineer",
                value: data.engineer ?? <span className="blank" />,
              },
              { label: "Date & Time", value: formatDateTime(wo.createdAt) },
            ],
          }}
          left={{ label: "Customer Details", rows: customerRows(job.customer) }}
          right={{
            label: "Vehicle Details",
            rows: vehicleRows({
              ...job.vehicle,
              fuel: job.vehicle.fuelType,
              title: [job.vehicle.make, job.vehicle.model, job.vehicle.variant]
                .filter(Boolean)
                .join(" "),
              odometerKm: job.odometerIn,
            }),
          }}
        />

        {/* Service Request, then parts, then labour charges. Services print only when the card has some. */}
        <div className="flex flex-col" style={{ gap: 16 }}>
          <section className="avoid-break">
            <DocumentSectionTitle>Service Request</DocumentSectionTitle>
            <table>
              <thead>
                <tr>
                  <th style={{ width: 28 }}>#</th>
                  <th>Work Requested</th>
                  <th style={{ width: 64, textAlign: "center" }}>Done</th>
                </tr>
              </thead>
              <tbody>
                {requests.length ? (
                  requests.map((r, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td>{r}</td>
                      <td style={{ textAlign: "center" }}>
                        {/* An empty box the engineer ticks by hand. */}
                        <span aria-label="Not done yet" role="img" style={{ display: "inline-block", width: 14, height: 14, border: "1px solid #6B7280", borderRadius: 3, verticalAlign: "middle" }} />
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td>—</td>
                    <td className="muted">No work requested.</td>
                    <td />
                  </tr>
                )}
              </tbody>
            </table>
          </section>
          {priced.some((l) => l.kind === "service") && (
            <LineSection
              title="Services"
              lines={priced.filter((l) => l.kind === "service")}
              columns={["Service", "SAC"]}
              empty="No services."
            />
          )}
          <LineSection
            title="Parts"
            lines={priced.filter((l) => l.kind === "part")}
            columns={["Part", "HSN"]}
            empty="No parts."
            qty
          />
          <LineSection
            title="Service & Other Charges"
            lines={priced.filter((l) => l.kind === "labour" || l.kind === "other")}
            columns={["Charge", "SAC"]}
            empty="No service or other charges."
          />
          {photos.checks.length > 0 && (
            <section>
              <DocumentSectionTitle>Inspection</DocumentSectionTitle>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 28 }}>#</th>
                    <th>Part or Area</th>
                    <th>Condition</th>
                    <th>Note</th>
                    <th style={{ width: 72 }}>Photo</th>
                  </tr>
                </thead>
                <tbody>
                  {photos.checks.map((p, i) => (
                    <tr key={p.id}>
                      <td>{i + 1}</td>
                      <td>{p.title}</td>
                      <td>{inspectionResult[p.result].label}</td>
                      <td>{p.note ?? "—"}</td>
                      <td>
                        {p.photoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element -- stored photo, printed as is
                          <img src={p.photoUrl} alt={`Photo of ${p.title}`} style={{ width: 64, height: 48, objectFit: "cover", borderRadius: 4 }} />
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          {photos.before.length + photos.after.length > 0 && (
            <section>
              <DocumentSectionTitle>Condition Photos</DocumentSectionTitle>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {[...photos.before, ...photos.after].map((p) => (
                  <figure key={p.id} style={{ margin: 0, width: 128, breakInside: "avoid" }}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- stored photo, printed as is */}
                    {p.photoUrl && <img src={p.photoUrl} alt={p.title} style={{ width: 128, height: 96, objectFit: "cover", borderRadius: 4 }} />}
                    <figcaption style={{ fontSize: 10 }}>{p.title}</figcaption>
                  </figure>
                ))}
              </div>
            </section>
          )}
        </div>

        <DocumentTotals
          totals={{
            subtotal: totals.subtotal,
            discount: totals.discount,
            cgst: totals.cgst,
            sgst: totals.sgst,
            igst: totals.igst,
            roundOff: totals.roundOff,
            total: totals.total,
          }}
          interState={false}
          totalLabel="Estimated Total"
          words={false}
        />
      </DocumentSheet>
    </>
  );
}

type PrintLine =
  Awaited<ReturnType<typeof getJobSheetForPrint>> extends infer D
    ? D extends { lines: (infer L)[] }
      ? L
      : never
    : never;

/** One priced table on the job card: #, item, code, (qty), rate, GST, amount, with its subtotal. */
function LineSection({
  title,
  lines,
  columns,
  empty,
  qty = false,
}: {
  title: string;
  lines: PrintLine[];
  columns: [string, string | null];
  empty: string;
  qty?: boolean;
}) {
  const subtotal = lines.reduce((sum, l) => sum + l.taxableAmount, 0);
  if (lines.length === 0) {
    return (
      <section
        className="flex items-baseline justify-between"
        style={{ fontSize: 11 }}
      >
        <span style={{ fontSize: 13, fontWeight: 600 }}>{title}</span>
        <span className="muted">{empty}</span>
      </section>
    );
  }
  return (
    <section>
      <DocumentSectionTitle total={formatINR(subtotal / 100)}>
        {title}
      </DocumentSectionTitle>
      <table>
        <thead>
          <tr>
            <th style={{ width: 28 }}>#</th>
            <th>{columns[0]}</th>
            {columns[1] && <th>{columns[1]}</th>}
            {qty && <th className="num">Qty</th>}
            <th className="num">Rate</th>
            <th className="num">GST</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.id}>
              <td>{i + 1}</td>
              <td>
                <div>{l.description}</div>
                {l.partNumber && (
                  <div className="muted font-mono text-[11px]">
                    {l.partNumber}
                  </div>
                )}
              </td>
              {columns[1] && <td className="font-mono">{l.hsnSac ?? ""}</td>}
              {qty && <td className="num">{formatQty(l.quantity, l.unit)}</td>}
              <td className="num">{formatINR(l.unitPrice / 100)}</td>
              <td className="num">{formatRateBp(l.taxRate)}</td>
              <td className="num amount">{formatINR(l.taxableAmount / 100)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
