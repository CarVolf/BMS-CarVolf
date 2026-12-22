import type { ReactNode } from "react";
import type { DocumentIssuer } from "@bms-carvolf/core/lib/document-issuer";
import { getBrandAssets, getBrandingSettings } from "@bms-carvolf/core/features/platform/branding/queries";
import { Logo } from "@/components/brand/logo";
import { formatINR } from "@bms-carvolf/utils/format";
import { amountInWords } from "@bms-carvolf/core/lib/money";
import { formatMobile } from "@bms-carvolf/core/lib/validation";

/*
 * Shared A4 document layout for every printed document (invoice, estimate, job card,
 * inspection, receipt, PO, gate pass, RWR report), drawn after the CarVolf document design:
 * letterhead, a large title with the
 * SERVICE | REPAIR | MAINTENANCE | CARE line, outlined detail cards, a stroke-only table, a summary
 * card with the total in blue, Scan to Pay and signature, and the CarVolf footer.
 * Server components only. Always light, whatever the app theme; only the .cv-doc article prints.
 * Use: <DocumentStyles/> once per page, then <DocumentSheet> with the parts below.
 */

const C = {
  ink: "#202020",
  label: "#5C6B82",
  sub: "#435269",
  line: "#E6E6E6",
  blue: "#1C70D4",
  /** Table strokes: dark enough to show in print. */
  stroke: "#C9CED6",
  navy: "#081A3C",
  deep: "#0759BD",
  red: "#FE1423",
};

/**
 * Print only `selector`: everything else on the page is removed (display: none, so nothing
 * hidden still takes space and adds blank pages), and the containers around the document stop
 * clipping, scrolling or padding it. Without this the app layout's scroll box clipped the sheet
 * to a thin strip. Shared by the A4 documents, the gate pass and the vehicle sticker.
 */
export function printOnlyCss(selector: string): string {
  return `@media print {
  html, body { height: auto !important; min-height: 0 !important; overflow: visible !important; background: #fff !important; }
  body *:not(:has(${selector})):not(${selector}):not(${selector} *) { display: none !important; }
  body *:has(${selector}) { display: block !important; position: static !important; overflow: visible !important; height: auto !important; min-height: 0 !important; max-height: none !important; width: auto !important; min-width: 0 !important; max-width: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important; border-radius: 0 !important; background: transparent !important; box-shadow: none !important; transform: none !important; }
  ${selector} { position: static !important; margin: 0 !important; box-shadow: none !important; }
}`;
}

/*
 * A4 with no page margin: the 10mm margin is the sheet's own padding, so the browser has no room
 * to add its header and footer (date, title, address, page numbers) around the document.
 */
const DOCUMENT_CSS = `
@page { size: A4 portrait; margin: 0; }
${printOnlyCss(".cv-doc")}
@media print {
  /* clone: the 10mm padding repeats at the top and bottom of every printed page, not only the first and last. */
  /* A full page tall (a hair under 297mm so rounding never spills a blank page), so the footer sits at the bottom. */
  .cv-doc { width: 210mm !important; min-height: 296mm !important; padding: 10mm !important; border: 0 !important; border-radius: 0 !important; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
  .cv-doc .avoid-break { break-inside: avoid; }
}
.cv-doc { background: #fff; color: ${C.ink}; -webkit-print-color-adjust: exact; print-color-adjust: exact; font-size: 11px; line-height: 1.4; display: flex; flex-direction: column; gap: 16px; }
.cv-doc .muted { color: ${C.label}; }
/* Spacing between sections comes from the sheet's gap only, so documents stay on one A4 page. */
.cv-doc > * { margin-top: 0 !important; margin-bottom: 0 !important; }
.cv-doc > .cv-foot { margin-top: auto !important; }
.cv-doc .rule { border-color: ${C.line}; border-style: solid; }
.cv-doc .label { color: ${C.label}; font-size: 11px; font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; }
.cv-doc .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
/* Highlighted values: line amounts and the GSTIN. */
.cv-doc .amount { font-weight: 600; color: ${C.navy}; }
.cv-doc .blank { display: inline-block; min-width: 72px; border-bottom: 0.6px solid #999; height: 14px; }
/* Tables: strokes only (no fills, easy to print), 12px outer corners. */
.cv-doc table { width: 100%; border-collapse: separate; border-spacing: 0; border: 0.6px solid ${C.stroke}; border-radius: 12px; overflow: hidden; }
.cv-doc thead th { color: ${C.navy}; border-bottom: 0.6px solid ${C.stroke}; text-align: left; font-weight: 600; font-size: 11px; padding: 8px; white-space: nowrap; }
.cv-doc thead th.num { text-align: right; }
.cv-doc tbody td { padding: 8px; border-top: 0.6px solid ${C.stroke}; vertical-align: top; }
.cv-doc tbody tr:first-child td { border-top: 0; }
.cv-doc th:first-child, .cv-doc td:first-child { padding-left: 20px; }
.cv-doc th:last-child, .cv-doc td:last-child { padding-right: 20px; }
.cv-doc tfoot td { padding: 8px; border-top: 0.6px solid ${C.stroke}; font-weight: 600; }
`;

export function DocumentStyles() {
  return <style>{DOCUMENT_CSS}</style>;
}

/**
 * The A4 sheet (210 × 297 mm, 10 mm margins, on screen and in print). The CarVolf footer closes
 * every document at the bottom of the page: thank-you on the left, `signatures` on the right.
 */
export function DocumentSheet({
  children,
  label,
  footer = true,
  signatures,
}: {
  children: ReactNode;
  label: string;
  footer?: boolean;
  signatures?: ReactNode;
}) {
  return (
    // Focusable so keyboard users can scroll the A4 sheet on narrow screens.
    <div
      tabIndex={0}
      role="region"
      aria-label={`${label}, scrollable`}
      className="relative overflow-x-auto rounded-xl bg-muted p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <article
        aria-label={label}
        data-print-document
        className="cv-doc mx-auto box-border flex w-[210mm] min-h-[297mm] shrink-0 flex-col border border-border p-[10mm] shadow-sm"
        style={{ fontFamily: "var(--font-sj-pro), system-ui, sans-serif" }}
      >
        {children}
        {footer ? <DocumentFooter signatures={signatures} /> : signatures}
      </article>
    </div>
  );
}

export type { DocumentIssuer };

const Bar = ({ w = 1.5, h = 12 }: { w?: number; h?: number }) => (
  <span
    aria-hidden
    style={{
      width: w,
      height: h,
      background: C.red,
      display: "inline-block",
      flexShrink: 0,
    }}
  />
);

/**
 * Letterhead with the document title, tag line, number, date and status in the top right corner.
 * `tag` is the line under the title (default SERVICE | REPAIR | MAINTENANCE | CARE).
 */
export function DocumentHeader({
  issuer,
  title,
  number,
  meta,
  flag,
  tag = "SERVICE | REPAIR | MAINTENANCE | CARE",
}: {
  issuer: DocumentIssuer;
  title: string;
  /** Shown beside the title only when the document has no Service Details card (pass it to DocumentParties instead). */
  number?: string;
  meta?: { label: string; value: ReactNode }[];
  /** e.g. "Draft", "Cancelled", "Version 2". */
  flag?: string | null;
  tag?: string | null;
}) {
  const contacts = [
    issuer.phone ? formatMobile(issuer.phone) : null,
    issuer.email,
    issuer.website?.replace(/^https?:\/\//, ""),
  ].filter(Boolean) as string[];
  const big = title.toUpperCase();
  const size = big.length > 14 ? 18 : 22;
  return (
    <header className="flex flex-col gap-2.5">
      <div className="flex items-start gap-5">
        {issuer.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- uploaded garage icon from storage, printed as is
          <img src={issuer.logoUrl} alt={issuer.name} className="shrink-0 object-contain object-left-top" style={{ width: 160, maxHeight: 72 }} />
        ) : (
          <Logo variant="dark" className="h-[72px] w-auto shrink-0" />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span style={{ fontSize: 20, fontWeight: 600, lineHeight: "26px" }}>{issuer.name}</span>
              {issuer.branch && <span style={{ fontSize: 12, fontWeight: 500, color: C.sub }}>{issuer.branch}</span>}
              {issuer.address && <span style={{ fontSize: 11, color: C.sub }}>{issuer.address}</span>}
              {issuer.gstin && (
                <span style={{ fontSize: 11, fontWeight: 600, color: C.navy }}>
                  GSTIN <span className="font-mono">{issuer.gstin}</span>
                </span>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-end text-right" style={{ gap: 4 }}>
              <span style={{ fontSize: size, fontWeight: 700, lineHeight: 1, whiteSpace: "nowrap" }}>{big}</span>
              {tag && (
                <div className="flex items-center justify-end" style={{ gap: 6, fontSize: 8, fontWeight: 500, letterSpacing: "0.2em", lineHeight: "12px" }}>
                  {tag
                    .split("|")
                    .map((t) => t.trim())
                    .filter(Boolean)
                    .map((t, i) => (
                      <span key={t} className="flex items-center" style={{ gap: 6, whiteSpace: "nowrap" }}>
                        {i > 0 && <Bar w={1.5} h={10} />}
                        {t}
                      </span>
                    ))}
                </div>
              )}
              {number && (
                <span className="font-mono" style={{ fontSize: 13, fontWeight: 600, marginTop: 4 }}>
                  {number}
                </span>
              )}
              {flag && <span style={{ fontSize: 11, fontWeight: 600, color: "#B02E2A", background: "#FBEAE9", borderRadius: 6, padding: "2px 8px" }}>{flag}</span>}
              {meta && meta.length > 0 && (
                <dl className="grid grid-cols-[auto_auto] justify-end" style={{ columnGap: 12, rowGap: 2, fontSize: 11, marginTop: 2 }}>
                  {meta.map((m) => (
                    <div key={m.label} className="contents">
                      <dt style={{ color: C.label, textAlign: "right" }}>{m.label}</dt>
                      <dd style={{ fontWeight: 500 }}>{m.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </div>
          {/* The rule runs the full width, under the title too; contacts stay on one line. */}
          <div style={{ height: 8, display: "flex", alignItems: "center" }}>
            <div style={{ height: 0.6, width: "100%", background: C.line }} />
          </div>
          <div className="flex items-center" style={{ gap: 10, fontSize: 11, whiteSpace: "nowrap" }}>
            {contacts.map((c, i) => (
              <span key={c} className="flex items-center" style={{ gap: 10 }}>
                {i > 0 && <Bar />}
                {c}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div
        className="flex items-center"
        style={{
          gap: 12,
          padding: "3px 0",
          fontSize: 10,
          lineHeight: "14px",
        }}
      >
        {[
          "Genuine Parts",
          "Expert Technicians",
          "Quality Service",
          "Happy Customers",
        ].map((p) => (
          <span key={p} style={{ flex: 1 }}>
            {p}
          </span>
        ))}
        <div className="flex shrink-0 flex-col items-end" style={{ gap: 2 }}>
          <span
            style={{
              fontFamily: "Arial, Helvetica, sans-serif",
              fontWeight: 700,
              fontSize: 12,
              lineHeight: "14px",
              color: C.navy,
            }}
          >
            Drive Confident.
          </span>
          <span
            aria-hidden
            style={{ width: 52, height: 2, background: C.red }}
          />
        </div>
      </div>
    </header>
  );
}

/** An outlined detail card: title, then label/value rows (or free lines). */
export function DocumentCard({
  title,
  rows,
  lines,
  children,
  labelWidth = 120,
}: {
  title: string;
  rows?: { label: string; value: ReactNode }[];
  lines?: ReactNode[];
  children?: ReactNode;
  labelWidth?: number;
}) {
  return (
    <div
      className="avoid-break flex flex-col"
      style={{
        borderRadius: 14,
        border: `0.6px solid ${C.stroke}`,
        padding: "10px 12px",
        gap: 3,
      }}
    >
      <span
        style={{
          fontSize: 13,
          fontWeight: 500,
          lineHeight: "18px",
          marginBottom: 2,
        }}
      >
        {title}
      </span>
      {rows?.map((r) => (
        <div
          key={r.label}
          className="flex items-start"
          style={{ gap: 10, fontSize: 11, lineHeight: "16px" }}
        >
          <span style={{ width: labelWidth, flexShrink: 0, color: C.label }}>
            {r.label}
          </span>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
            {r.value ?? "—"}
          </span>
        </div>
      ))}
      {lines?.filter(Boolean).map((line, i) => (
        <p key={i} style={{ fontSize: 12, fontWeight: i === 0 ? 500 : 400 }}>
          {line}
        </p>
      ))}
      {children}
    </div>
  );
}

type Party = {
  label: string;
  lines?: ReactNode[];
  rows?: { label: string; value: ReactNode }[];
};

function PartyColumn({ p, labelWidth }: { p: Party; labelWidth: number }) {
  return (
    <div className="flex min-w-0 flex-col" style={{ gap: 6 }}>
      <span
        style={{
          fontSize: 14,
          fontWeight: 500,
          lineHeight: "20px",
          marginBottom: 2,
        }}
      >
        {p.label}
      </span>
      {p.rows?.map((r) => (
        <div
          key={r.label}
          className="flex items-start"
          style={{ gap: 10, fontSize: 12, lineHeight: "18px" }}
        >
          <span style={{ width: labelWidth, flexShrink: 0, color: C.label }}>
            {r.label}
          </span>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
            {r.value ?? "—"}
          </span>
        </div>
      ))}
      {p.lines?.filter(Boolean).map((line, i) => (
        <p key={i} style={{ fontSize: 11, fontWeight: i === 0 ? 500 : 400 }}>
          {line}
        </p>
      ))}
    </div>
  );
}

/**
 * One outlined card with the two parties side by side (customer / vehicle, supplier / deliver to),
 * and beside it a small Service Details card: the document's Job ID or number, and its dates.
 */
export function DocumentParties({
  left,
  right,
  details,
}: {
  left: Party;
  right: Party;
  details?: {
    title?: string;
    numberLabel?: string;
    number: string;
    meta: { label: string; value: ReactNode }[];
  };
}) {
  const card = {
    borderRadius: 14,
    border: `0.6px solid ${C.stroke}`,
    padding: "14px 16px",
  } as const;
  return (
    <section
      className="grid avoid-break"
      style={{
        gap: 10,
        gridTemplateColumns: details
          ? "minmax(0, 1fr) 244px"
          : "minmax(0, 1fr)",
      }}
    >
      <div
        className="grid"
        style={{
          ...card,
          gridTemplateColumns: "minmax(0, 0.85fr) minmax(0, 1.15fr)",
          columnGap: 12,
        }}
      >
        <PartyColumn p={left} labelWidth={60} />
        <div
          style={{
            borderLeft: `0.6px solid ${C.line}`,
            paddingLeft: 12,
            minWidth: 0,
          }}
        >
          <PartyColumn p={right} labelWidth={84} />
        </div>
      </div>
      {details && (
        <div style={card}>
          <PartyColumn
            p={{
              label: details.title ?? "Service Details",
              rows: [
                {
                  label: details.numberLabel ?? "Number",
                  value: <span className="font-mono">{details.number}</span>,
                },
                ...details.meta,
              ],
            }}
            labelWidth={72}
          />
        </div>
      )}
    </section>
  );
}

/** A section heading above a table ("Services", "Parts"), with an optional total on the right. */
export function DocumentSectionTitle({
  children,
  total,
}: {
  children: ReactNode;
  total?: string;
}) {
  return (
    <div
      className="flex items-center justify-between"
      style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}
    >
      <span>{children}</span>
      {total && <span className="num">{total}</span>}
    </div>
  );
}

export type DocumentTotalsInput = {
  subtotal: number;
  discount?: number;
  cgst: number;
  sgst: number;
  igst: number;
  roundOff: number;
  total: number;
};

type SummaryRow = {
  label: string;
  paise: number;
  total?: boolean;
  negative?: boolean;
};

/**
 * Notes and amount in words on the left; the summary card on the right with the total in
 * blue. `extra` rows (Paid, Balance Due) follow the total. Amounts in paise.
 */
export function DocumentTotals({
  totals,
  interState,
  withGst = true,
  totalLabel = "Total",
  extra,
  notes,
  words = true,
}: {
  totals: DocumentTotalsInput;
  interState: boolean;
  withGst?: boolean;
  totalLabel?: string;
  extra?: { label: string; paise: number; strong?: boolean }[];
  /** Left of the summary: terms, notes, instructions. */
  notes?: ReactNode;
  /** Show the total in words (off on the job card, which only carries an estimate). */
  words?: boolean;
}) {
  const rows: SummaryRow[] = [
    { label: "Subtotal", paise: totals.subtotal },
    ...(totals.discount
      ? [{ label: "Discount", paise: -totals.discount, negative: true }]
      : []),
    ...(withGst
      ? interState
        ? [{ label: "IGST", paise: totals.igst }]
        : [
            { label: "CGST", paise: totals.cgst },
            { label: "SGST", paise: totals.sgst },
          ]
      : []),
    ...(totals.roundOff !== 0
      ? [{ label: "Round Off", paise: totals.roundOff }]
      : []),
    { label: totalLabel, paise: totals.total, total: true },
  ];
  return (
    <section
      className="avoid-break grid items-start"
      style={{ gridTemplateColumns: "minmax(0, 1fr) 280px", gap: 10 }}
    >
      <div className="flex flex-col" style={{ gap: 10 }}>
        {notes && (
          <div
            className="flex flex-col"
            style={{
              borderRadius: 14,
              border: `0.6px solid ${C.stroke}`,
              padding: "10px 14px",
              gap: 6,
              fontSize: 11,
            }}
          >
            {notes}
          </div>
        )}
        {words && totals.total > 0 && (
          <div
            className="flex flex-col"
            style={{
              borderRadius: 14,
              border: `0.6px solid ${C.stroke}`,
              padding: "10px 14px",
              gap: 4,
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 500 }}>
              Amount in Words
            </span>
            <span style={{ fontSize: 11 }}>{amountInWords(totals.total)}</span>
          </div>
        )}
      </div>
      <div
        className="flex flex-col overflow-hidden"
        style={{
          borderRadius: 14,
          border: `0.6px solid ${C.stroke}`,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 500, padding: "8px 12px" }}>
          Summary
        </span>
        {[
          ...rows,
          ...(extra ?? []).map((e) => ({
            label: e.label,
            paise: e.paise,
            strongExtra: e.strong,
          })),
        ].map((r) => {
          const total = "total" in r && r.total;
          const strong = "strongExtra" in r && r.strongExtra;
          return (
            <div
              key={r.label}
              className="flex items-center justify-between"
              style={{
                minHeight: total ? 34 : 23,
                padding: "0 12px",
                background: total ? C.blue : "#fff",
                color: total ? "#fff" : C.ink,
                borderTop: `0.6px solid ${total ? C.blue : C.line}`,
                fontSize: total ? 14 : 11,
                fontWeight: total || strong ? 600 : 400,
              }}
            >
              <span>{r.label}</span>
              <span
                className="num"
                style={{
                  color:
                    !total && "negative" in r && r.negative
                      ? "#D62839"
                      : undefined,
                }}
              >
                {formatINR(r.paise / 100)}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Notes block for DocumentTotals `notes`: a heading and numbered or plain lines. */
export function DocumentNotes({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col" style={{ gap: 4 }}>
      <span style={{ fontSize: 14, fontWeight: 500 }}>{title}</span>
      <div className="whitespace-pre-line" style={{ fontSize: 12 }}>
        {children}
      </div>
    </div>
  );
}

function Sign({ label, org }: { label: string; org?: string }) {
  return (
    <div
      className="flex shrink-0 flex-col items-start"
      style={{ width: 170, gap: 4 }}
    >
      <div style={{ width: "100%", height: 20 }} />
      <div style={{ width: "100%", height: 1, background: C.deep }} />
      <span style={{ fontSize: 10, color: C.label }}>{label}</span>
      <span
        style={{ fontSize: 11, fontWeight: 600, color: C.navy, minHeight: 16 }}
      >
        {org ?? "\u00a0"}
      </span>
    </div>
  );
}

/** Scan to Pay (when given), then the signature lines. Pass to DocumentSheet `signatures`. */
export function DocumentSignatures({
  issuerName,
  customer = true,
  pay,
  signers,
}: {
  issuerName: string;
  /** Customer signature line beside the business one (default on; off for a purchase order). */
  customer?: boolean;
  pay?: ReactNode;
  /** Replace the default Customer and Authorized Signatory lines. */
  signers?: { label: string; name?: string | null }[];
}) {
  return (
    <div className="flex items-end" style={{ gap: 32 }}>
      {pay}
      {signers ? (
        signers.map((x) => (
          <Sign key={x.label} label={x.label} org={x.name ?? undefined} />
        ))
      ) : (
        <>
          {customer && <Sign label="Customer Signature" />}
          <Sign label="Authorized Signatory" org={issuerName} />
        </>
      )}
    </div>
  );
}

/** Scan to Pay block for DocumentSignatures `pay`. */
export function DocumentScanToPay({
  svg,
  amount,
  upiId,
}: {
  svg: string;
  amount: number;
  upiId: string;
}) {
  return (
    <div className="flex shrink-0 flex-col items-start" style={{ gap: 4 }}>
      <div
        className="[&>svg]:size-full"
        style={{ width: 80, height: 80 }}
        role="img"
        aria-label={`UPI QR code for ${formatINR(amount / 100)}`}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      <span style={{ fontSize: 11, fontWeight: 500, color: C.navy }}>
        Scan to Pay · {formatINR(amount / 100)}
      </span>
      <span className="font-mono" style={{ fontSize: 10, color: C.label }}>
        {upiId}
      </span>
    </div>
  );
}

/** CarVolf footer at the page bottom: thank-you and tagline on the left, signatures on the right. The promises strip sits in DocumentHeader. */
/**
 * "Powered by" + the CarVolf logo, under the thank-you on every document. Follows Console →
 * Branding: hidden when "Show on documents" is off, text only for the text variant, and the
 * Super Admin's brand logo when one is uploaded.
 */
async function PoweredBy() {
  const [seal, assets] = await Promise.all([getBrandingSettings(), getBrandAssets()]);
  if (!seal.showOnDocuments) return null;
  if (seal.variant === "text") return <span style={{ fontSize: 9, color: C.label }}>{seal.text}</span>;
  return (
    <div className="flex items-center" style={{ gap: 6 }}>
      <span style={{ fontSize: 9, color: C.label, whiteSpace: "nowrap" }}>Powered by</span>
      {/* eslint-disable-next-line @next/next/no-img-element -- brand logo, printed as is */}
      <img src={assets.brandLogoLight ?? "/brand/carvolf-logo.svg"} alt="CarVolf" style={{ height: 30, width: "auto", maxWidth: 90, objectFit: "contain" }} />
    </div>
  );
}

export function DocumentFooter({ signatures }: { signatures?: ReactNode }) {
  return (
    // At the bottom of the page: MORE THAN A GARAGE over the thank-you on the left, signatures bottom right.
    <footer
      className="cv-foot avoid-break flex items-end justify-between"
      style={{ gap: 32 }}
    >
      <div className="flex flex-col items-start" style={{ gap: 6 }}>
        <div className="flex flex-col items-start" style={{ gap: 4 }}>
          <span
            style={{ fontSize: 11, letterSpacing: "0.35em", color: C.deep }}
          >
            MORE THAN
          </span>
          <span style={{ fontSize: 12, letterSpacing: "0.35em" }}>
            A GARAGE
          </span>
          <span
            aria-hidden
            style={{ width: 52, height: 3, borderRadius: 6, background: C.red }}
          />
        </div>
        <div className="flex flex-col" style={{ gap: 2 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- print artwork, sized exactly */}
          <img
            src="/brand/thank-you-lettering.svg"
            alt="Thank you"
            style={{
              width: 110,
              height: 32,
              objectFit: "contain",
              objectPosition: "left center",
            }}
          />
          <span
            style={{
              fontSize: 10,
              letterSpacing: "4px",
              color: C.navy,
              whiteSpace: "nowrap",
            }}
          >
            FOR YOUR TRUST
          </span>
        </div>
        <PoweredBy />
      </div>
      {signatures}
    </footer>
  );
}
