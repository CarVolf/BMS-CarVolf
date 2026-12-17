import { can } from "@bms-carvolf/authorization/access";
import type { GarageContext } from "../../server/auth/session";

/**
 * The customer list (Vehicles & Customers → Customers) is for CarVolf Super Admins only (since
 * 17 Dec 2026). Garage roles reach a customer only through their vehicle (the owner link), so
 * their menu reads "Vehicles" and the list redirects them to /vehicles. Customer records, owner
 * links and profiles are unchanged; this only decides who sees the list.
 */
export function seesCustomerList(ctx: Pick<GarageContext, "platform" | "access">): boolean {
  return ctx.platform?.role === "super_admin" && can(ctx.access, "customers", "view");
}
