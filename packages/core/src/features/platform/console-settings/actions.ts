"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "../../../server/db";
import { platformAdmin, platformRole } from "@bms-carvolf/database/schema";
import { assertPlatform, ForbiddenError, type PlatformContext } from "../../../server/auth/session";
import { logPlatformActivity } from "../../../server/platform-audit";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { alertSettingsSchema, documentSettingsSchema, type AlertSettings, type DocumentSettingsInput } from "../../settings/settings-schemas";
import { CONSOLE_KEYS, consoleRoleSchema, nameListSchema, taxDefaultsSchema, type ConsoleRoleInput, type NameListInput, type TaxDefaultsInput } from "./schemas";
import { readConsoleSetting, writeConsoleSetting } from "./store";
import { sampleEmails } from "../../../server/email/samples";
import { sendEmail } from "../../../server/email/send";

/*
 * Console Settings: Super Admin only. Each save writes one platform_setting row and one entry in
 * the console's activity log.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECK = "Check the highlighted fields.";

async function superAdmin(): Promise<PlatformContext | ActionResult<never>> {
  try {
    return await assertPlatform(undefined, { superAdmin: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
}
const refused = (v: PlatformContext | ActionResult<never>): v is ActionResult<never> => "ok" in v;

async function save(ctx: PlatformContext, key: string, value: unknown, summary: string): Promise<ActionResult> {
  await db.transaction(async (tx) => {
    const before = await readConsoleSetting(key, tx);
    await writeConsoleSetting(tx, key, value, ctx.user.id);
    await logPlatformActivity(tx, ctx, null, { action: "update", entityType: "platform_setting", entityId: key, summary, before: before ?? null, after: value });
  });
  return { ok: true, data: undefined, message: `${summary.replace(/^Updated /, "").replace(/^./, (c) => c.toUpperCase())} saved.` };
}

export async function savePaymentMethods(input: NameListInput): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const parsed = nameListSchema("payment method", 20).safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  return save(ctx, CONSOLE_KEYS.paymentMethods, parsed.data.items, "Updated payment methods");
}

export async function saveTaxDefaults(input: TaxDefaultsInput): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const parsed = taxDefaultsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  const rates = parsed.data.rates.map((r) => ({ ...r, hsnSac: r.hsnSac ?? null }));
  return save(ctx, CONSOLE_KEYS.taxDefaults, rates, "Updated default tax rates");
}

export async function saveDocumentDefaults(input: DocumentSettingsInput): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const parsed = documentSettingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  return save(ctx, CONSOLE_KEYS.documentDefaults, parsed.data, "Updated document terms");
}

export async function saveAlertDefaults(input: AlertSettings): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const parsed = alertSettingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  return save(ctx, CONSOLE_KEYS.alertDefaults, parsed.data, "Updated default alerts");
}

// ---------- Console roles ----------

export async function saveConsoleRole(id: string | null, input: ConsoleRoleInput): Promise<ActionResult<{ id: string }>> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  if (id && !UUID.test(id)) return { ok: false, message: "This role no longer exists." };
  const parsed = consoleRoleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: CHECK, fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const outcome = await db.transaction(async (tx) => {
    const [dup] = await tx
      .select({ id: platformRole.id })
      .from(platformRole)
      .where(and(sql`lower(${platformRole.name}) = lower(${v.name})`, id ? ne(platformRole.id, id) : undefined));
    if (dup) return { field: "name", message: `${v.name} already exists.` } as const;
    if (!id) {
      const [row] = await tx.insert(platformRole).values(v).returning({ id: platformRole.id });
      await logPlatformActivity(tx, ctx, null, { action: "create", entityType: "platform_role", entityId: row!.id, summary: `Added console role ${v.name}`, after: v });
      return { id: row!.id, admins: 0 };
    }
    const [before] = await tx.select().from(platformRole).where(eq(platformRole.id, id)).for("update");
    if (!before) return { field: null, message: "This role no longer exists." } as const;
    await tx.update(platformRole).set({ ...v, updatedAt: new Date() }).where(eq(platformRole.id, id));
    // Admins with this role open exactly its areas.
    const moved = await tx
      .update(platformAdmin)
      .set({ areas: v.areas, updatedAt: new Date() })
      .where(and(eq(platformAdmin.platformRoleId, id), eq(platformAdmin.role, "admin")))
      .returning({ id: platformAdmin.id });
    await logPlatformActivity(tx, ctx, null, {
      action: "update",
      entityType: "platform_role",
      entityId: id,
      summary: `Updated console role ${v.name}${moved.length ? ` (${moved.length} admin${moved.length === 1 ? "" : "s"} updated)` : ""}`,
      before: { name: before.name, description: before.description, areas: before.areas },
      after: v,
    });
    return { id, admins: moved.length };
  });
  if ("message" in outcome && outcome.message) return { ok: false, message: outcome.message, fieldErrors: outcome.field ? { [outcome.field]: [outcome.message] } : undefined };
  if (!("id" in outcome)) return { ok: false, message: "This role no longer exists." };
  const who = outcome.admins ? ` ${outcome.admins} admin${outcome.admins === 1 ? "" : "s"} with it now open these areas.` : "";
  return { ok: true, data: { id: outcome.id }, message: id ? `Role saved.${who}` : `Role ${v.name} added.` };
}

/** Admins with the role keep the areas they have now, ticked one by one. */
export async function deleteConsoleRole(id: string): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  if (!UUID.test(id)) return { ok: false, message: "This role no longer exists." };
  const name = await db.transaction(async (tx) => {
    const [row] = await tx.delete(platformRole).where(eq(platformRole.id, id)).returning();
    if (!row) return null;
    await logPlatformActivity(tx, ctx, null, { action: "delete", entityType: "platform_role", entityId: id, summary: `Deleted console role ${row.name}`, before: row });
    return row.name;
  });
  if (!name) return { ok: false, message: "This role no longer exists." };
  return { ok: true, data: undefined, message: `Deleted ${name}. Admins who had it keep their areas.` };
}

/** Console Settings → Emails: send one sample to the signed-in Super Admin. */
export async function sendTestEmail(key: string): Promise<ActionResult> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const sample = sampleEmails().find((e) => e.key === key);
  if (!sample) return { ok: false, message: "Unknown email." };
  const r = await sendEmail({ ...sample.email, subject: `[Test] ${sample.email.subject}`, to: ctx.user.email, tag: `test_${key}` });
  return r.sent ? { ok: true, data: undefined, message: `Test sent to ${ctx.user.email}.` } : { ok: false, message: r.reason };
}
