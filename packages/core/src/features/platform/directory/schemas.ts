import { z } from "zod";

/**
 * The console's customer directory: the vehicles and customers every garage added, for CarVolf
 * Super Admins (docs/security/rbac-permission-matrix.md → Directory). Pure: shared by the server
 * and the forms.
 */

/** How long one directory grant lasts once a Super Admin gives a reason. */
export const DIRECTORY_GRANT_MINUTES = 60;

/** The directory lists never show more than this many rows a page (no bulk copying). */
export const DIRECTORY_MAX_PAGE_SIZE = 50;

/** Vehicles named beside each customer in the list; the profile has the rest. */
export const DIRECTORY_LINKED_VEHICLES = 3;

export const DIRECTORY_TABS = ["customers", "vehicles"] as const;
export type DirectoryTab = (typeof DIRECTORY_TABS)[number];

export const openDirectorySchema = z.object({
  reason: z.string().trim().min(5, "Say why you need the directory, e.g. the support ticket.").max(500, "Keep it under 500 characters."),
});
export type OpenDirectoryInput = z.input<typeof openDirectorySchema>;

/** Filters on both lists: a garage, and the search box. */
export type DirectoryFilters = { garageId?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseDirectoryFilters(sp: Record<string, string | string[] | undefined>): DirectoryFilters {
  const garage = Array.isArray(sp.garage) ? sp.garage[0] : sp.garage;
  return { garageId: garage && UUID.test(garage) ? garage : undefined };
}

export function parseDirectoryTab(sp: Record<string, string | string[] | undefined>): DirectoryTab {
  const tab = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab;
  return tab === "vehicles" ? "vehicles" : "customers";
}

/**
 * A mobile number for the lists, with the middle hidden: "+919829012345" → "98•••••345". Full
 * numbers appear only on a customer's profile, where each view is logged.
 */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const digits = e164.replace(/\D/g, "");
  const local = digits.length > 10 ? digits.slice(-10) : digits;
  if (local.length < 6) return "•".repeat(local.length);
  return `${local.slice(0, 2)}${"•".repeat(local.length - 5)}${local.slice(-3)}`;
}
