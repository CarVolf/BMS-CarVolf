import "server-only";
import { connection } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../server/db";
import { documentSequence } from "@bms-carvolf/database/schema";
import { requireModule } from "../../server/auth/session";
import { sequencePeriod } from "../../lib/numbering";
import { numberPrefixes } from "../../server/db/sequence";
import { cachedTaxRates } from "../../server/reference-cache";
import { NUMBERING_SERIES, numberingRows } from "./numbering";
import { getAlertSettings, getDocumentSettings, getWorkflowSettings, workflowStepsInPlan } from "./settings-store";

export async function getSettingsData() {
  const ctx = await requireModule("settings");
  const g = ctx.garage.id;
  await connection(); // the current period depends on today's date: render at request time
  const now = new Date();
  const periods = [...new Set(NUMBERING_SERIES.map((s) => sequencePeriod(s.kind, now)))];

  const [rates, counters, documents, alerts, workflow, workflowInPlan, prefixes] = await Promise.all([
    cachedTaxRates(g),
    db
      .select({ kind: documentSequence.kind, period: documentSequence.period, nextValue: documentSequence.nextValue })
      .from(documentSequence)
      .where(and(eq(documentSequence.garageId, g), inArray(documentSequence.period, periods))),
    getDocumentSettings(g),
    getAlertSettings(g),
    getWorkflowSettings(g),
    workflowStepsInPlan(g),
    numberPrefixes(db, g),
  ]);

  return {
    ctx,
    rates,
    numbering: numberingRows(ctx.garage.code, counters, now, prefixes, ctx.garageModules),
    documents,
    alerts,
    workflow,
    workflowInPlan,
  };
}
