import { apiRoute, ApiError } from "@bms-carvolf/core/server/api/handler";
import { createdFrom } from "@bms-carvolf/core/server/api/forms";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { addInspectionPointToSheet } from "@bms-carvolf/core/features/job-sheets/actions";

/**
 * POST /api/v1/job-cards/{id}/inspection-points as multipart/form-data: title, result
 * ("ok" | "attention" | "issue"), note (optional) and photo (optional image file), through the web's
 * addInspectionPointToSheet, which checks the image and stores it. 201 { id }.
 */
export const POST = apiRoute<{ id: string }>(async (request, _session, route) => {
  await assertCan("job_sheets", "edit");
  const id = idFromPath((await route.params).id);
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
    throw new ApiError(400, "invalid_request", "Send the inspection point as multipart/form-data.");
  }
  const form = await request.formData().catch(() => null);
  if (!form) throw new ApiError(400, "invalid_request", "Send the inspection point as multipart/form-data.");
  return createdFrom(await addInspectionPointToSheet(id, form));
});
