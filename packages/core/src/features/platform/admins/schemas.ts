import { z } from "zod";
import { PLATFORM_AREAS, type PlatformArea } from "@bms-carvolf/config/modules";
import { optionalEmail, optionalIndianMobile } from "../../../lib/validation";
import { personalShape } from "../../account/schemas";

export const ADMIN_ROLES = ["super_admin", "admin"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];
export const ADMIN_ROLE_LABELS: Record<AdminRole, string> = { super_admin: "Super Admin", admin: "Admin" };

export const ADMIN_STATUSES = ["active", "invited", "disabled"] as const;
export type AdminStatus = (typeof ADMIN_STATUSES)[number];

const AREA_KEYS = PLATFORM_AREAS.map((a) => a.key) as [PlatformArea, ...PlatformArea[]];
export const AREA_LABELS = Object.fromEntries(PLATFORM_AREAS.map((a) => [a.key, a.label])) as Record<PlatformArea, string>;

/** Mobile and recovery email: how CarVolf reaches an admin and confirms it's them before a reset. */
const contactShape = {
  phone: optionalIndianMobile,
  recoveryEmail: optionalEmail,
};
export const SAME_AS_SIGN_IN = "Use a different email from the sign-in email.";

const accessShape = {
  role: z.enum(ADMIN_ROLES, { message: "Choose a role." }),
  /** Console role (Console Settings → Roles) an Admin's areas come from; "" = ticked one by one. */
  platformRoleId: z
    .string()
    .optional()
    .transform((v) => v || null)
    .pipe(z.uuid("Choose a console role from the list.").nullable()),
  areas: z.array(z.enum(AREA_KEYS)),
};
function requireAreas(v: { role: AdminRole; areas: PlatformArea[]; platformRoleId: string | null }, ctx: z.RefinementCtx) {
  if (v.role === "admin" && !v.platformRoleId && v.areas.length === 0) ctx.addIssue({ code: "custom", path: ["areas"], message: "Choose a console role, or at least one area." });
}
// Super Admins open every area; an explicit list would only drift. The server fills a role's areas.
const normaliseAreas = <T extends { role: AdminRole; areas: PlatformArea[]; platformRoleId: string | null }>(v: T): T => ({
  ...v,
  platformRoleId: v.role === "super_admin" ? null : v.platformRoleId,
  areas: v.role === "super_admin" ? [] : [...new Set(v.areas)].sort(),
});

export const inviteAdminSchema = z
  .object({
    name: z.string().trim().min(1, "Enter their name.").max(80, "Keep the name under 80 characters."),
    email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.")),
    ...contactShape,
    ...accessShape,
  })
  .superRefine(requireAreas)
  .refine((v) => !v.recoveryEmail || v.recoveryEmail !== v.email, { path: ["recoveryEmail"], message: SAME_AS_SIGN_IN })
  .transform(normaliseAreas);
export type InviteAdminInput = z.input<typeof inviteAdminSchema>;

export const updateAdminSchema = z
  .object({
    /** Left out: the name stays as it is. */
    name: z.string().trim().min(1, "Enter their name.").max(80, "Keep the name under 80 characters.").optional(),
    ...contactShape,
    ...personalShape,
    ...accessShape,
  })
  .superRefine(requireAreas)
  .transform(normaliseAreas);
export type UpdateAdminInput = z.input<typeof updateAdminSchema>;

/**
 * Role and areas only (the Console app): the person's name and personal details are kept as they are, so the phone
 * never needs them.
 */
export const updateAdminAccessSchema = z.object(accessShape).superRefine(requireAreas).transform(normaliseAreas);
export type UpdateAdminAccessInput = z.input<typeof updateAdminAccessSchema>;

/** Shown once after an invite or resend. `url` is null when they already have a password. */
export type InviteLink = { url: string | null; message: string };
