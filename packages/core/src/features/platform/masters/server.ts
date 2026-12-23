import "server-only";
import { eq, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "../../../server/db";
import type { Tx } from "../../../server/db/types";
import { ForbiddenError, type PlatformContext } from "../../../server/auth/session";
import { logPlatformActivity } from "../../../server/platform-audit";
import { clearCacheTag } from "../../../server/cache-tags";
import type { ActionResult } from "../../../lib/action";

/** Cache tags read by the garage-side master readers (src/features/master/*). */
export const MASTER_TAGS = { vehicles: "master:vehicles", locations: "master:locations" } as const;

export function refused(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

/** ILIKE pattern with the user's %, _ and \ taken literally. */
export const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidOrUndefined = (v: string | undefined) => (v && UUID_RE.test(v) ? v : undefined);

/**
 * Serialises writes to one master table for the rest of the transaction, so the
 * case-insensitive duplicate check (the unique indexes are case-sensitive) can't race.
 */
export async function lockMaster(tx: Tx, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`master:${key}`}))`);
}

export function pgCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let i = 0; i < 3 && e && typeof e === "object"; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * A delete was stopped because a record still points at the row. Postgres says 23503, or on newer versions
 * 23001 when the link is ON DELETE RESTRICT. A save that points at a missing row is always 23503.
 */
export function stillReferenced(err: unknown): boolean {
  const code = pgCode(err);
  return code === "23503" || code === "23001";
}

type MasterTable = PgTable & { id: AnyPgColumn };

function changedFields(before: Record<string, unknown>, next: Record<string, unknown>) {
  const prev: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(v ?? null)) {
      prev[k] = before[k] ?? null;
      after[k] = v ?? null;
    }
  }
  return { prev, after };
}

export type SaveSpec = {
  table: MasterTable;
  entityType: string;
  noun: string;
  id: string | null;
  values: Record<string, unknown>;
  label: string;
  /** What the audit entry records on create, when `values` holds SQL expressions. */
  audit?: Record<string, unknown>;
  /** Field errors when the values clash with another row (checked under the lock). */
  conflict?: (tx: Tx) => Promise<Record<string, string[] | undefined> | null>;
  /**
   * Saves rows that belong to this one (a service's part types) in the same transaction.
   * Returns what changed for the audit entry, or null when nothing did.
   */
  children?: (tx: Tx, id: string) => Promise<Record<string, unknown> | null>;
  tag?: string;
};

export type SaveOutcome =
  | { created: string }
  | { updated: string }
  | { unchanged: string }
  | { fieldErrors: Record<string, string[]> }
  | { missing: true };

/**
 * Create or update one master row inside the caller's transaction: lock, duplicate check, write
 * and audit. A single save (saveMaster) and an import (import-engine.ts) both run through it.
 */
export async function saveMasterIn(tx: Tx, ctx: PlatformContext, spec: SaveSpec): Promise<SaveOutcome> {
  if (spec.id && !UUID_RE.test(spec.id)) return { missing: true };
  await lockMaster(tx, spec.entityType);
  const clash = spec.conflict ? await spec.conflict(tx) : null;
  if (clash) {
    const fieldErrors = Object.fromEntries(Object.entries(clash).filter((e): e is [string, string[]] => Boolean(e[1])));
    if (Object.keys(fieldErrors).length) return { fieldErrors };
  }
  if (spec.id) {
    const [before] = await tx.select().from(spec.table).where(eq(spec.table.id, spec.id)).for("update");
    if (!before) return { missing: true };
    const { prev, after } = changedFields(before as Record<string, unknown>, spec.values);
    if (Object.keys(after).length) await tx.update(spec.table).set(spec.values as never).where(eq(spec.table.id, spec.id));
    const childChange = spec.children ? await spec.children(tx, spec.id) : null;
    if (Object.keys(after).length === 0 && !childChange) return { unchanged: spec.id };
    await logPlatformActivity(tx, ctx, null, { action: "update", entityType: spec.entityType, entityId: spec.id, summary: `Updated ${spec.noun} ${spec.label}`, before: prev, after: { ...after, ...childChange } });
    return { updated: spec.id };
  }
  const [row] = await tx.insert(spec.table).values(spec.values as never).returning({ id: spec.table.id });
  const id = String((row as { id: unknown }).id);
  const childChange = spec.children ? await spec.children(tx, id) : null;
  await logPlatformActivity(tx, ctx, null, { action: "create", entityType: spec.entityType, entityId: id, summary: `Added ${spec.noun} ${spec.label}`, after: { ...(spec.audit ?? spec.values), ...childChange } });
  return { created: id };
}

/**
 * Create or update one master row in its own transaction, then expire the garage-side cache tag
 * so forms see the change.
 */
export async function saveMaster(ctx: PlatformContext, spec: SaveSpec): Promise<ActionResult<{ id: string }>> {
  if (spec.id && !UUID_RE.test(spec.id)) return { ok: false, message: `This ${spec.noun} no longer exists.` };
  let outcome: SaveOutcome;
  try {
    outcome = await db.transaction((tx) => saveMasterIn(tx, ctx, spec));
  } catch (err) {
    if (pgCode(err) === "23505") return { ok: false, message: `This ${spec.noun} already exists.` };
    if (pgCode(err) === "23503") return { ok: false, message: "A linked record no longer exists. Refresh and try again." };
    throw err;
  }
  if ("missing" in outcome) return { ok: false, message: `This ${spec.noun} no longer exists.` };
  if ("fieldErrors" in outcome) return { ok: false, message: "Check the highlighted fields.", fieldErrors: outcome.fieldErrors };
  if ("unchanged" in outcome) return { ok: true, data: { id: outcome.unchanged }, message: "No changes to save." };
  if (spec.tag) clearCacheTag(spec.tag);
  const capital = spec.noun.charAt(0).toUpperCase() + spec.noun.slice(1);
  return "updated" in outcome
    ? { ok: true, data: { id: outcome.updated }, message: `${capital} updated.` }
    : { ok: true, data: { id: outcome.created }, message: `${capital} ${spec.label} added.` };
}

/** Delete one unused master row. `inUse` explains why it can't go (checked with the row locked). */
export async function deleteMaster(
  ctx: PlatformContext,
  spec: {
    table: MasterTable;
    entityType: string;
    noun: string;
    id: string;
    label: (row: Record<string, unknown>) => string;
    /** Why garages' records block the delete. A Super Admin can override it (`force`). */
    inUse: (tx: Tx) => Promise<string | null>;
    /** A block nobody can override (a state on issued invoices: tax records). */
    protect?: (tx: Tx) => Promise<string | null>;
    /**
     * Super Admin override of `inUse` (the action checks the role). Garage records keep their own
     * copy of the name and lose the link: every such foreign key is ON DELETE SET NULL, and part
     * fits cascade.
     */
    force?: boolean;
    /**
     * Removes what sits under the row (a make's models and variants, a state's cities) once
     * `inUse` has found nothing that real records point at. Returns what it removed, e.g.
     * "with 3 models and 12 variants", for the audit entry and the message.
     */
    children?: (tx: Tx) => Promise<string>;
    tag?: string;
  },
): Promise<ActionResult> {
  if (!UUID_RE.test(spec.id)) return { ok: false, message: `This ${spec.noun} no longer exists.` };
  let outcome: string | { label: string; overridden: boolean };
  try {
    outcome = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(spec.table).where(eq(spec.table.id, spec.id)).for("update");
      if (!row) return `This ${spec.noun} no longer exists.`;
      const protectedBy = spec.protect ? await spec.protect(tx) : null;
      if (protectedBy) return protectedBy;
      const reason = await spec.inUse(tx);
      if (reason && !spec.force) return reason;
      const with_ = spec.children ? await spec.children(tx) : "";
      const label = `${spec.label(row as Record<string, unknown>)}${with_ ? ` ${with_}` : ""}`;
      await tx.delete(spec.table).where(eq(spec.table.id, spec.id));
      const override = reason ? ` (Super Admin override: ${reason.replace(/\.? ?Set it to Inactive instead\.?$/, "").replace(/,? so it stays\.?$/, "").replace(/\.$/, "")})` : "";
      await logPlatformActivity(tx, ctx, null, { action: "delete", entityType: spec.entityType, entityId: spec.id, summary: `Deleted ${spec.noun} ${label}${override}`, before: row });
      return { label, overridden: Boolean(reason) };
    });
  } catch (err) {
    if (stillReferenced(err)) return { ok: false, message: `This ${spec.noun} is still in use, so it can't be deleted.` };
    throw err;
  }
  if (typeof outcome === "string") return { ok: false, message: outcome };
  if (spec.tag) clearCacheTag(spec.tag);
  return { ok: true, data: undefined, message: `Deleted ${outcome.label}.${outcome.overridden ? " Garage records keep their own copy of the name." : ""}` };
}

/** Count rows for an in-use check; returns 0 when the table is empty. */
export async function countOf(tx: Tx, query: ReturnType<typeof sql>): Promise<number> {
  const res = await tx.execute<{ n: string | number }>(query);
  return Number(res.rows[0]?.n ?? 0);
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
