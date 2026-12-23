import { STOCK_BASIS } from "@bms-carvolf/core/features/reports/stock-basis";
import Link from "next/link";
import { Boxes, Clock, PackageCheck, Download, IndianRupee, ReceiptText, TriangleAlert, type LucideIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@bms-carvolf/ui/alert";
import { Button } from "@bms-carvolf/ui/button";
import { EmptyState } from "@/components/layout/empty-state";
import { StatCard } from "@/components/layout/stat-card";
import { Card, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { cn } from "@bms-carvolf/ui/utils";
import { formatDate, formatDateTime, formatDuration, formatINR, formatNumber } from "@bms-carvolf/utils/format";
import { PAYMENT_METHOD_OPTIONS } from "@bms-carvolf/core/features/payments/schemas";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { GSTR1_SECTIONS, sectionRows, type GstReport, type InvoiceRow, type TaxFigures } from "@bms-carvolf/core/features/reports/gstr1";
import type { LoadedReport } from "@bms-carvolf/core/features/reports/load";
import { IDLE_BUCKETS, SLOW_DAYS, TURNAROUND_BUCKETS } from "@bms-carvolf/core/features/reports/reports";

/*
 * On-screen reports: stat cards, then plain tables (rows already aggregated in SQL).
 * Money right-aligned in tabular figures; the print view renders the same data as a document.
 */

const inr = (paise: number) => formatINR(paise / 100);
const plural = (n: number, word: string) => `${formatNumber(n)} ${word}${n === 1 ? "" : "s"}`;
export const methodLabel = (m: string) => PAYMENT_METHOD_OPTIONS.find((o) => o.value === m)?.label ?? m;
/** Invoice rows the GST tables show on screen; the CSV has all of them. */
const REPORT_ROWS = 100;
const durationOrDash = (min: number | null) => (min === null ? "—" : formatDuration(min));

type Cell = React.ReactNode;
type Column = { label: string; numeric?: boolean; mono?: boolean };

function ReportTable({ title, label, columns, rows, footer, note }: { title: string; label: string; columns: Column[]; rows: Cell[][]; footer?: Cell[]; note?: string }) {
  const cls = (c: Column) => cn(c.numeric && "text-right tabular-nums whitespace-nowrap", c.mono && "font-mono whitespace-nowrap");
  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-3">
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <Table label={label}>
        <TableHeader>
          <TableRow>
            {columns.map((c) => (
              <TableHead key={c.label} className={c.numeric ? "text-right" : undefined}>
                {c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={i}>
              {r.map((cell, j) => (
                <TableCell key={j} className={cls(columns[j]!)}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
        {footer && (
          <TableFooter>
            <TableRow>
              {footer.map((cell, j) => (
                <TableCell key={j} className={cn(cls(columns[j]!), "font-medium")}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        )}
      </Table>
      {note && <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">{note}</p>}
    </Card>
  );
}

function Stats({ children }: { children: React.ReactNode }) {
  return <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">{children}</div>;
}

function Empty({ icon, title, description }: { icon: LucideIcon; title: string; description: string }) {
  return (
    <Card>
      <EmptyState icon={icon} title={title} description={description} />
    </Card>
  );
}

/** Query string for a GSTR-1 table download, or null without Reports · Export. */
type Downloads = { href: string; qs: string } | null;

export function ReportView({ report, links, downloads = null }: { report: LoadedReport; links: { jobs: boolean; parts: boolean }; downloads?: Downloads }) {
  switch (report.key) {
    case "sales": {
      const { totals: t, days } = report.data;
      return (
        <>
          <Stats>
            <StatCard label="Total Sales" value={inr(t.total)} hint={`${plural(t.invoices, "document")} issued`} />
            <StatCard label="Taxable Value" value={inr(t.taxable)} hint={`After ${inr(t.discount)} discount`} />
            <StatCard label="GST Charged" value={inr(t.tax)} hint={`${plural(t.taxInvoices, "tax invoice")}`} />
            <StatCard label="Services / Parts" value={`${inr(t.services)} / ${inr(t.parts)}`} hint={t.other ? `${inr(t.other)} other` : "Taxable value"} />
          </Stats>
          {days.length === 0 ? (
            <Empty icon={ReceiptText} title="No invoices issued in this period" description="Sales count tax invoices and payment memos by the date they were issued. Drafts and voided invoices are left out." />
          ) : (
            <ReportTable
              title="Sales by Day"
              label="Sales by day"
              columns={[{ label: "Date" }, { label: "Documents", numeric: true }, { label: "Services", numeric: true }, { label: "Parts", numeric: true }, { label: "Other", numeric: true }, { label: "Discount", numeric: true }, { label: "Taxable Value", numeric: true }, { label: "GST", numeric: true }, { label: "Total", numeric: true }]}
              rows={days.map((d) => [formatDate(d.date), formatNumber(d.invoices), inr(d.services), inr(d.parts), inr(d.other), inr(d.discount), inr(d.taxable), inr(d.tax), inr(d.total)])}
              footer={["Total", formatNumber(t.invoices), inr(t.services), inr(t.parts), inr(t.other), inr(t.discount), inr(t.taxable), inr(t.tax), inr(t.total)]}
              note={`Issued invoices by issue date: ${plural(t.taxInvoices, "tax invoice")} and ${plural(t.memos, "payment memo")}. Services include labour. Drafts and voided invoices are left out.`}
            />
          )}
        </>
      );
    }
    case "collections": {
      const { totals: t, byMethod, days } = report.data;
      const top = byMethod[0];
      return (
        <>
          <Stats>
            <StatCard label="Total Collected" value={inr(t.amount)} hint={plural(t.payments, "payment")} />
            <StatCard label="Average Payment" value={t.payments ? inr(Math.round(t.amount / t.payments)) : "—"} />
            <StatCard label="Top Method" value={top ? methodLabel(top.method) : "—"} hint={top ? inr(top.amount) : undefined} />
            <StatCard label="Days with Payments" value={formatNumber(days.length)} />
          </Stats>
          {byMethod.length === 0 ? (
            <Empty icon={IndianRupee} title="No payments received in this period" description="Collections count payments received. Bounced and refunded payments are left out." />
          ) : (
            <div className="grid gap-4 xl:grid-cols-2">
              <ReportTable
                title="By Payment Method"
                label="Collections by payment method"
                columns={[{ label: "Method" }, { label: "Payments", numeric: true }, { label: "Amount", numeric: true }]}
                rows={byMethod.map((m) => [methodLabel(m.method), formatNumber(m.payments), inr(m.amount)])}
                footer={["Total", formatNumber(t.payments), inr(t.amount)]}
              />
              <ReportTable
                title="By Day"
                label="Collections by day"
                columns={[{ label: "Date" }, { label: "Payments", numeric: true }, { label: "Amount", numeric: true }]}
                rows={days.map((d) => [formatDate(d.date), formatNumber(d.payments), inr(d.amount)])}
                note="Payments received, by the date received. Bounced and refunded payments are left out."
              />
            </div>
          )}
        </>
      );
    }
    case "gst":
      return <GstView report={report.data} downloads={downloads} />;
    case "stock": {
      const { totals: t, byCategory, rows, more, belowZero } = report.data;
      const belowZeroTable = belowZero.length ? (
        <ReportTable
          title="Below Zero"
          label="Parts below zero"
          columns={[{ label: "Part Number", mono: true }, { label: "Part" }, { label: "On Hand", numeric: true }]}
          rows={belowZero.map((p) => [
            links.parts ? (
              <Link key="pn" href={`/inventory/parts/${p.partId}`} {...NEW_TAB} className="text-primary hover:underline">
                {p.partNumber}
              </Link>
            ) : (
              p.partNumber
            ),
            p.name,
            <span key="qty" className="text-destructive">{formatQty(p.onHand, p.unit)}</span>,
          ])}
          note="Fitted on force-closed job cards before the stock arrived. Not in the stock value; receiving the goods brings them back to zero."
        />
      ) : null;
      return (
        <>
          <Stats>
            <StatCard label="Stock Value" value={inr(t.value)} hint={STOCK_BASIS.hint} />
            <StatCard label="Parts in Stock" value={formatNumber(t.parts)} />
            <StatCard label="Categories" value={formatNumber(byCategory.length)} />
            <StatCard label={STOCK_BASIS.without} value={formatNumber(t.uncosted)} hint={t.uncosted ? "Not in the stock value" : "Every part is costed"} />
          </Stats>
          {t.parts === 0 ? (
            <div className="flex flex-col gap-4">
              {belowZeroTable}
              <Empty icon={Boxes} title="No parts in stock" description="Stock value appears once parts are received through Part In or a stock entry." />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {belowZeroTable}
              <ReportTable
                title="By Category"
                label="Stock value by category"
                columns={[{ label: "Category" }, { label: "Parts", numeric: true }, { label: "Without Price", numeric: true }, { label: "Value", numeric: true }]}
                rows={byCategory.map((c) => [c.category, formatNumber(c.parts), formatNumber(c.uncosted), inr(c.value)])}
                footer={["Total", formatNumber(t.parts), formatNumber(t.uncosted), inr(t.value)]}
              />
              <ReportTable
                title="Parts by Value"
                label="Parts in stock by value"
                columns={[{ label: "Part Number", mono: true }, { label: "Part" }, { label: "Category" }, { label: "On Hand", numeric: true }, { label: STOCK_BASIS.column, numeric: true }, { label: "Value", numeric: true }]}
                rows={rows.map((p) => [
                  links.parts ? (
                    <Link key="pn" href={`/inventory/parts/${p.partId}`} {...NEW_TAB} className="text-primary hover:underline">
                      {p.partNumber}
                    </Link>
                  ) : (
                    p.partNumber
                  ),
                  p.name,
                  p.category,
                  formatQty(p.onHand, p.unit),
                  p.unitCost === null ? <span className="text-muted-foreground">Not set</span> : inr(p.unitCost),
                  p.value === null ? <span className="text-muted-foreground">—</span> : inr(p.value),
                ])}
                note={`${STOCK_BASIS.note}${more ? ` Showing the ${formatNumber(rows.length)} most valuable parts; Export CSV lists all ${formatNumber(t.parts)}.` : ""}`}
              />
            </div>
          )}
        </>
      );
    }
    case "slow-moving": {
      const { totals: t, stock, buckets, rows } = report.data;
      return (
        <>
          <Stats>
            <StatCard label="Value Tied Up" value={inr(t.value)} hint={t.uncosted ? `${STOCK_BASIS.hint}; ${formatNumber(t.uncosted)} without one` : STOCK_BASIS.hint} />
            <StatCard label="Slow-Moving Parts" value={formatNumber(t.parts)} hint={`of ${plural(stock.parts, "part")} in stock`} />
            <StatCard label="Share of Stock Value" value={stock.value > 0 ? `${Math.round((t.value / stock.value) * 100)}%` : "—"} hint={`of ${inr(stock.value)}`} />
            <StatCard label="Over 1 Year" value={formatNumber(buckets.more.parts)} hint={inr(buckets.more.value)} />
          </Stats>
          {t.parts === 0 ? (
            <Empty
              icon={PackageCheck}
              title="No slow-moving parts"
              description={`Parts appear here once they have been in stock for ${SLOW_DAYS} days without being fitted or sold, counted from when stock was first recorded.`}
            />
          ) : (
            <div className="flex flex-col gap-4">
              <ReportTable
                title="By Time Since Last Used"
                label="Slow-moving parts by time since last used"
                columns={[{ label: "Time" }, { label: "Parts", numeric: true }, { label: "Value", numeric: true }]}
                rows={IDLE_BUCKETS.map((b) => [b.label, formatNumber(buckets[b.key].parts), inr(buckets[b.key].value)])}
                footer={["Total", formatNumber(t.parts), inr(t.value)]}
              />
              <ReportTable
                title="Slow-Moving Parts"
                label="Slow-moving parts by value"
                columns={[{ label: "Part Number", mono: true }, { label: "Part" }, { label: "On Hand", numeric: true }, { label: "Last Used" }, { label: "Days", numeric: true }, { label: "Value", numeric: true }]}
                rows={rows.map((p) => [
                  links.parts ? (
                    <Link key="pn" href={`/inventory/parts/${p.partId}`} {...NEW_TAB} className="text-primary hover:underline">
                      {p.partNumber}
                    </Link>
                  ) : (
                    p.partNumber
                  ),
                  <span key="part">
                    {p.name}
                    <span className="block text-xs text-muted-foreground">{p.category}</span>
                  </span>,
                  formatQty(p.onHand, p.unit),
                  p.lastUsedAt ? (
                    formatDate(p.lastUsedAt)
                  ) : (
                    <span key="never">
                      Never
                      <span className="block text-xs text-muted-foreground">In stock since {formatDate(p.since)}</span>
                    </span>
                  ),
                  formatNumber(p.days),
                  p.value === null ? <span className="text-muted-foreground">—</span> : inr(p.value),
                ])}
                note={`In stock, and not fitted or sold for ${SLOW_DAYS} days or more.${rows.length < t.parts ? ` Showing the ${formatNumber(rows.length)} most valuable; Export CSV lists all ${formatNumber(t.parts)}.` : ""}`}
              />
            </div>
          )}
        </>
      );
    }
    case "turnaround": {
      const { totals: t, buckets, rows } = report.data;
      return (
        <>
          <Stats>
            <StatCard label="Vehicles Delivered" value={formatNumber(t.jobs)} />
            <StatCard label="Average Turnaround" value={durationOrDash(t.avgMinutes)} hint="Check-in to delivery" />
            <StatCard label="Median Turnaround" value={durationOrDash(t.medianMinutes)} hint="Half were faster" />
            <StatCard label="Over 7 Days" value={formatNumber(buckets.more)} hint={t.jobs ? `of ${formatNumber(t.jobs)} delivered` : undefined} />
          </Stats>
          {t.jobs === 0 ? (
            <Empty icon={Clock} title="No vehicles delivered in this period" description="Turnaround counts visits delivered in the period, from check-in to delivery." />
          ) : (
            <div className="grid gap-4 xl:grid-cols-3">
              <ReportTable
                title="By Time Taken"
                label="Deliveries by time taken"
                columns={[{ label: "Time Taken" }, { label: "Vehicles", numeric: true }]}
                rows={TURNAROUND_BUCKETS.map((b) => [b.label, formatNumber(buckets[b.key])])}
                footer={["Total", formatNumber(t.jobs)]}
              />
              <div className="xl:col-span-2">
                <ReportTable
                  title="Slowest Deliveries"
                  label="Slowest deliveries"
                  columns={[{ label: "Job ID", mono: true }, { label: "Vehicle" }, { label: "Customer" }, { label: "Checked In" }, { label: "Delivered" }, { label: "Time Taken", numeric: true }]}
                  rows={rows.map((j) => [
                    links.jobs ? (
                      <Link key="job" href={`/job-sheets?q=${encodeURIComponent(j.jobNumber)}`} {...NEW_TAB} className="text-primary hover:underline">
                        {j.jobNumber}
                      </Link>
                    ) : (
                      j.jobNumber
                    ),
                    <span key="v">
                      {j.vehicle} · <span className="font-mono">{j.registrationNo}</span>
                    </span>,
                    j.customer,
                    formatDateTime(j.checkedInAt),
                    formatDateTime(j.deliveredAt),
                    formatDuration(j.minutes),
                  ])}
                  note={rows.length < t.jobs ? `Showing the ${formatNumber(rows.length)} slowest of ${formatNumber(t.jobs)}; Export CSV lists all of them.` : undefined}
                />
              </div>
            </div>
          )}
        </>
      );
    }
  }
}

// ---------- GST (GSTR-1) ----------

const gstTax = (x: { cgst: number; sgst: number; igst: number }) => x.cgst + x.sgst + x.igst;
const taxCols: Column[] = [{ label: "Taxable Value", numeric: true }, { label: "IGST", numeric: true }, { label: "CGST", numeric: true }, { label: "SGST", numeric: true }];
const taxCells = (x: TaxFigures) => [inr(x.taxable), inr(x.igst), inr(x.cgst), inr(x.sgst)];
const sumTax = (rows: TaxFigures[]) => rows.reduce<TaxFigures>((t, x) => ({ taxable: t.taxable + x.taxable, cgst: t.cgst + x.cgst, sgst: t.sgst + x.sgst, igst: t.igst + x.igst }), { taxable: 0, cgst: 0, sgst: 0, igst: 0 });
const invoiceCount = (rows: InvoiceRow[]) => new Set(rows.map((x) => x.invoiceId)).size;
const notSet = <span className="text-muted-foreground">Not set</span>;

function InvoiceLink({ row }: { row: { invoiceId: string; number: string } }) {
  return (
    <Link href={`/invoices/${row.invoiceId}`} {...NEW_TAB} className="font-mono text-primary hover:underline">
      {row.number}
    </Link>
  );
}

function GstView({ report: r, downloads }: { report: GstReport; downloads: Downloads }) {
  const t = r.totals;
  const invoiceRows = (rows: InvoiceRow[], b2b: boolean) =>
    rows
      .slice(0, REPORT_ROWS)
      .map((x) => [
        <InvoiceLink key="n" row={x} />,
        formatDate(x.date),
        ...(b2b ? [<span key="g" className="font-mono">{x.gstin}</span>, x.customerName] : []),
        x.pos || notSet,
        ...(b2b ? [x.reverseCharge ? "Yes" : "No"] : []),
        inr(x.invoiceValue),
        formatRateBp(x.rate),
        ...taxCells(x),
      ]);
  const more = (rows: unknown[]) => (rows.length > REPORT_ROWS ? ` Showing the first ${formatNumber(REPORT_ROWS)} of ${formatNumber(rows.length)} rows; the CSV has all of them.` : "");
  const hsnTable = (title: string, rows: GstReport["hsnB2b"]) =>
    rows.length > 0 && (
      <ReportTable
        title={title}
        label={title}
        columns={[{ label: "HSN/SAC", mono: true }, { label: "UQC" }, { label: "Quantity", numeric: true }, { label: "Rate", numeric: true }, ...taxCols, { label: "Total Value", numeric: true }]}
        rows={rows.map((x) => [x.hsn || <span className="font-sans text-muted-foreground">Not set</span>, x.uqc, x.uqc === "NA" ? "—" : formatQty(x.quantity), formatRateBp(x.rate), ...taxCells(x), inr(x.total)])}
        footer={["Total", "", "", "", ...taxCells(sumTax(rows)), inr(rows.reduce((s, x) => s + x.total, 0))]}
      />
    );

  return (
    <>
      <Stats>
        <StatCard label="Taxable Value" value={inr(t.taxable)} hint={plural(t.invoices, "tax invoice")} />
        <StatCard label="IGST" value={inr(t.igst)} hint="Inter-state" />
        <StatCard label="CGST + SGST" value={inr(t.cgst + t.sgst)} hint="Intra-state" />
        <StatCard label="Total Tax" value={inr(gstTax(t))} hint={r.sellerGstins.length === 1 ? `GSTIN ${r.sellerGstins[0]}` : undefined} />
      </Stats>
      {t.invoices === 0 && r.docs.length === 0 ? (
        <Empty icon={ReceiptText} title="No tax invoices issued in this period" description="GSTR-1 counts issued tax invoices by issue date. Payment memos carry no GST." />
      ) : (
        <div className="flex flex-col gap-4">
          {r.issues.length > 0 && (
            <Alert>
              <TriangleAlert />
              <AlertTitle>Check before filing</AlertTitle>
              <AlertDescription>
                <ul className="mt-1 flex flex-col gap-1">
                  {r.issues.slice(0, 20).map((x, i) => (
                    <li key={i}>
                      {x.invoiceId && x.number && (
                        <>
                          <InvoiceLink row={{ invoiceId: x.invoiceId, number: x.number }} />:{" "}
                        </>
                      )}
                      {x.problem}
                    </li>
                  ))}
                  {r.issues.length > 20 && <li>{formatNumber(r.issues.length - 20)} more in the CSV.</li>}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          <ReportTable
            title="GSTR-1 Tables"
            label="GSTR-1 tables"
            columns={[{ label: "Table" }, { label: "Section" }, { label: "Rows", numeric: true }, ...(downloads ? [{ label: "CSV", numeric: true }] : [])]}
            rows={GSTR1_SECTIONS.map((s) => {
              const n = sectionRows(r, s.key);
              return [
                s.table,
                s.label,
                formatNumber(n),
                ...(downloads
                  ? [
                      n > 0 ? (
                        <Button key="d" variant="ghost" size="sm" asChild>
                          <a href={`${downloads.href}?${new URLSearchParams([...new URLSearchParams(downloads.qs), ["section", s.key]])}`} download aria-label={`Download table ${s.table} ${s.label} CSV`}>
                            <Download />
                            Download
                          </a>
                        </Button>
                      ) : (
                        <span key="d" className="text-muted-foreground">—</span>
                      ),
                    ]
                  : []),
              ];
            })}
            note="Each CSV uses the GST offline tool's columns, so it imports into that table as is. Credit and debit notes (9B) stay empty until credit notes are built."
          />
          {r.b2b.length > 0 && (
            <ReportTable
              title="4A · B2B Invoices"
              label="B2B invoices"
              columns={[{ label: "Invoice", mono: true }, { label: "Date" }, { label: "Buyer GSTIN", mono: true }, { label: "Buyer" }, { label: "Place of Supply" }, { label: "Reverse Charge" }, { label: "Invoice Value", numeric: true }, { label: "Rate", numeric: true }, ...taxCols]}
              rows={invoiceRows(r.b2b, true)}
              footer={[`${plural(invoiceCount(r.b2b), "invoice")}`, "", "", "", "", "", "", "", ...taxCells(sumTax(r.b2b))]}
              note={`Buyers who gave a GSTIN, one row per invoice and rate.${more(r.b2b)}`}
            />
          )}
          {r.b2cl.length > 0 && (
            <ReportTable
              title="5 · B2C Large Invoices"
              label="B2C large invoices"
              columns={[{ label: "Invoice", mono: true }, { label: "Date" }, { label: "Place of Supply" }, { label: "Invoice Value", numeric: true }, { label: "Rate", numeric: true }, ...taxCols]}
              rows={invoiceRows(r.b2cl, false)}
              footer={[`${plural(invoiceCount(r.b2cl), "invoice")}`, "", "", "", "", ...taxCells(sumTax(r.b2cl))]}
              note={`Inter-state invoices to buyers without a GSTIN, over ₹1,00,000.${more(r.b2cl)}`}
            />
          )}
          {r.b2cs.length > 0 && (
            <ReportTable
              title="7 · B2C Small"
              label="B2C small supplies by place of supply and rate"
              columns={[{ label: "Place of Supply" }, { label: "Rate", numeric: true }, ...taxCols]}
              rows={r.b2cs.map((x) => [x.pos || notSet, formatRateBp(x.rate), ...taxCells(x)])}
              footer={["Total", "", ...taxCells(sumTax(r.b2cs))]}
              note="All other sales to buyers without a GSTIN, added up by place of supply and rate."
            />
          )}
          <div className="grid gap-4 xl:grid-cols-2">
            <ReportTable
              title="By GST Rate"
              label="GST by rate"
              columns={[{ label: "Rate" }, ...taxCols]}
              rows={r.byRate.map((x) => [formatRateBp(x.rate), ...taxCells(x)])}
              footer={["Total", ...taxCells(t)]}
            />
            <ReportTable
              title="8 · Nil Rated"
              label="Nil rated supplies"
              columns={[{ label: "Supply" }, { label: "Amount", numeric: true }]}
              rows={r.nil.map((x) => [x.label, inr(x.amount)])}
              note="Invoice lines at 0% GST."
            />
          </div>
          {hsnTable("12 · HSN Summary (B2B)", r.hsnB2b)}
          {hsnTable("12 · HSN Summary (B2C)", r.hsnB2c)}
          {r.docs.length > 0 && (
            <ReportTable
              title="13 · Documents Issued"
              label="Documents issued"
              columns={[{ label: "Series", mono: true }, { label: "From", mono: true }, { label: "To", mono: true }, { label: "Total", numeric: true }, { label: "Cancelled", numeric: true }, { label: "Net Issued", numeric: true }]}
              rows={r.docs.map((x) => [x.prefix, x.from, x.to, formatNumber(x.total), formatNumber(x.cancelled), formatNumber(x.total - x.cancelled)])}
              note="Tax invoices numbered in the period. Voided invoices count as cancelled."
            />
          )}
        </div>
      )}
    </>
  );
}
