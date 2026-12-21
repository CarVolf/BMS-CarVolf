import { z } from "zod";
import { optionalEmail, optionalIndianMobile, optionalText } from "../../lib/validation";

/** Replacing a temporary password from CarVolf with the person's own. */
export const changePasswordSchema = z
  .object({
    current: z.string().min(1, "Enter the temporary password you signed in with."),
    password: z.string().min(8, "Use at least 8 characters.").max(128, "Keep it under 128 characters."),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "The passwords don't match." })
  .refine((v) => v.password !== v.current, { path: ["password"], message: "Choose a password different from the temporary one." });
export type ChangePasswordInput = z.input<typeof changePasswordSchema>;

/**
 * My Profile: the signed-in person's own name, mobile and recovery email. The sign-in email is
 * their ID and isn't edited here; the recovery email must be a different address.
 */
export const GENDERS = ["male", "female", "other", "unspecified"] as const;
export const GENDER_LABELS: Record<(typeof GENDERS)[number], string> = { male: "Male", female: "Female", other: "Other", unspecified: "Prefer Not to Say" };

/** Date of birth: a real past date, at least 14 years ago. */
const dateOfBirth = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined)
  .refine((v) => !v || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))), "Pick a date.")
  .refine((v) => {
    if (!v) return true;
    const d = new Date(v);
    const limit = new Date();
    limit.setFullYear(limit.getFullYear() - 14);
    return d.getFullYear() >= 1900 && d <= limit;
  }, "Enter a date of birth at least 14 years ago.");

/** Personal details shared by My Profile and Admin Users. */
export const personalShape = {
  dateOfBirth,
  gender: z.enum(GENDERS).optional().or(z.literal("").transform(() => undefined)),
  department: optionalText(80),
  bio: optionalText(500),
};

export const profileSchema = z.object({
  name: z.string().trim().min(2, "Enter your full name.").max(120, "Keep the name under 120 characters."),
  phone: optionalIndianMobile,
  recoveryEmail: optionalEmail,
  ...personalShape,
});

export const SAME_AS_SIGN_IN = "Use a different email from the one you sign in with.";
export type ProfileInput = z.input<typeof profileSchema>;

/** My Profile → Change Password. */
export const passwordChangeSchema = z
  .object({
    current: z.string().min(1, "Enter your current password."),
    password: z.string().min(8, "Use at least 8 characters.").max(128, "Keep it under 128 characters."),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "The passwords don't match." })
  .refine((v) => v.password !== v.current, { path: ["password"], message: "Choose a password different from your current one." });
export type PasswordChangeInput = z.input<typeof passwordChangeSchema>;

/** Forgot Password: the sign-in email to send a reset link to. */
export const forgotPasswordSchema = z.object({
  email: z.string().trim().min(1, "Enter your sign-in email.").max(254, "That email is too long.").email("Enter a valid email address."),
});
export type ForgotPasswordInput = z.input<typeof forgotPasswordSchema>;
