/**
 * Document number formats (docs/architecture/data-model.md §5). Pure; allocation of the
 * counter itself happens in src/server/db/sequence.ts inside the business transaction.
 */

export type SequenceKind =
  | "job"
  | "inspection"
  | "estimate"
  | "work_order"
  | "invoice"
  | "payment_memo"
  | "receipt"
  | "gate_pass"
  | "purchase_order"
  | "stock_count"
  | "supplier_return"
  | "supplier_bill"
  | "supplier_payment"
  | "claim"
  | "stock_transfer"
  | "customer"
  | "employee";

/** Indian financial year (April–March) for a date, e.g. 13 Nov 2026 → "2026-27". */
export function financialYear(date: Date): string {
  const y = date.getFullYear();
  const start = date.getMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/**
 * Which counter period a document uses. Every series is now one running count per garage
 * (""), so numbers never repeat; older documents keep the numbers they were issued with.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept so a dated series can come back without touching callers
export function sequencePeriod(_kind: SequenceKind, _date: Date): string {
  return "";
}

const pad = (n: number, width = 4) => String(n).padStart(width, "0");

/** Every series except the Job ID has a prefix (Super Admin can change it per garage). */
export type PrefixedKind = Exclude<SequenceKind, "job">;

export const DEFAULT_PREFIXES: Record<PrefixedKind, string> = {
  work_order: "JC",
  estimate: "EST",
  inspection: "INS",
  invoice: "INV",
  payment_memo: "PM",
  receipt: "RCT",
  gate_pass: "GP",
  purchase_order: "PO",
  stock_count: "SC",
  supplier_return: "SR",
  supplier_bill: "SB",
  supplier_payment: "SP",
  claim: "CLM",
  stock_transfer: "ST",
  customer: "CU",
  employee: "EMP",
};

/** Prefix rule: 1–6 of A–Z and 0–9 (GST allows only letters, digits, "-" and "/" on an invoice). */
export const PREFIX_PATTERN = /^[A-Z0-9]{1,6}$/;

export type NumberPrefixes = Record<PrefixedKind, string>;

/** Stored overrides (garage_setting "numbering") merged over the defaults; bad values fall back. */
export function parsePrefixes(raw: unknown): NumberPrefixes {
  const src = raw && typeof raw === "object" ? ((raw as { prefixes?: unknown }).prefixes as Record<string, unknown> | undefined) : undefined;
  const out = { ...DEFAULT_PREFIXES };
  for (const k of Object.keys(DEFAULT_PREFIXES) as PrefixedKind[]) {
    const v = src?.[k];
    if (typeof v === "string" && PREFIX_PATTERN.test(v)) out[k] = v;
  }
  return out;
}

/**
 * Document numbers: prefix + "-" + running number (INV-0052, JC-0062, CU-0086). The Job ID is
 * the garage code + "_" + number (CVG001_0062). Each series is one running count per garage.
 */
export function formatDocumentNumber(kind: SequenceKind, n: number, opts: { garageCode: string; prefixes?: Partial<NumberPrefixes>; period?: string }): string {
  if (kind === "job") return `${opts.garageCode}_${pad(n)}`;
  const prefix = opts.prefixes?.[kind] ?? DEFAULT_PREFIXES[kind];
  return `${prefix}-${pad(n)}`;
}

/** Garage code rule: 3–16 of A–Z, 0–9 and "-". Default is CVG + zero-padded garage number. */
export const GARAGE_CODE_PATTERN = /^[A-Z0-9-]{3,16}$/;

export function defaultGarageCode(garageNumber: number): string {
  return `CVG${pad(garageNumber, 3)}`;
}

/** "rj-14 cb 7781" → "RJ14CB7781" (lookup/uniqueness key). */
export function registrationKey(registration: string): string {
  return registration.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
