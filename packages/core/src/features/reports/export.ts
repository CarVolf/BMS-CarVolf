import { STOCK_BASIS } from "./stock-basis";
import { paiseToCsv, toCsv } from "../../lib/csv";
import { PAYMENT_METHOD_OPTIONS } from "../payments/schemas";
import { formatRateBp } from "../settings/settings-schemas";
import { GSTR1_SECTIONS, sectionRows, type Gstr1Section, type GstReport, type TaxFigures } from "./gstr1";
import type { CollectionsReport, SalesReport, SlowReport, StockReport, TurnaroundReport } from "./queries";
import { IDLE_BUCKETS, TURNAROUND_BUCKETS } from "./reports";

/*
 * Report CSVs. Each file opens with a header block (garage, branch, period), then the report's
 * tables separated by blank lines. Money is rupees with two decimals and quantities stay
 * numeric strings, so spreadsheets read numbers; toCsv escapes text a spreadsheet would run.
 */

export type CsvHeader = { report: string; garage: string; branch: string; period: string; from?: string; to?: string; generated: string };

const head = (h: CsvHeader) =>
  toCsv(
    ["Report", h.report],
    [
      ["Garage", h.garage],
      ["Branch", h.branch],
      ["Period", h.period],
      ...(h.from ? [["From", h.from]] : []),
      ...(h.to ? [["To", h.to]] : []),
      ["Generated", h.generated],
    ],
  );
const join = (...blocks: string[]) => blocks.join("\r\n");
const rupees = paiseToCsv;
const methodLabel = (m: string) => PAYMENT_METHOD_OPTIONS.find((o) => o.value === m)?.label ?? m;
/** Minutes → hours with one decimal, for spreadsheets. */
const hours = (min: number | null) => (min === null ? "" : (min / 60).toFixed(1));

export function salesCsv(h: CsvHeader, r: SalesReport): string {
  const t = r.totals;
  return join(
    head(h),
    toCsv(
      ["Date", "Documents", "Services", "Parts", "Other", "Discount", "Taxable Value", "GST", "Total"],
      [
        ...r.days.map((d) => [d.date, d.invoices, rupees(d.services), rupees(d.parts), rupees(d.other), rupees(d.discount), rupees(d.taxable), rupees(d.tax), rupees(d.total)]),
        ["Total", t.invoices, rupees(t.services), rupees(t.parts), rupees(t.other), rupees(t.discount), rupees(t.taxable), rupees(t.tax), rupees(t.total)],
      ],
    ),
    toCsv(["Document Type", "Count"], [["Tax Invoices", t.taxInvoices], ["Payment Memos", t.memos]]),
  );
}

export function collectionsCsv(h: CsvHeader, r: CollectionsReport): string {
  return join(
    head(h),
    toCsv(["Payment Method", "Payments", "Amount"], [...r.byMethod.map((m) => [methodLabel(m.method), m.payments, rupees(m.amount)]), ["Total", r.totals.payments, rupees(r.totals.amount)]]),
    toCsv(["Date", "Payments", "Amount"], r.days.map((d) => [d.date, d.payments, rupees(d.amount)])),
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-10" → "10-Nov-2026", the date form the GST offline tool reads. */
export const gstDate = (d: string) => `${d.slice(8, 10)}-${MONTHS[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}`;
/** Basis points → the rate as a plain number: 1800 → "18", 250 → "2.5". */
const gstRate = (bp: number) => String(bp / 100);
const tax = (x: TaxFigures) => [rupees(x.taxable), rupees(x.cgst), rupees(x.sgst), rupees(x.igst), rupees(x.cgst + x.sgst + x.igst)];
const taxCols = ["Taxable Value", "CGST", "SGST", "IGST", "Total Tax"];

/**
 * One GSTR-1 table as a CSV with the GST offline tool's own column names, so it imports as is
 * (no header block). Cess and e-commerce columns are empty: garages charge no cess and don't
 * sell through an e-commerce operator.
 */
export function gstr1SectionCsv(r: GstReport, section: Gstr1Section): string {
  const hsn = (rows: GstReport["hsnB2b"]) =>
    toCsv(
      ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"],
      rows.map((x) => [x.hsn, "", x.uqc, x.quantity, rupees(x.total), gstRate(x.rate), rupees(x.taxable), rupees(x.igst), rupees(x.cgst), rupees(x.sgst), ""]),
    );
  switch (section) {
    case "b2b":
      return toCsv(
        ["GSTIN/UIN of Recipient", "Receiver Name", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"],
        r.b2b.map((x) => [x.gstin, x.customerName, x.number, gstDate(x.date), rupees(x.invoiceValue), x.pos, x.reverseCharge ? "Y" : "N", "", "Regular B2B", "", gstRate(x.rate), rupees(x.taxable), ""]),
      );
    case "b2cl":
      return toCsv(
        ["Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"],
        r.b2cl.map((x) => [x.number, gstDate(x.date), rupees(x.invoiceValue), x.pos, "", gstRate(x.rate), rupees(x.taxable), "", ""]),
      );
    case "b2cs":
      return toCsv(
        ["Type", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"],
        r.b2cs.map((x) => ["OE", x.pos, "", gstRate(x.rate), rupees(x.taxable), "", ""]),
      );
    case "exemp":
      return toCsv(
        ["Description", "Nil Rated Supplies", "Exempted(other than nil rated/non GST supply)", "Non-GST Supplies"],
        r.nil.map((x) => [x.label, rupees(x.amount), rupees(0), rupees(0)]),
      );
    case "hsnb2b":
      return hsn(r.hsnB2b);
    case "hsnb2c":
      return hsn(r.hsnB2c);
    case "docs":
      return toCsv(
        ["Nature of Document", "Sr. No. From", "Sr. No. To", "Total Number", "Cancelled"],
        r.docs.map((x) => ["Invoices for outward supply", x.from, x.to, x.total, x.cancelled]),
      );
  }
}

/** The whole GSTR-1 working in one file for the accountant: header block, then every table. */
export function gstCsv(h: CsvHeader, r: GstReport): string {
  const inv = (rows: GstReport["b2b"]) => rows.map((x) => [x.number, x.date, x.customerName, x.gstin ?? "", x.pos, x.reverseCharge ? "Y" : "N", rupees(x.invoiceValue), formatRateBp(x.rate), ...tax(x)]);
  const invCols = ["Invoice Number", "Invoice Date", "Customer", "GSTIN", "Place of Supply", "Reverse Charge", "Invoice Value", "GST Rate", ...taxCols];
  const hsnRows = (rows: GstReport["hsnB2b"]) => rows.map((x) => [x.hsn || "Not set", x.uqc, x.quantity, formatRateBp(x.rate), ...tax(x), rupees(x.total)]);
  const hsnCols = ["HSN/SAC", "UQC", "Quantity", "GST Rate", ...taxCols, "Total Value"];
  return join(
    head(h),
    toCsv(["Seller GSTIN", r.sellerGstins.join(" ") || "Not set"], []),
    toCsv(["GST Rate", ...taxCols], [...r.byRate.map((x) => [formatRateBp(x.rate), ...tax(x)]), ["Total", ...tax(r.totals)]]),
    toCsv(["Table", "Section", "Rows"], GSTR1_SECTIONS.map((s) => [s.table, s.label, sectionRows(r, s.key)])),
    toCsv(["4A B2B Invoices", ...invCols.slice(1)], inv(r.b2b)),
    toCsv(["5 B2C Large Invoices", ...invCols.slice(1)], inv(r.b2cl)),
    toCsv(["7 B2C Small: Place of Supply", "GST Rate", ...taxCols], r.b2cs.map((x) => [x.pos || "Not set", formatRateBp(x.rate), ...tax(x)])),
    toCsv(["8 Nil Rated", "Amount"], r.nil.map((x) => [x.label, rupees(x.amount)])),
    toCsv(["12 HSN Summary B2B", ...hsnCols.slice(1)], hsnRows(r.hsnB2b)),
    toCsv(["12 HSN Summary B2C", ...hsnCols.slice(1)], hsnRows(r.hsnB2c)),
    toCsv(["13 Documents: Series", "From", "To", "Total", "Cancelled"], r.docs.map((x) => [x.prefix, x.from, x.to, x.total, x.cancelled])),
    ...(r.issues.length ? [toCsv(["Needs Attention: Invoice", "Problem"], r.issues.map((x) => [x.number ?? "", x.problem]))] : []),
  );
}

export function stockCsv(h: CsvHeader, r: StockReport): string {
  return join(
    head(h),
    toCsv(["Category", "Parts", "Value", `Parts ${STOCK_BASIS.without}`], [...r.byCategory.map((c) => [c.category, c.parts, rupees(c.value), c.uncosted]), ["Total", r.totals.parts, rupees(r.totals.value), r.totals.uncosted]]),
    toCsv(
      ["Part Number", "Part", "Category", "Unit", "On Hand", STOCK_BASIS.column, "Value"],
      r.rows.map((p) => [p.partNumber, p.name, p.category, p.unit, p.onHand, p.unitCost === null ? "" : rupees(p.unitCost), p.value === null ? "" : rupees(p.value)]),
    ),
  );
}

export function slowMovingCsv(h: CsvHeader, r: SlowReport, fmt: (d: Date) => string): string {
  return join(
    head(h),
    toCsv(["Time Since Last Used", "Parts", "Value"], [...IDLE_BUCKETS.map((b) => [b.label, r.buckets[b.key].parts, rupees(r.buckets[b.key].value)]), ["Total", r.totals.parts, rupees(r.totals.value)]]),
    toCsv(
      ["Part Number", "Part", "Category", "Unit", "On Hand", "Last Used", "In Stock Since", "Days", "Value"],
      r.rows.map((p) => [p.partNumber, p.name, p.category, p.unit, p.onHand, p.lastUsedAt ? fmt(p.lastUsedAt) : "Never", fmt(p.since), p.days, p.value === null ? "" : rupees(p.value)]),
    ),
  );
}

export function turnaroundCsv(h: CsvHeader, r: TurnaroundReport, fmt: (d: Date) => string): string {
  return join(
    head(h),
    toCsv(
      ["Metric", "Value"],
      [
        ["Vehicles Delivered", r.totals.jobs],
        ["Average Hours", hours(r.totals.avgMinutes)],
        ["Median Hours", hours(r.totals.medianMinutes)],
        ...TURNAROUND_BUCKETS.map((b) => [b.label, r.buckets[b.key]]),
      ],
    ),
    toCsv(
      ["Job ID", "Registration", "Vehicle", "Customer", "Checked In", "Delivered", "Hours"],
      r.rows.map((j) => [j.jobNumber, j.registrationNo, j.vehicle, j.customer, fmt(j.checkedInAt), fmt(j.deliveredAt), hours(j.minutes)]),
    ),
  );
}
