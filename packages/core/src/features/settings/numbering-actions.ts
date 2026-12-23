"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "../../server/db";
import { documentSequence, garageSetting } from "@bms-carvolf/database/schema";
import { assertGarage, ForbiddenError } from "../../server/auth/session";
import { logActivity } from "../../server/audit";
import { numberPrefixes } from "../../server/db/sequence";
import { DEFAULT_PREFIXES, formatDocumentNumber, PREFIX_PATTERN, type PrefixedKind, type SequenceKind } from "../../lib/numbering";
import type { ActionResult } from "../../lib/action";
import type { DbOrTx } from "../../server/db/types";

/*
 * Settings → Numbering, CarVolf Super Admin only (support mode): change a series' prefix and
 * next number for the open garage. A number can never be issued twice: the next number must be
 * above every number already used with that prefix, and two series can't share a prefix.
 */

const KINDS = ["job", ...Object.keys(DEFAULT_PREFIXES)] as [SequenceKind, ...SequenceKind[]];

const input = z.object({
  kind: z.enum(KINDS),
  prefix: z.string().trim().toUpperCase().optional(),
  next: z.coerce.number({ error: "Enter a whole number." }).int("Enter a whole number.").min(1, "Start at 1 or higher.").max(99_999_999, "That number is too large."),
});

/** Where each series' numbers live (table and column), to find the highest one already used. */
const STORE: Record<SequenceKind, { table: string; column: string; where?: string }> = {
  job: { table: "job", column: "job_number" },
  work_order: { table: "work_order", column: "number" },
  estimate: { table: "estimate", column: "number" },
  inspection: { table: "inspection", column: "number" },
  invoice: { table: "invoice", column: "number", where: `"kind" = 'tax_invoice'` },
  payment_memo: { table: "invoice", column: "number", where: `"kind" = 'payment_memo'` },
  receipt: { table: "payment", column: "receipt_number" },
  gate_pass: { table: "gate_pass", column: "number" },
  purchase_order: { table: "purchase_order", column: "number" },
  stock_count: { table: "stock_count", column: "number" },
  supplier_return: { table: "supplier_return", column: "number" },
  supplier_bill: { table: "supplier_bill", column: "number" },
  supplier_payment: { table: "supplier_payment", column: "number" },
  claim: { table: "insurance_claim", column: "number" },
  stock_transfer: { table: "stock_transfer", column: "number" },
  customer: { table: "customer", column: "code" },
  employee: { table: "staff", column: "employee_code" },
};

/** Highest running number already issued with this head ("INV-" or the garage code + "_"). */
async function highestUsed(tx: DbOrTx, garageId: string, kind: SequenceKind, head: string): Promise<number> {
  const s = STORE[kind];
  // tenant-scope: filtered by garage_id; table and column come from the fixed map above.
  const res = await tx.execute(
    sql`select coalesce(max(nullif(substring(${sql.raw(`"${s.column}"`)} from ${`^${head.replace(/[-_/]/g, "\\$&")}([0-9]+)`}), '')::bigint), 0) as n
        from ${sql.raw(`"${s.table}"`)} where garage_id = ${garageId}${s.where ? sql.raw(` and ${s.where}`) : sql``}`,
  );
  return Number((res.rows[0] as { n: string | number } | undefined)?.n ?? 0);
}

export async function saveNumberingSeries(raw: z.input<typeof input>): Promise<ActionResult<{ nextNumber: string }>> {
  let ctx;
  try {
    ctx = await assertGarage();
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  if (!ctx.support || ctx.platform?.role !== "super_admin") return { ok: false, message: "Only a CarVolf Super Admin can change numbering." };
  const parsed = input.safeParse(raw);
  if (!parsed.success) {
    const f = parsed.error.flatten().fieldErrors;
    return { ok: false, message: "Check the highlighted fields.", fieldErrors: f as Record<string, string[]> };
  }
  const { kind, next } = parsed.data;
  const g = ctx.garage.id;

  return db.transaction(async (tx): Promise<ActionResult<{ nextNumber: string }>> => {
    const prefixes = await numberPrefixes(tx, g);
    let prefix: string | undefined;
    if (kind !== "job") {
      prefix = parsed.data.prefix || prefixes[kind as PrefixedKind];
      if (!PREFIX_PATTERN.test(prefix)) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { prefix: ["Use 1–6 capital letters or digits, e.g. INV."] } };
      const clash = (Object.entries(prefixes) as [PrefixedKind, string][]).find(([k, p]) => k !== kind && p === prefix);
      if (clash) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { prefix: [`${prefix} is already the prefix for another series.`] } };
    }
    const head = kind === "job" ? `${ctx.garage.code}_` : `${prefix}-`;
    const used = await highestUsed(tx, g, kind, head);
    if (next <= used) {
      return { ok: false, message: "Check the highlighted fields.", fieldErrors: { next: [`${head}${String(used).padStart(4, "0")} is already used. Start at ${used + 1} or higher, or use a new prefix.`] } };
    }

    if (kind !== "job" && prefix !== prefixes[kind as PrefixedKind]) {
      const value = { prefixes: { ...prefixes, [kind]: prefix } };
      await tx
        .insert(garageSetting)
        .values({ garageId: g, key: "numbering", value, updatedBy: ctx.user.id })
        .onConflictDoUpdate({ target: [garageSetting.garageId, garageSetting.key], set: { value, updatedBy: ctx.user.id, updatedAt: new Date() } });
    }
    await tx
      .insert(documentSequence)
      .values({ garageId: g, kind, period: "", nextValue: next })
      .onConflictDoUpdate({ target: [documentSequence.garageId, documentSequence.kind, documentSequence.period], set: { nextValue: next } });

    const nextNumber = formatDocumentNumber(kind, next, { garageCode: ctx.garage.code, prefixes: { ...prefixes, ...(prefix ? { [kind]: prefix } : {}) } });
    await logActivity(tx, ctx, { action: "update", entityType: "numbering", entityId: g, summary: `Numbering for ${kind.replace("_", " ")} set to start at ${nextNumber} (CarVolf Super Admin)` });
    revalidatePath("/settings");
    return { ok: true, data: { nextNumber }, message: `Next number is ${nextNumber}.` };
  });
}
