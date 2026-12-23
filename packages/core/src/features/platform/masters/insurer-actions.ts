"use server";

import { and, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import { insurer, insurerOffice, invoice, state } from "@bms-carvolf/database/schema";
import { assertPlatform } from "../../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import type { Tx } from "../../../server/db/types";
import { countOf, deleteMaster, plural, refused, saveMaster } from "./server";
import { insurerSchema, type InsurerInput, type InsurerValues } from "./schemas";

/*
 * Insurers and TPAs, shared by every garage with Body Shop. Admins with the Insurers area add and
 * edit them; only a Super Admin deletes one. An insurer that claims, invoices or payments name can't be
 * deleted by anyone: set it to Inactive, and garages stop being offered it.
 */

const stateCode = (gstin: string) => gstin.slice(0, 2);

/** States of these GSTINs, by GST code. */
async function statesOf(tx: Tx, offices: InsurerValues["offices"]) {
  const codes = offices.map((o) => stateCode(o.gstin));
  const rows = codes.length ? await tx.select({ id: state.id, code: state.gstCode }).from(state).where(inArray(state.gstCode, codes)) : [];
  return new Map(rows.map((r) => [r.code, r.id]));
}

async function problems(tx: Tx, id: string | null, v: InsurerValues): Promise<Record<string, string[] | undefined> | null> {
  const errors: Record<string, string[]> = {};
  const [same] = await tx
    .select({ id: insurer.id })
    .from(insurer)
    .where(and(sql`lower(${insurer.name}) = lower(${v.name})`, id ? ne(insurer.id, id) : undefined))
    .limit(1);
  if (same) errors.name = ["This name is already on the list."];
  const states = await statesOf(tx, v.offices);
  v.offices.forEach((o, i) => {
    if (!states.has(stateCode(o.gstin))) errors[`offices.${i}.gstin`] = ["No state in Location Master has this GST code."];
  });
  if (id) {
    // Invoices point at the registration they were billed to, so it stays on record.
    const kept = [...states.values()];
    const [gone] = await tx
      .select({ name: state.name })
      .from(insurerOffice)
      .innerJoin(state, eq(state.id, insurerOffice.stateId))
      .innerJoin(invoice, eq(invoice.insurerOfficeId, insurerOffice.id)) // tenant-scope: shared list; asks only whether any garage has billed it
      .where(and(eq(insurerOffice.insurerId, id), kept.length ? notInArray(insurerOffice.stateId, kept) : undefined))
      .limit(1);
    if (gone) errors.offices = [`The ${gone.name} registration is on invoices, so it can't be removed.`];
  }
  return Object.keys(errors).length ? errors : null;
}

/** Make the insurer's registrations these, matched by state. Returns what changed for the audit entry. */
async function saveOffices(tx: Tx, insurerId: string, offices: InsurerValues["offices"]): Promise<Record<string, unknown> | null> {
  const states = await statesOf(tx, offices);
  const before = await tx.select().from(insurerOffice).where(eq(insurerOffice.insurerId, insurerId));
  const next = offices.map((o) => ({ insurerId, stateId: states.get(stateCode(o.gstin))!, gstin: o.gstin, address: o.address }));
  const same = before.length === next.length && next.every((n) => before.some((b) => b.stateId === n.stateId && b.gstin === n.gstin && b.address === n.address));
  if (same) return null;
  const keep = next.map((n) => n.stateId);
  await tx.delete(insurerOffice).where(and(eq(insurerOffice.insurerId, insurerId), keep.length ? notInArray(insurerOffice.stateId, keep) : undefined));
  for (const n of next) {
    await tx
      .insert(insurerOffice)
      .values(n)
      .onConflictDoUpdate({ target: [insurerOffice.insurerId, insurerOffice.stateId], set: { gstin: n.gstin, address: n.address, updatedAt: sql`now()` } });
  }
  return { gstins: next.map((n) => n.gstin) };
}

export async function saveInsurer(id: string | null, input: InsurerInput): Promise<ActionResult<{ id: string }>> {
  let ctx;
  try {
    ctx = await assertPlatform("insurers");
  } catch (err) {
    return refused(err);
  }
  const parsed = insurerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { offices, ...values } = parsed.data;
  return saveMaster(ctx, {
    table: insurer,
    entityType: "insurer",
    noun: "insurer",
    id,
    values,
    label: values.name,
    conflict: (tx) => problems(tx, id, parsed.data),
    children: (tx, insurerId) => saveOffices(tx, insurerId, offices),
  });
}

export async function deleteInsurer(id: string): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertPlatform("insurers", { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  return deleteMaster(ctx, {
    table: insurer,
    entityType: "insurer",
    noun: "insurer",
    id,
    label: (r) => String(r.name),
    inUse: async () => null,
    // tenant-scope: counts records across garages without reading them.
    protect: async (tx) => {
      const n = await countOf(tx, sql`select (select count(*) from insurance_claim where insurer_id = ${id} or tpa_id = ${id}) + (select count(*) from invoice where insurer_id = ${id}) + (select count(*) from payment where insurer_id = ${id}) as n`);
      return n ? `${plural(n, "claim, invoice or payment names", "claims, invoices or payments name")} it, so it stays. Set it to Inactive instead.` : null;
    },
  });
}
