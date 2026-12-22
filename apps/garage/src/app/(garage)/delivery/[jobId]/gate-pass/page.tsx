import { Logo } from "@/components/brand/logo";
import { printOnlyCss } from "@/components/documents/document";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/layout/print-button";

import { gateScanPath } from "@bms-carvolf/core/features/delivery/otp";
import { getGatePassForPrint } from "@bms-carvolf/core/features/delivery/queries";
import { ID_PROOF_LABELS, RELATION_LABELS } from "@bms-carvolf/core/features/delivery/schemas";
import { qrSvg } from "@bms-carvolf/core/features/vehicles/qr";
import { garageAppUrl } from "@bms-carvolf/core/env";
import { formatDateTime, formatKm } from "@bms-carvolf/utils/format";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Print Gate Pass" };

// A 4 × 2 in landscape label (thermal label printers), black on white. Only the pass prints.
const PRINT_CSS = `
@page { size: 4in 2in; margin: 0; }
${printOnlyCss("#gate-pass")}
@media print {
  #gate-pass { border: 0 !important; border-radius: 0 !important; }
}
#gate-pass { width: 4in; height: 2in; box-sizing: border-box; padding: 0.1in; overflow: hidden; background: #fff; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; font-size: 8px; line-height: 1.3; display: grid; grid-template-columns: 1.55in minmax(0, 1fr); column-gap: 0.1in; }
#gate-pass .muted { color: #444; }
#gate-pass .label { color: #444; font-size: 6.5px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
#gate-pass .rule { border-top: 0.6px solid #000; }
#gate-pass .ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`

export default async function GatePassPrintPage({ params }: PageProps<"/delivery/[jobId]/gate-pass">) {
  const ctx = await requireModule("delivery");
  const { jobId } = await params;
  const data = await getGatePassForPrint(ctx, jobId);
  if (!data) notFound();
  const { pass, job, letterhead: lh } = data;
  const url = new URL(gateScanPath(data.scanToken), garageAppUrl()).toString();
  const svg = await qrSvg(url);
  const { phone } = lh.issuer;

  const rows: [string, React.ReactNode][] = [
    ["Receiver", `${pass.receiverName} · ${RELATION_LABELS[pass.relation]}`],
    ["Mobile", formatMobile(pass.receiverPhone)],
    ["ID", <>{pass.idProofType ? ID_PROOF_LABELS[pass.idProofType] : "Not recorded"}{pass.idProofType && pass.idProofLast4 ? <> ending <span className="font-mono">{pass.idProofLast4}</span></> : null}</>],
    ["Odometer", pass.odometerOut != null ? formatKm(pass.odometerOut) : "—"],
    ...(pass.remarks ? ([["Note", pass.remarks]] as [string, React.ReactNode][]) : []),
  ];

  return (
    <>
      <style>{PRINT_CSS}</style>
      <PageHeader back={`/delivery/${job.id}`}
        title={`Print ${pass.number}`}
        description="4 × 2 in label. Print at 100% scale, no margins."
        actions={
          <>
            <PrintButton label="Print Gate Pass" />
          </>
        }
      />
      {pass.verifiedAt && (
        <p className="mb-3 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          This pass was used at the gate on {formatDateTime(pass.verifiedAt)}. A reprint can&apos;t release the vehicle again.
        </p>
      )}
      <div tabIndex={0} role="region" aria-label={`Gate pass ${pass.number}, scrollable`} className="relative overflow-x-auto rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <article id="gate-pass" data-print-document aria-label={`Gate pass ${pass.number}`} className="shrink-0 rounded-md border border-border">
          {/* Left: the QR security scans. Server-generated SVG from the qrcode library; encodes only the gate URL. */}
          <div className="flex flex-col items-center justify-center">
            <div className="size-[1.45in] [&>svg]:size-full" role="img" aria-label="QR code to verify this pass at the gate" dangerouslySetInnerHTML={{ __html: svg }} />
            <p className="label mt-[2px] text-center">Scan at the gate</p>
          </div>

          {/* Right: what security checks against the vehicle and the receiver. */}
          <div className="flex min-w-0 flex-col">
            <header className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-[5px]">
                {/* The garage's logo as on its other documents; CarVolf's when it has none. */}
                {lh.issuer.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- printed as is, like the document letterhead
                  <img src={lh.issuer.logoUrl} alt={lh.issuer.name} className="h-[0.22in] w-auto max-w-[0.9in] shrink-0 object-contain" />
                ) : (
                  <Logo variant="dark" className="h-[0.18in] w-auto shrink-0" />
                )}
                <p className="text-[11px] leading-none font-bold tracking-wide">GATE PASS</p>
              </div>
              <p className="font-mono text-[9px] font-semibold">{pass.number}</p>
            </header>
            <p className="muted ellipsis mt-[1px]">
              {lh.issuer.name}
              {lh.branchName ? ` · ${lh.branchName}` : ""}
              {phone ? ` · ${formatMobile(phone)}` : ""}
            </p>

            <div className="rule mt-[3px] pt-[3px]">
              <p className="font-mono text-[16px] leading-none font-bold tracking-wide">{job.vehicle.registrationNo}</p>
              <p className="ellipsis mt-[2px]">{[job.vehicle.make, job.vehicle.model, job.vehicle.variant].filter(Boolean).join(" ") || "—"}</p>
            </div>

            <dl className="rule mt-[3px] grid grid-cols-[auto_minmax(0,1fr)] gap-x-[6px] pt-[3px]">
              {rows.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="muted">{label}</dt>
                  <dd className="ellipsis font-medium">{value}</dd>
                </div>
              ))}
            </dl>

            <p className="muted ellipsis mt-auto">
              Job ID <span className="font-mono">{job.jobNumber}</span> · Issued {formatDateTime(pass.createdAt)}
            </p>
          </div>
        </article>
      </div>
    </>
  );
}
