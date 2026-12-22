import type { VehicleMasterStats } from "@bms-carvolf/core/features/platform/masters/vehicle-queries";
import { formatNumber } from "@bms-carvolf/utils/format";

export const VEHICLE_TABS = [
  { href: "/admin/master/vehicles", label: "Manufacturers" },
  { href: "/admin/master/vehicles/models", label: "Models" },
  { href: "/admin/master/vehicles/variants", label: "Variants" },
];

export function vehicleSummary(s: VehicleMasterStats) {
  return `${formatNumber(s.makes)} manufacturers · ${formatNumber(s.models)} models · ${formatNumber(s.variants)} variants · ${formatNumber(s.linkedVehicles)} garage vehicles linked`;
}
