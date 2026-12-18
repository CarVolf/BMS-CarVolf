import type { ApplyInput } from "@bms-carvolf/core/features/platform/features/schemas";

/** The body of a feature change, shaped for applyModuleStateAction; its schema checks every value. */
export function changeOf(body: Record<string, unknown>): Omit<ApplyInput, "garageId"> {
  return {
    moduleKeys: Array.isArray(body.moduleKeys) ? (body.moduleKeys as string[]) : [],
    target: body.target as ApplyInput["target"],
    reason: typeof body.reason === "string" ? body.reason : undefined,
  };
}
