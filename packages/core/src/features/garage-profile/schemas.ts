import { z } from "zod";
import { optionalEmail, optionalGstin, optionalIndianPhone, optionalPan, optionalText, requiredText } from "../../lib/validation";
import { GARAGE_TYPES } from "../platform/garages/schemas";
import { DEFAULT_HOURS, optionalWebsite, parseHours, type BusinessHours } from "../settings/settings-schemas";

export const SERVICES_OFFERED = [
  "General Service",
  "Mechanical Repair",
  "Body Shop & Paint",
  "Car Detailing",
  "Electrical Work",
  "AC Service",
  "Scanning & Diagnostics",
  "Wheel Alignment",
  "Tyres & Batteries",
  "Insurance Claims",
  "Pick & Drop",
  "Denting",
] as const;
export type ServiceOffered = (typeof SERVICES_OFFERED)[number];

/**
 * Social links. Each box takes a full link to the profile, kept as pasted (it must be on that
 * site), or just the username, from which the link is built with `base`. Google Maps has no
 * usernames, so it takes the link only.
 */
export const SOCIAL_LINKS = [
  { key: "facebook", label: "Facebook", base: "https://www.facebook.com/", domains: ["facebook.com", "fb.com"], placeholder: "Username or facebook.com/… link" },
  { key: "instagram", label: "Instagram", base: "https://www.instagram.com/", domains: ["instagram.com"], placeholder: "Username or instagram.com/… link" },
  { key: "youtube", label: "YouTube", base: "https://www.youtube.com/@", domains: ["youtube.com", "youtu.be"], placeholder: "Username or youtube.com/… link" },
  { key: "x", label: "X (Twitter)", base: "https://x.com/", domains: ["x.com", "twitter.com"], placeholder: "Username or x.com/… link" },
  { key: "linkedin", label: "LinkedIn", base: "https://www.linkedin.com/company/", domains: ["linkedin.com"], placeholder: "Username or linkedin.com/… link" },
  { key: "googleMaps", label: "Google Maps", base: null, domains: ["google.com", "google.co.in", "goo.gl", "maps.app.goo.gl"], placeholder: "maps.app.goo.gl/… link" },
] as const;
export type SocialKey = (typeof SOCIAL_LINKS)[number]["key"];

/** "https://www.facebook.com/" → "facebook.com/". */
export const socialPrefix = (base: string) => base.replace(/^https:\/\/(www\.)?/, "");

/** What the form shows for a saved link: the username when it was built from one, else the link. */
export function socialHandle(base: string | null, url: string | undefined | null): string {
  if (!url) return "";
  if (!base) return url;
  const rest = url.startsWith(base) ? url.slice(base.length) : null;
  return rest && HANDLE.test(rest) ? rest : url;
}

const HANDLE = /^[A-Za-z0-9._-]{1,100}$/;
const looksLikeLink = (v: string) => /^https?:\/\//i.test(v) || /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(v);

/** A pasted link → "https://…" if it is on one of `domains`; else null. */
function linkOn(v: string, domains: readonly string[]): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!domains.some((d) => host === d || host.endsWith(`.${d}`))) return null;
    u.protocol = "https:";
    return u.toString();
  } catch {
    return null;
  }
}

/** One social box: a full link on the site (kept), or a username (link built); "" → undefined. */
const socialField = (link: (typeof SOCIAL_LINKS)[number]) =>
  z
    .string()
    .trim()
    .optional()
    .transform((v, ctx) => {
      if (!v) return undefined;
      if (looksLikeLink(v) || !link.base) {
        const url = linkOn(v, link.domains);
        if (!url) ctx.addIssue({ code: "custom", message: `Paste a ${link.label} link${link.base ? ", or just the username" : ""}.` });
        return url ?? undefined;
      }
      const handle = v.replace(/^@/, "");
      if (!HANDLE.test(handle)) ctx.addIssue({ code: "custom", message: `Usernames use letters, numbers, dots, dashes or underscores. Or paste the full ${link.label} link.` });
      return `${link.base}${handle}`;
    });

const linkOf = (key: SocialKey) => SOCIAL_LINKS.find((l) => l.key === key)!;

export const PREFERENCES = [
  { key: "publicListing", label: "Public Listing", help: "Show this garage in the CarVolf directory." },
  { key: "onlineBookings", label: "Online Bookings", help: "Let customers request appointments online." },
  { key: "showPrices", label: "Service Prices", help: "Show your service prices to customers before they book. Off: they see the services without prices." },
  { key: "whatsapp", label: "WhatsApp Updates", help: "Send job and invoice updates on WhatsApp." },
  { key: "pickDrop", label: "Pick & Drop", help: "Offer vehicle pickup and drop to customers." },
] as const;
export type PreferenceKey = (typeof PREFERENCES)[number]["key"];

export type OwnerDetails = { name?: string; phone?: string; email?: string; designation?: string };

export type GarageProfileJson = {
  owner: OwnerDetails;
  services: ServiceOffered[];
  hours: BusinessHours;
  social: Record<SocialKey, string | undefined>;
  preferences: Record<PreferenceKey, boolean>;
};

export const DEFAULT_PREFERENCES: Record<PreferenceKey, boolean> = { publicListing: true, onlineBookings: false, showPrices: false, whatsapp: true, pickDrop: false };

/** Read garage.profile tolerantly: unknown or malformed values fall back to defaults. */
export function parseGarageProfile(value: unknown): GarageProfileJson {
  const src = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const services = Array.isArray(src.services)
    ? src.services.filter((s): s is ServiceOffered => (SERVICES_OFFERED as readonly string[]).includes(s as string))
    : [];
  const socialSrc = (src.social && typeof src.social === "object" ? src.social : {}) as Record<string, unknown>;
  const ownerSrc = (src.owner && typeof src.owner === "object" ? src.owner : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const prefSrc = (src.preferences && typeof src.preferences === "object" ? src.preferences : {}) as Record<string, unknown>;
  return {
    owner: { name: str(ownerSrc.name), phone: str(ownerSrc.phone), email: str(ownerSrc.email), designation: str(ownerSrc.designation) },
    services,
    hours: src.hours ? parseHours(src.hours) : DEFAULT_HOURS,
    social: Object.fromEntries(SOCIAL_LINKS.map(({ key }) => [key, typeof socialSrc[key] === "string" && socialSrc[key] ? socialSrc[key] : undefined])) as GarageProfileJson["social"],
    preferences: Object.fromEntries(
      PREFERENCES.map(({ key }) => [key, typeof prefSrc[key] === "boolean" ? prefSrc[key] : DEFAULT_PREFERENCES[key]]),
    ) as GarageProfileJson["preferences"],
  };
}

const optionalYear = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? Number(v) : undefined))
  .pipe(
    z
      .number({ error: "Enter a year, e.g. 2012." })
      .int("Enter a year, e.g. 2012.")
      .min(1900, "Enter a year after 1900.")
      .refine((y) => y <= new Date().getFullYear(), "The year can't be in the future.")
      .optional(),
  );

export const garageProfileSchema = z.object({
  /** Changes go to CarVolf approval. */
  name: requiredText("the garage name", 120),
  tagline: optionalText(120),
  description: optionalText(500),
  phone: optionalIndianPhone,
  email: optionalEmail,
  website: optionalWebsite,
  establishedYear: optionalYear,
  businessType: z.enum(GARAGE_TYPES, "Choose the business type."),
  /** Tax details, printed on tax invoices. Legal name and PAN save directly. */
  legalName: optionalText(160),
  pan: optionalPan,
  /** Changes go to CarVolf approval, like the name. */
  gstin: optionalGstin,
  owner: z.object({ name: optionalText(120), phone: optionalIndianPhone, email: optionalEmail, designation: optionalText(80) }),
  social: z.object({
    facebook: socialField(linkOf("facebook")),
    instagram: socialField(linkOf("instagram")),
    youtube: socialField(linkOf("youtube")),
    x: socialField(linkOf("x")),
    linkedin: socialField(linkOf("linkedin")),
    googleMaps: socialField(linkOf("googleMaps")),
  }),
  preferences: z.object({ publicListing: z.boolean(), onlineBookings: z.boolean(), showPrices: z.boolean().default(false), whatsapp: z.boolean(), pickDrop: z.boolean() }),
});
export type GarageProfileInput = z.input<typeof garageProfileSchema>;
export type GarageProfileValues = z.output<typeof garageProfileSchema>;

/** Days left until a date, never negative. */
export function daysLeft(until: Date | string, now = new Date()): number {
  return Math.max(0, Math.ceil((new Date(until).getTime() - now.getTime()) / 864e5));
}
