import { markWorkComplete } from "@bms-carvolf/core/features/job-sheets/actions";
import { jobCardStep } from "@bms-carvolf/core/features/job-sheets/api-actions";

/** POST /api/v1/job-cards/{id}/complete */
export const POST = jobCardStep(markWorkComplete);
