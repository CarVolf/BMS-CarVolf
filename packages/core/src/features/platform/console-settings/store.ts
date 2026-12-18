import "server-only";
import { eq, inArray } from "drizzle-orm";
import { db } from "../../../server/db";
import { platformSetting } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../../server/db/types";
import { parseAlertSettings, parseDocumentSettings, type AlertSettings, type DocumentSettings } from "../../settings/settings-schemas";
import { CONSOLE_KEYS, DEFAULT_PAYMENT_METHODS, parseNameList, parseTaxDefaults, type TaxDefault } from "./schemas";

/** Reads for Console Settings. Safe to call from garage code (defaults when nothing is saved). */
export async function readConsoleSetting(key: string, conn: DbOrTx = db): Promise<unknown> {
  const [row] = await conn.select({ value: platformSetting.value }).from(platformSetting).where(eq(platformSetting.key, key));
  return row?.value;
}

export async function writeConsoleSetting(tx: DbOrTx, key: string, value: unknown, userId: string) {
  await tx
    .insert(platformSetting)
    .values({ key, value, updatedBy: userId })
    .onConflictDoUpdate({ target: platformSetting.key, set: { value, updatedBy: userId, updatedAt: new Date() } });
}

export const paymentMethods = async (conn?: DbOrTx) => parseNameList(await readConsoleSetting(CONSOLE_KEYS.paymentMethods, conn), DEFAULT_PAYMENT_METHODS);
export const taxDefaults = async (conn?: DbOrTx): Promise<TaxDefault[]> => parseTaxDefaults(await readConsoleSetting(CONSOLE_KEYS.taxDefaults, conn));
/** Platform document terms: what garages without their own saved terms use. */
export const documentDefaults = async (conn?: DbOrTx): Promise<DocumentSettings> => parseDocumentSettings(await readConsoleSetting(CONSOLE_KEYS.documentDefaults, conn));
/** Platform alert defaults: what garages without their own saved alerts use. */
export const alertDefaults = async (conn?: DbOrTx): Promise<AlertSettings> => parseAlertSettings(await readConsoleSetting(CONSOLE_KEYS.alertDefaults, conn));

/** Every console setting at once, with who changed each last (Console Settings page). */
export async function allConsoleSettings() {
  const rows = await db
    .select({ key: platformSetting.key, value: platformSetting.value, updatedAt: platformSetting.updatedAt })
    .from(platformSetting)
    .where(inArray(platformSetting.key, Object.values(CONSOLE_KEYS)));
  const v = (k: string) => rows.find((r) => r.key === k)?.value;
  return {
    paymentMethods: parseNameList(v(CONSOLE_KEYS.paymentMethods), DEFAULT_PAYMENT_METHODS),
    taxDefaults: parseTaxDefaults(v(CONSOLE_KEYS.taxDefaults)),
    documentDefaults: parseDocumentSettings(v(CONSOLE_KEYS.documentDefaults)),
    alertDefaults: parseAlertSettings(v(CONSOLE_KEYS.alertDefaults)),
  };
}
