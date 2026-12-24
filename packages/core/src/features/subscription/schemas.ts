import { z } from "zod";
import { PAID_CYCLES } from "./rules";

/** Garage-side Switch Plan; shared by the plan cards (client) and the action (server). */
export const switchPlanSchema = z.object({
  planId: z.uuid("Choose a plan."),
  cycle: z.enum(PAID_CYCLES),
});
export type SwitchPlanInput = z.input<typeof switchPlanSchema>;
