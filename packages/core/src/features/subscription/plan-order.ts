import "server-only";
import { asc, sql } from "drizzle-orm";
import { plan } from "@bms-carvolf/database/schema";

/** The order of every plan list: infinite (internal) plans always last, then Display Order, then name. */
export const planOrder = [sql`(${plan.billingCycle} is not distinct from 'infinite')`, asc(plan.sortOrder), asc(plan.name)];
