import { pauseWork } from "@bms-carvolf/core/features/job-sheets/actions";
import { jobCardStep } from "@bms-carvolf/core/features/job-sheets/api-actions";

/** POST /api/v1/job-cards/{id}/pause */
export const POST = jobCardStep(pauseWork);
