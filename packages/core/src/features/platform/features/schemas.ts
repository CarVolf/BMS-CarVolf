import { z } from "zod";
import { ALWAYS_ON, isModuleKey, MODULE_GROUPS, MODULES, type ModuleKey } from "@bms-carvolf/config/modules";

/*
 * Garage Features: CarVolf can switch a module on or off for one garage regardless of its plan
 * (garage_module_override). Always-on modules (Overview, Garage Profile, Settings, Subscription)
 * can't be overridden.
 */

const moduleKey = z
  .string()
  .refine(isModuleKey, "Unknown module.")
  .refine((k) => !(ALWAYS_ON as string[]).includes(k), "This module is always on and can't be overridden.")
  .transform((k) => k as ModuleKey);

export const overrideSchema = z.object({
  garageId: z.uuid(),
  moduleKey,
  enabled: z.boolean(),
  reason: z.string().trim().min(3, "Enter why this garage gets a different setting from its plan.").max(300, "Keep the reason under 300 characters."),
});
export type OverrideInput = z.input<typeof overrideSchema>;

export const resetSchema = z.object({
  garageId: z.uuid(),
  moduleKey,
});
export type ResetInput = z.input<typeof resetSchema>;

export type OverrideState = "plan" | "on" | "off";

export type FeatureRow = {
  key: ModuleKey;
  label: string;
  release: number;
  alwaysOn: boolean;
  planDefault: boolean;
  override: { enabled: boolean; reason: string | null; updatedBy: string | null; updatedAt: Date } | null;
  effective: boolean;
  /** Set when none of the module's product lines is on: the line that would bring it. It can't open, whatever is set here. */
  lineOff: string | null;
};

/** The registry, grouped as the garage sidebar groups it. */
export function groupedModules() {
  return MODULE_GROUPS.map((g) => ({ ...g, modules: MODULES.filter((m) => m.group === g.key) })).filter((g) => g.modules.length > 0);
}

export const applySchema = z
  .object({
    garageId: z.uuid().nullable(), // null: every garage
    moduleKeys: z.array(moduleKey).min(1, "Choose a feature.").max(40),
    target: z.enum(["on", "off", "plan"]),
    reason: z.string().trim().max(300, "Keep the reason under 300 characters.").optional(),
  })
  .refine((v) => v.target === "plan" || (v.reason ?? "").length >= 3, { path: ["reason"], message: "Enter why, for the garages' activity logs." });
export type ApplyInput = z.input<typeof applySchema>;

/** Stock quantity tracking is a garage setting, switched per garage (never for every garage at once). */
export const stockTrackingSchema = z.object({
  garageId: z.uuid(),
  trackQuantity: z.boolean(),
  reason: z.string().trim().min(3, "Enter why, for the garage's activity log.").max(300, "Keep the reason under 300 characters."),
});
export type StockTrackingInput = z.input<typeof stockTrackingSchema>;
