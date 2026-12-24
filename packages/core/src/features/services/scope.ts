import "server-only";
import { isNull, sql, type SQL } from "drizzle-orm";
import { garageService } from "@bms-carvolf/database/schema";

/*
 * Which garage_service rows a garage offers. Its own, not deleted: rows with a service_master_id are
 * the copies CarVolf gave garages before they managed services themselves. Those stay in the table
 * for the estimates, job cards and invoices that use them and are never offered again, whoever
 * writes them (an older CarVolf-API, a backup taken before the change).
 */

/** The garage's own, not one of those copies. Goes with `liveInGarage(garageService, garageId, isOwnService)`. */
export const isOwnService: SQL = isNull(garageService.serviceMasterId);

/** Whether a service can go on a new line, for readers that also need the retired rows' names. */
export const isOffered = sql<boolean>`(${garageService.isActive} and ${garageService.deletedAt} is null and ${garageService.serviceMasterId} is null)`;
