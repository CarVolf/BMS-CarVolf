"use server";

import { facilityNames } from "../platform/masters/facility-queries";
import { paymentMethods } from "../platform/console-settings/store";
import { and, eq, ne } from "drizzle-orm";
import { db } from "../../server/db";
import { updateGarageTags } from "../../server/cache-tags";
import { bay, branch, workOrder } from "@bms-carvolf/database/schema";
import { logActivity } from "../../server/audit";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { fileChangeRequest, PendingChangeError } from "../settings/change-requests";
import { branchAllowance, findBranch } from "./queries";
import {
  addressValue,
  baySchema,
  branchLinesSchema,
  branchSchema,
  facilitiesSchema,
  hoursFormSchema,
  maskBank,
  newBranchSchema,
  parseBranchDetails,
  BAY_TYPE_LABELS,
  type BayInput,
  type BranchInput,
  type BranchLinesInput,
  type FacilitiesInput,
  type HoursInput,
  type NewBranchInput,
} from "./schemas";
import { isUuid, GONE_RESULT } from "../../lib/validation";
import { BRANCH_LINES_ENABLED } from "@bms-carvolf/config/products";
import { BranchLinesError, setBranchLines } from "./lines";

function forbidden(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

const CHECK_FIELDS = "Check the highlighted fields.";
const GONE = "This branch no longer exists.";
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function changedFields(before: Record<string, unknown>, next: Record<string, unknown>) {
  const after = Object.fromEntries(Object.entries(next).filter(([k, v]) => !same(v, before[k])));
  return { before: Object.fromEntries(Object.keys(after).map((k) => [k, before[k] ?? null])), after };
}

async function codeTaken(garageId: string, code: string, exceptId?: string) {
  const [row] = await db
    .select({ id: branch.id })
    .from(branch)
    .where(and(eq(branch.garageId, garageId), eq(branch.code, code), exceptId ? ne(branch.id, exceptId) : undefined));
  return Boolean(row);
}

/**
 * Overview tab. Branch GSTIN, and the primary branch's address (the garage's registered
 * address), go to CarVolf approval; everything else saves directly.
 */
export async function updateBranch(id: string, input: BranchInput): Promise<ActionResult<{ requested: string[] }>> {
  let ctx;
  try {
    ctx = await assertCan("branches", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = branchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;

  const before = await findBranch(ctx.garage.id, id);
  if (!before) return { ok: false, message: GONE };
  if (await codeTaken(ctx.garage.id, v.code, id)) {
    const message = "Another branch uses this code.";
    return { ok: false, message, fieldErrors: { code: [message] } };
  }

  const details = parseBranchDetails(before.details);
  const address = addressValue(v);
  const direct = {
    name: v.name,
    code: v.code,
    type: v.type ?? null,
    phone: v.phone ?? null,
    email: v.email ?? null,
    upiId: v.upiId ?? null,
    ...(before.isPrimary ? {} : address),
  };
  // The form never receives the saved account number; blank means keep it.
  const bank = { ...v.bank, accountNumber: v.bank.accountNumber ?? details.bank.accountNumber };
  const bankChanged = !same(details.bank, bank);

  try {
    const requested = await db.transaction(async (tx) => {
      const changes = changedFields(before as unknown as Record<string, unknown>, direct);
      if (Object.keys(changes.after).length || bankChanged) {
        await tx
          .update(branch)
          .set({ ...direct, details: { ...(before.details ?? {}), bank } })
          .where(and(eq(branch.id, id), eq(branch.garageId, ctx.garage.id)));
        await logActivity(tx, ctx, {
          action: "update",
          entityType: "branch",
          entityId: id,
          summary: `Updated branch ${v.name}`,
          before: bankChanged ? { ...changes.before, bank: maskBank(details.bank) } : changes.before,
          after: bankChanged ? { ...changes.after, bank: maskBank(bank) } : changes.after,
        });
      }
      const filed: string[] = [];
      const gst = await fileChangeRequest(tx, ctx, {
        entityType: "branch",
        entityId: id,
        field: "gstin",
        label: "GSTIN",
        currentValue: before.gstin,
        requestedValue: v.gstin ?? null,
      });
      if (gst === "filed") filed.push("GSTIN");
      if (before.isPrimary) {
        const addr = await fileChangeRequest(tx, ctx, {
          entityType: "branch",
          entityId: id,
          field: "address",
          label: "registered address",
          currentValue: addressValue(before),
          requestedValue: address,
        });
        if (addr === "filed") filed.push("registered address");
      }
      return filed;
    });
    const message = requested.length ? `Saved. ${requested.join(" and ")} change sent to CarVolf for approval.` : "Branch details saved.";
    return { ok: true, data: { requested }, message };
  } catch (err) {
    if (err instanceof PendingChangeError) {
      const key = err.field === "address" ? "addressLine1" : err.field;
      return { ok: false, message: err.message, fieldErrors: { [key]: [err.message] } };
    }
    throw err;
  }
}

/** Add Branch, within the live plan's allowance. */
export async function createBranch(input: NewBranchInput): Promise<ActionResult<{ id: string }>> {
  let ctx;
  try {
    ctx = await assertCan("branches", "create");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = newBranchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;

  const allowance = await branchAllowance(ctx.garage.id);
  if (!allowance.canAdd) return { ok: false, message: `Your plan allows ${allowance.max} branch${allowance.max === 1 ? "" : "es"}. Upgrade to add more.` };
  if (await codeTaken(ctx.garage.id, v.code)) {
    const message = "Another branch uses this code.";
    return { ok: false, message, fieldErrors: { code: [message] } };
  }

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(branch)
      .values({
        garageId: ctx.garage.id,
        name: v.name,
        code: v.code,
        type: v.type ?? null,
        phone: v.phone ?? null,
        email: v.email ?? null,
        stateId: v.stateId ?? null,
        cityId: v.cityId ?? null,
        isPrimary: false,
      })
      .returning({ id: branch.id });
    await logActivity(tx, ctx, { action: "create", entityType: "branch", entityId: row!.id, summary: `Added branch ${v.name} (${v.code})` });
    return row!;
  });
  return { ok: true, data: created, message: `${v.name} added.` };
}

export async function saveBranchHours(id: string, input: HoursInput): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("branches", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = hoursFormSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  const before = await findBranch(ctx.garage.id, id);
  if (!before) return { ok: false, message: GONE };
  const prev = parseBranchDetails(before.details).hours;
  await db.transaction(async (tx) => {
    await tx
      .update(branch)
      .set({ details: { ...(before.details ?? {}), hours: parsed.data.hours } })
      .where(and(eq(branch.id, id), eq(branch.garageId, ctx.garage.id)));
    await logActivity(tx, ctx, { action: "update", entityType: "branch", entityId: id, summary: `Updated hours for ${before.name}`, before: { hours: prev }, after: { hours: parsed.data.hours } });
  });
  return { ok: true, data: undefined, message: "Business hours saved." };
}

export async function saveBranchFacilities(id: string, input: FacilitiesInput): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("branches", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = facilitiesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  const offered = new Set(await facilityNames());
  const unknown = parsed.data.facilities.find((f) => !offered.has(f));
  if (unknown) return { ok: false, message: `${unknown} is no longer offered. Refresh and choose again.`, fieldErrors: { facilities: [`${unknown} is no longer offered.`] } };
  const methods = new Set(await paymentMethods());
  const unknownMethod = parsed.data.paymentMethods.find((m) => !methods.has(m));
  if (unknownMethod) return { ok: false, message: `${unknownMethod} is no longer offered. Refresh and choose again.`, fieldErrors: { paymentMethods: [`${unknownMethod} is no longer offered.`] } };
  const before = await findBranch(ctx.garage.id, id);
  if (!before) return { ok: false, message: GONE };
  const prev = parseBranchDetails(before.details);
  const v = parsed.data;
  await db.transaction(async (tx) => {
    await tx
      .update(branch)
      .set({ details: { ...(before.details ?? {}), facilities: v.facilities, paymentMethods: v.paymentMethods } })
      .where(and(eq(branch.id, id), eq(branch.garageId, ctx.garage.id)));
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "branch",
      entityId: id,
      summary: `Updated facilities for ${before.name}`,
      before: { facilities: prev.facilities, paymentMethods: prev.paymentMethods },
      after: v,
    });
  });
  return { ok: true, data: undefined, message: "Facilities saved." };
}

// ---------- Bays ----------

export async function saveBay(branchId: string, bayId: string | null, input: BayInput): Promise<ActionResult<{ id: string }>> {
  if (!isUuid(branchId) || (bayId !== null && !isUuid(bayId))) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("branches", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = baySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;
  if (!(await findBranch(g, branchId))) return { ok: false, message: GONE };

  const [clash] = await db
    .select({ id: bay.id })
    .from(bay)
    .where(and(eq(bay.garageId, g), eq(bay.branchId, branchId), eq(bay.name, v.name), bayId ? ne(bay.id, bayId) : undefined));
  if (clash) {
    const message = "This branch already has a bay with this name.";
    return { ok: false, message, fieldErrors: { name: [message] } };
  }

  const values = { name: v.name, type: v.type, isActive: v.isActive, sortOrder: v.sortOrder };
  const saved = await db.transaction(async (tx) => {
    if (bayId) {
      const [before] = await tx.select().from(bay).where(and(eq(bay.id, bayId), eq(bay.garageId, g), eq(bay.branchId, branchId)));
      if (!before) return null;
      await tx.update(bay).set(values).where(and(eq(bay.id, bayId), eq(bay.garageId, g)));
      await logActivity(tx, ctx, {
        action: "update",
        entityType: "bay",
        entityId: bayId,
        summary: `Updated bay ${v.name}`,
        ...changedFields(before as unknown as Record<string, unknown>, values),
      });
      return { id: bayId };
    }
    const [row] = await tx.insert(bay).values({ garageId: g, branchId, ...values }).returning({ id: bay.id });
    await logActivity(tx, ctx, { action: "create", entityType: "bay", entityId: row!.id, summary: `Added ${BAY_TYPE_LABELS[v.type]} bay ${v.name}`, after: values });
    return row!;
  });
  if (!saved) return { ok: false, message: "This bay no longer exists." };
  updateGarageTags(g, "bays");
  return { ok: true, data: saved, message: bayId ? "Bay updated." : `${v.name} added.` };
}

/** Delete a bay that was never used; a bay on work orders is marked inactive instead. */
export async function deleteBay(bayId: string): Promise<ActionResult> {
  if (!isUuid(bayId)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("branches", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const g = ctx.garage.id;
  const [used] = await db
    .select({ id: workOrder.id })
    .from(workOrder)
    .where(and(eq(workOrder.garageId, g), eq(workOrder.bayId, bayId)))
    .limit(1);
  if (used) return { ok: false, message: "This bay is on work orders. Mark it inactive instead." };

  const removed = await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(bay)
      .where(and(eq(bay.id, bayId), eq(bay.garageId, g)))
      .returning();
    if (row) await logActivity(tx, ctx, { action: "delete", entityType: "bay", entityId: bayId, summary: `Deleted bay ${row.name}`, before: row });
    return row;
  });
  if (!removed) return { ok: false, message: "This bay no longer exists." };
  updateGarageTags(g, "bays");
  return { ok: true, data: undefined, message: `${removed.name} deleted.` };
}

/**
 * Product Lines tab: which of the garage's lines this branch uses. Needs the branches settings
 * right (Garage Admin by default). Refused while the gate is closed, whatever the screen shows.
 */
export async function saveBranchLines(branchId: string, input: BranchLinesInput): Promise<ActionResult> {
  if (!isUuid(branchId)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("branches", "settings");
  } catch (err) {
    return forbidden(err);
  }
  if (!BRANCH_LINES_ENABLED) return { ok: false, message: "Product lines can't be set per branch yet: the phone app would still show them." };
  const parsed = branchLinesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? CHECK_FIELDS, fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) => setBranchLines(tx, ctx, branchId, parsed.data.products));
    return { ok: true, data: undefined, message: r.changed ? `${r.name}'s product lines saved. Signed-in staff see it within a minute.` : "Nothing to change: it's already that way." };
  } catch (err) {
    if (err instanceof BranchLinesError) return { ok: false, message: err.message };
    throw err;
  }
}
