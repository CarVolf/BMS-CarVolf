import { z } from "zod";
import { registrationKey } from "./numbering";

/**
 * Indian field rules shared by forms (client) and server actions. Each schema both
 * validates and normalises, so the database only ever sees canonical values.
 */

/** Optional text: trims, and turns "" into undefined. */
export const optionalText = (max = 200) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const requiredText = (label: string, max = 200) =>
  z.string().trim().min(1, `Enter ${label}.`).max(max, `Keep ${label} under ${max} characters.`);

/** 10-digit Indian mobile, with or without +91 / 0 / spaces → E.164 (+919829012345). */
export const indianMobile = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, "").replace(/^(\+91|0091|91(?=\d{10}$)|0(?=\d{10}$))/, ""))
  .refine((v) => /^[6-9]\d{9}$/.test(v), "Enter a 10-digit mobile number starting with 6–9.")
  .transform((v) => `+91${v}`);

export const optionalIndianMobile = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(indianMobile.optional());

/** Any Indian number: mobile or landline with STD code ("0141 2345678", "+91 141 234 5678") → E.164. */
export const indianPhone = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s()-]/g, "").replace(/^(\+91|0091|91(?=\d{10}$)|0(?=\d{10}$))/, ""))
  .refine((v) => /^[1-9]\d{9}$/.test(v), "Enter a 10-digit mobile or a landline with its STD code.")
  .transform((v) => `+91${v}`);

export const optionalIndianPhone = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(indianPhone.optional());

/**
 * Display form of a stored Indian number: mobiles "+919829012345" → "98290 12345"; landlines
 * "+911412345678" → "01412345678" (the STD code length varies, so landlines aren't grouped).
 */
export function formatMobile(e164: string | null | undefined): string {
  if (!e164) return "";
  const d = e164.replace(/^\+91/, "");
  if (d.length !== 10) return e164;
  return /^[6-9]/.test(d) ? `${d.slice(0, 5)} ${d.slice(5)}` : `0${d}`;
}

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** GSTIN checksum (15th character), mod-36 over the first 14. */
export function gstinChecksumValid(gstin: string): boolean {
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(gstin[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

export const gstin = z
  .string()
  .trim()
  .toUpperCase()
  .refine(gstinChecksumValid, "Enter a valid 15-character GSTIN.");

export const optionalGstin = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v.toUpperCase() : undefined))
  .pipe(gstin.optional());

export const pan = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "Enter a valid 10-character PAN.");

export const optionalPan = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v.toUpperCase() : undefined))
  .pipe(pan.optional());

export const optionalPincode = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(z.string().regex(/^[1-9][0-9]{5}$/, "Enter a 6-digit PIN code.").optional());

export const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(z.email("Enter a valid email address.").optional());

/** Standard (RJ14UF9666) and Bharat series (26BH9666VV) registrations, normalised. */
const REG_STANDARD = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}$/;
const REG_BHARAT = /^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/;

export function isValidRegistration(value: string): boolean {
  const key = registrationKey(value);
  return REG_STANDARD.test(key) || REG_BHARAT.test(key);
}

export const registrationNumber = z
  .string()
  .trim()
  .refine(isValidRegistration, "Enter a registration like RJ14-UF-9666 or 26BH-9666-VV.")
  .transform((v) => formatRegistration(v));

/**
 * Canonical display form: state and RTO code together, then series, then number
 * ("rj14uf9666" → "RJ14-UF-9666", "mh12 1234" → "MH12-1234"); Bharat series as year and BH,
 * then number, then letters ("26bh9666vv" → "26BH-9666-VV"). Lookups and uniqueness use
 * registrationKey (letters and digits only), so the hyphens never matter there.
 */
export function formatRegistration(value: string): string {
  const key = registrationKey(value);
  const bh = key.match(/^([0-9]{2}BH)([0-9]{4})([A-Z]{1,2})$/);
  if (bh) return bh.slice(1).join("-");
  const std = key.match(/^([A-Z]{2}[0-9]{1,2})([A-Z]{0,3})([0-9]{1,4})$/);
  if (std) return std.slice(1).filter(Boolean).join("-");
  return key;
}

/** Calendar date string from the date picker ("2027-01-12"), optional. */
export const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(z.iso.date("Enter a valid date.").optional());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a record id sent by the browser is a UUID. Check before querying: a malformed id would
 * otherwise reach Postgres as a cast error (a 500) instead of a clean "no longer exists".
 */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** The answer for an id that isn't a UUID: the same as for a record that doesn't exist. */
export const GONE_RESULT = { ok: false as const, message: "This record no longer exists. Refresh the page." };
