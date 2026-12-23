import { formatDocumentNumber, sequencePeriod, type NumberPrefixes, type SequenceKind } from "../../lib/numbering";

/* Pure helpers for Settings → Numbering (Super Admin only). */

export const NUMBERING_SERIES: { kind: SequenceKind; label: string }[] = [
  { kind: "job", label: "Job ID" },
  { kind: "inspection", label: "Inspection" },
  { kind: "estimate", label: "Estimate" },
  { kind: "work_order", label: "Job Card" },
  { kind: "invoice", label: "Tax Invoice" },
  { kind: "payment_memo", label: "Payment Memo" },
  { kind: "receipt", label: "Receipt" },
  { kind: "gate_pass", label: "Gate Pass" },
  { kind: "purchase_order", label: "Purchase Order" },
  { kind: "stock_count", label: "Stock Count" },
  { kind: "supplier_return", label: "Supplier Return" },
  { kind: "supplier_bill", label: "Supplier Bill" },
  { kind: "supplier_payment", label: "Supplier Payment" },
  { kind: "stock_transfer", label: "Branch Transfer" },
  { kind: "customer", label: "Customer Code" },
  { kind: "employee", label: "Employee Code" },
];

export type NumberingRow = { kind: SequenceKind; label: string; period: string; prefix: string | null; next: number; nextNumber: string; example: string };

/** Pure: next numbers for each series from the stored counters. */
export function numberingRows(garageCode: string, counters: { kind: string; period: string; nextValue: number }[], now = new Date(), prefixes?: NumberPrefixes): NumberingRow[] {
  return NUMBERING_SERIES.map(({ kind, label }) => {
    const period = sequencePeriod(kind, now);
    const next = counters.find((c) => c.kind === kind && c.period === period)?.nextValue ?? 1;
    return {
      kind,
      label,
      period,
      prefix: kind === "job" ? null : (prefixes?.[kind] ?? formatDocumentNumber(kind, 1, { garageCode }).split("-")[0]!),
      next,
      nextNumber: formatDocumentNumber(kind, next, { garageCode, prefixes }),
      example: formatDocumentNumber(kind, 1, { garageCode, prefixes }),
    };
  });
}
