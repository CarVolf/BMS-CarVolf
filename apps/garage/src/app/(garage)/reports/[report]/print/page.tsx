import { STOCK_BASIS } from "@bms-carvolf/core/features/reports/stock-basis";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { DocumentHeader, DocumentSheet, DocumentStyles } from "@/components/documents/document";
import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/layout/print-button";
import { formatDate, formatDateTime, formatDuration, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { loadReport, REPORT_SCREEN_ROWS, reportSetup, type LoadedReport } from "@bms-carvolf/core/features/reports/load";
import { methodLabel } from "@/features/reports/report-view";
import { GSTR1_SECTIONS, sectionRows, type GstReport, type InvoiceRow, type TaxFigures } from "@bms-carvolf/core/features/reports/gstr1";
import { canReport, IDLE_BUCKETS, isReportKey, reportDef, reportHidden, SLOW_DAYS, TURNAROUND_BUCKETS } from "@bms-carvolf/core/features/reports/reports";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { letterhead } from "@bms-carvolf/core/server/documents/letterhead";
import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { requireModule } from "@bms-carvolf/core/server/auth/session";

export const metadata: Metadata = { title: "Print Report" };

type Props = {
  params: Promise<{ report: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const inr = (paise: number) => formatINR(paise / 100);
type Cell = React.ReactNode;

function Block({ title, head, rows, foot, numeric, note }: { title: string; head: string[]; rows: Cell[][]; foot?: Cell[]; numeric: number[]; note?: string }) {
  const cls = (j: number) => (numeric.includes(j) ? "num" : undefined);
  return (
    <section className="mt-6">
      <p className="label">{title}</p>
      <table className="mt-1">
        <thead>
          <tr>
            {head.map((h, j) => (
              <th key={h} className={cls(j)}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={head.length} className="muted">
                None in this period.
              </td>
            </tr>
          ) : (
            rows.map((r, i) => (
              <tr key={i} className="avoid-break">
                {r.map((c, j) => (
                  <td key={j} className={cls(j)}>
                    {c}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
        {foot && (
          <tfoot>
            <tr>
              {foot.map((c, j) => (
                <td key={j} className={cls(j)}>
                  <strong>{c}</strong>
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
      {note && <p className="mt-2 muted">{note}</p>}
    </section>
  );
}

function Summary({ items }: { items: [string, string][] }) {
  return (
    <section className="rule mt-6 grid grid-cols-4 gap-6 border-t pt-4">
      {items.map(([label, value]) => (
        <div key={label}>
          <p className="label">{label}</p>
          <p className="mt-1 text-[15px] font-semibold">{value}</p>
        </div>
      ))}
    </section>
  );
}

function Body({ report }: { report: LoadedReport }) {
  switch (report.key) {
    case "sales": {
      const { totals: t, days } = report.data;
      return (
        <>
          <Summary items={[["Total Sales", inr(t.total)], ["Taxable Value", inr(t.taxable)], ["GST Charged", inr(t.tax)], ["Documents", `${formatNumber(t.taxInvoices)} invoices · ${formatNumber(t.memos)} memos`]]} />
          <Block
            title="Sales by Day"
            head={["Date", "Docs", "Services", "Parts", "Other", "Discount", "Taxable", "GST", "Total"]}
            numeric={[1, 2, 3, 4, 5, 6, 7, 8]}
            rows={days.map((d) => [formatDate(d.date), formatNumber(d.invoices), inr(d.services), inr(d.parts), inr(d.other), inr(d.discount), inr(d.taxable), inr(d.tax), inr(d.total)])}
            foot={["Total", formatNumber(t.invoices), inr(t.services), inr(t.parts), inr(t.other), inr(t.discount), inr(t.taxable), inr(t.tax), inr(t.total)]}
            note="Issued invoices by issue date. Services include labour. Drafts and voided invoices are left out."
          />
        </>
      );
    }
    case "collections": {
      const { totals: t, byMethod, days } = report.data;
      return (
        <>
          <Summary items={[["Total Collected", inr(t.amount)], ["Payments", formatNumber(t.payments)], ["Average Payment", t.payments ? inr(Math.round(t.amount / t.payments)) : "—"], ["Top Method", byMethod[0] ? methodLabel(byMethod[0].method) : "—"]]} />
          <Block title="By Payment Method" head={["Method", "Payments", "Amount"]} numeric={[1, 2]} rows={byMethod.map((m) => [methodLabel(m.method), formatNumber(m.payments), inr(m.amount)])} foot={["Total", formatNumber(t.payments), inr(t.amount)]} />
          <Block title="By Day" head={["Date", "Payments", "Amount"]} numeric={[1, 2]} rows={days.map((d) => [formatDate(d.date), formatNumber(d.payments), inr(d.amount)])} note="Payments received, by the date received. Bounced and refunded payments are left out." />
        </>
      );
    }
    case "gst": {
      const r = report.data;
      const t = r.totals;
      const cells = (x: TaxFigures) => [inr(x.taxable), inr(x.igst), inr(x.cgst), inr(x.sgst)];
      const cols = ["Taxable", "IGST", "CGST", "SGST"];
      const inv = (rows: InvoiceRow[], b2b: boolean) => rows.map((x) => [x.number, formatDate(x.date), ...(b2b ? [x.gstin ?? "", x.customerName] : []), x.pos, inr(x.invoiceValue), formatRateBp(x.rate), ...cells(x)]);
      const hsn = (rows: GstReport["hsnB2b"]) => rows.map((x) => [x.hsn || "Not set", x.uqc, x.uqc === "NA" ? "—" : formatQty(x.quantity), formatRateBp(x.rate), ...cells(x)]);
      return (
        <>
          <Summary items={[["Seller GSTIN", r.sellerGstins.join(", ") || "Not set"], ["Taxable Value", inr(t.taxable)], ["IGST", inr(t.igst)], ["CGST + SGST", inr(t.cgst + t.sgst)]]} />
          {r.issues.length > 0 && <Block title="Check Before Filing" head={["Invoice", "Problem"]} numeric={[]} rows={r.issues.map((x) => [x.number ?? "", x.problem])} />}
          <Block title="GSTR-1 Tables" head={["Table", "Section", "Rows"]} numeric={[2]} rows={GSTR1_SECTIONS.map((s) => [s.table, s.label, formatNumber(sectionRows(r, s.key))])} />
          <Block title="4A · B2B Invoices" head={["Invoice", "Date", "GSTIN", "Buyer", "Place of Supply", "Value", "Rate", ...cols]} numeric={[5, 6, 7, 8, 9, 10]} rows={inv(r.b2b, true)} />
          <Block title="5 · B2C Large Invoices" head={["Invoice", "Date", "Place of Supply", "Value", "Rate", ...cols]} numeric={[3, 4, 5, 6, 7, 8]} rows={inv(r.b2cl, false)} />
          <Block title="7 · B2C Small" head={["Place of Supply", "Rate", ...cols]} numeric={[1, 2, 3, 4, 5]} rows={r.b2cs.map((x) => [x.pos || "Not set", formatRateBp(x.rate), ...cells(x)])} />
          <Block title="By GST Rate" head={["Rate", ...cols]} numeric={[1, 2, 3, 4]} rows={r.byRate.map((x) => [formatRateBp(x.rate), ...cells(x)])} foot={["Total", ...cells(t)]} />
          <Block title="8 · Nil Rated" head={["Supply", "Amount"]} numeric={[1]} rows={r.nil.map((x) => [x.label, inr(x.amount)])} />
          <Block title="12 · HSN Summary (B2B)" head={["HSN/SAC", "UQC", "Quantity", "Rate", ...cols]} numeric={[2, 3, 4, 5, 6, 7]} rows={hsn(r.hsnB2b)} />
          <Block title="12 · HSN Summary (B2C)" head={["HSN/SAC", "UQC", "Quantity", "Rate", ...cols]} numeric={[2, 3, 4, 5, 6, 7]} rows={hsn(r.hsnB2c)} />
          <Block
            title="13 · Documents Issued"
            head={["Series", "From", "To", "Total", "Cancelled"]}
            numeric={[3, 4]}
            rows={r.docs.map((x) => [x.prefix, x.from, x.to, formatNumber(x.total), formatNumber(x.cancelled)])}
            note="Issued tax invoices by issue date. Payment memos carry no GST. Credit and debit notes (9B) are not built yet."
          />
        </>
      );
    }
    case "stock": {
      const { totals: t, byCategory, rows, more, belowZero } = report.data;
      return (
        <>
          <Summary items={[["Stock Value", inr(t.value)], ["Parts in Stock", formatNumber(t.parts)], ["Categories", formatNumber(byCategory.length)], [STOCK_BASIS.without, formatNumber(t.uncosted)]]} />
          {belowZero.length > 0 && (
            <Block
              title="Below Zero"
              head={["Part Number", "Part", "On Hand"]}
              numeric={[2]}
              rows={belowZero.map((p) => [<span key="pn" className="font-mono">{p.partNumber}</span>, p.name, formatQty(p.onHand, p.unit)])}
              note="Fitted on force-closed job cards before the stock arrived. Not in the stock value."
            />
          )}
          <Block title="By Category" head={["Category", "Parts", "Without Price", "Value"]} numeric={[1, 2, 3]} rows={byCategory.map((c) => [c.category, formatNumber(c.parts), formatNumber(c.uncosted), inr(c.value)])} foot={["Total", formatNumber(t.parts), formatNumber(t.uncosted), inr(t.value)]} />
          <Block
            title="Parts by Value"
            head={["Part Number", "Part", "Category", "On Hand", STOCK_BASIS.column, "Value"]}
            numeric={[3, 4, 5]}
            rows={rows.map((p) => [<span key="pn" className="font-mono">{p.partNumber}</span>, p.name, p.category, formatQty(p.onHand, p.unit), p.unitCost === null ? "Not set" : inr(p.unitCost), p.value === null ? "—" : inr(p.value)])}
            note={`${STOCK_BASIS.note}${more ? ` The ${formatNumber(rows.length)} most valuable of ${formatNumber(t.parts)} parts; the CSV export lists all of them.` : ""}`}
          />
        </>
      );
    }
    case "slow-moving": {
      const { totals: t, stock, buckets, rows } = report.data;
      return (
        <>
          <Summary items={[["Value Tied Up", inr(t.value)], ["Slow-Moving Parts", `${formatNumber(t.parts)} of ${formatNumber(stock.parts)}`], ["All Stock", inr(stock.value)], ["Over 1 Year", formatNumber(buckets.more.parts)]]} />
          <Block title="By Time Since Last Used" head={["Time", "Parts", "Value"]} numeric={[1, 2]} rows={IDLE_BUCKETS.map((b) => [b.label, formatNumber(buckets[b.key].parts), inr(buckets[b.key].value)])} foot={["Total", formatNumber(t.parts), inr(t.value)]} />
          <Block
            title="Slow-Moving Parts"
            head={["Part Number", "Part", "On Hand", "Last Used", "Days", "Value"]}
            numeric={[2, 4, 5]}
            rows={rows.map((p) => [<span key="pn" className="font-mono">{p.partNumber}</span>, p.name, formatQty(p.onHand, p.unit), p.lastUsedAt ? formatDate(p.lastUsedAt) : `Never; in stock since ${formatDate(p.since)}`, formatNumber(p.days), p.value === null ? "—" : inr(p.value)])}
            note={`In stock, and not fitted or sold for ${SLOW_DAYS} days or more. ${STOCK_BASIS.hint}.${rows.length < t.parts ? ` The ${formatNumber(rows.length)} most valuable of ${formatNumber(t.parts)}; the CSV export lists all of them.` : ""}`}
          />
        </>
      );
    }
    case "turnaround": {
      const { totals: t, buckets, rows } = report.data;
      const d = (m: number | null) => (m === null ? "—" : formatDuration(m));
      return (
        <>
          <Summary items={[["Vehicles Delivered", formatNumber(t.jobs)], ["Average", d(t.avgMinutes)], ["Median", d(t.medianMinutes)], ["Over 7 Days", formatNumber(buckets.more)]]} />
          <Block title="By Time Taken" head={["Time Taken", "Vehicles"]} numeric={[1]} rows={TURNAROUND_BUCKETS.map((b) => [b.label, formatNumber(buckets[b.key])])} foot={["Total", formatNumber(t.jobs)]} />
          <Block
            title="Slowest Deliveries"
            head={["Job ID", "Vehicle", "Customer", "Checked In", "Delivered", "Time Taken"]}
            numeric={[5]}
            rows={rows.map((j) => [<span key="j" className="font-mono whitespace-nowrap">{j.jobNumber}</span>, <span key="v">{j.vehicle} · <span className="font-mono">{j.registrationNo}</span></span>, j.customer, formatDateTime(j.checkedInAt), formatDateTime(j.deliveredAt), formatDuration(j.minutes)])}
            note={rows.length < t.jobs ? `The ${formatNumber(rows.length)} slowest of ${formatNumber(t.jobs)}; the CSV export lists all of them.` : "Check-in to delivery."}
          />
        </>
      );
    }
  }
}

export default async function PrintReportPage({ params, searchParams }: Props) {
  const ctx = await requireModule("reports", "export");
  const { report } = await params;
  if (!isReportKey(report)) notFound();
  const def = reportDef(report);
  if (reportHidden(report, await getInventorySettings(ctx.garage.id))) notFound();
  if (!canReport(ctx.access, report, "export")) redirect(`/no-access?module=${def.source}`);
  await connection(); // periods are relative to today
  const s = reportSetup(await searchParams, ctx, report);
  const [loaded, lh] = await Promise.all([loadReport(report, s.scope, s.range, REPORT_SCREEN_ROWS), letterhead(ctx.garage.id, ctx.branch.id)]);
  const back = `/reports/${report}${s.qs ? `?${s.qs}` : ""}`;

  return (
    <>
      <DocumentStyles />
      <PageHeader back={back} title={`${def.label} Report`} description={`${s.branchName} · ${s.span}.`} actions={<PrintButton label="Print Report" />} />
      <DocumentSheet label={`${def.label} report`}>
        <DocumentHeader
          issuer={lh.issuer}
          title={`${def.label} Report`}
          number={def.periodic ? s.periodLabel : undefined}
          meta={[
            { label: "Branch", value: s.branchName },
            { label: def.periodic ? "Period" : "Stock", value: s.span },
            { label: "Generated", value: formatDateTime(new Date()) },
          ]}
        />
        <Body report={loaded} />
      </DocumentSheet>
    </>
  );
}
