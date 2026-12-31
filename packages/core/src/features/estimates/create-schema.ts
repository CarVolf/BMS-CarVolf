import { z } from "zod";
import { serviceOrderSchema } from "../check-in/schemas";
import { checkParty, partyShape } from "../job-sheets/create-schema";
import { checkLines, linesShape } from "./schemas";

/**
 * Create Estimate from a vehicle: the visit fields Create Job Card uses, without its engineer and
 * expected delivery (those belong to the job card that approval opens), then the builder's lines.
 */
export const createEstimateSchema = serviceOrderSchema
  .omit({ engineerStaffId: true })
  .extend({ ...linesShape, ...partyShape, intent: z.enum(["draft", "send"]) })
  .superRefine((v, ctx) => {
    checkLines(v, ctx, { noun: "estimate", requireOne: true });
    checkParty(v, ctx);
  });

export type CreateEstimateInput = z.input<typeof createEstimateSchema>;
