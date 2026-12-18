import { apiRoute, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { addLine } from "@bms-carvolf/core/features/job-sheets/actions";
import type { AddLineInput } from "@bms-carvolf/core/features/job-sheets/schemas";

/**
 * POST /api/v1/job-cards/{id}/lines: one service, part, labour or other-charge line, through the
 * web's addLine (the job card's Add Service / Add Part / Add Labour). Bodies, amounts as rupee strings:
 *   { kind: "service", garageServiceId, quantity, unitPrice, discount?, parts?: [{ partId, quantity }] }
 *   { kind: "part", partId, quantity, unitPrice, discount? }            inventory part: reserves stock now
 *   { kind: "part", partId: "", description, quantity, unitPrice, taxRate, discount? }   outside part
 *   { kind: "labour" | "other", description, unitPrice, taxRate, discount? }
 * addLine's schema validates the body and drops unknown fields; the workflow checks the sheet is open.
 */
export const POST = apiRoute<{ id: string }>(async (request, _session, route) => {
  await assertCan("job_sheets", "edit");
  const id = idFromPath((await route.params).id);
  return fromAction(await addLine(id, (await readJson(request)) as AddLineInput));
});
