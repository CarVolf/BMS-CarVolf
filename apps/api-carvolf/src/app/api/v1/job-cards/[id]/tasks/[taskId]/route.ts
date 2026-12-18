import { z } from "zod";
import { apiRoute, ApiError, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { idFromPath } from "@bms-carvolf/core/features/job-sheets/api";
import { updateTask } from "@bms-carvolf/core/features/job-sheets/actions";
import { TASK_STATUSES } from "@bms-carvolf/core/features/job-sheets/schemas";

const body = z.object({ status: z.enum(TASK_STATUSES, { error: "Choose a task status." }) });

/** PATCH /api/v1/job-cards/{id}/tasks/{taskId} with { "status": "pending" | "in_progress" | "done" | "skipped" } */
export const PATCH = apiRoute<{ id: string; taskId: string }>(async (request, _session, route) => {
  await assertCan("job_sheets", "edit");
  const { id, taskId } = await route.params;
  const parsed = body.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the highlighted fields.", { status: [parsed.error.issues[0]?.message ?? "Choose a task status."] });
  return fromAction(await updateTask(idFromPath(id), idFromPath(taskId, "That item is no longer on the job card."), parsed.data.status));
});
