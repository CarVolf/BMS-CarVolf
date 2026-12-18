import { resumeWork } from "@bms-carvolf/core/features/job-sheets/actions";
import { jobCardStep } from "@bms-carvolf/core/features/job-sheets/api-actions";

/** POST /api/v1/job-cards/{id}/resume */
export const POST = jobCardStep(resumeWork);
