/**
 * Default checklists for inspections and QC (from the prototype's inspection and QC screens).
 * Keys are stored on inspection_item.section / condition / action and qc_check_item.section;
 * labels are display only. Garage-specific checklists can extend these later via settings.
 */

export type ChecklistComponent = { component: string; hint: string };
export type ChecklistSection = { key: string; label: string; hint: string; items: ChecklistComponent[] };

export const INSPECTION_SECTIONS: ChecklistSection[] = [
  {
    key: "exterior",
    label: "Exterior",
    hint: "Body, glass, mirrors and exterior parts.",
    items: [
      { component: "Front Bumper", hint: "Cracks, alignment, paint" },
      { component: "Rear Bumper", hint: "Cracks, alignment, paint" },
      { component: "Left Side Panel", hint: "Dents, scratches, paint" },
      { component: "Right Side Panel", hint: "Dents, scratches, paint" },
      { component: "Windshield & Glass", hint: "Cracks, chips, visibility" },
      { component: "Side Mirrors", hint: "Condition, adjustment, indicators" },
    ],
  },
  {
    key: "interior",
    label: "Interior",
    hint: "Cabin, seats, controls and safety equipment.",
    items: [
      { component: "Dashboard & Controls", hint: "Warning lights, switches, gauges" },
      { component: "Seats & Upholstery", hint: "Tears, stains, adjustment" },
      { component: "Seat Belts", hint: "Latching, retraction, wear" },
      { component: "Floor & Carpets", hint: "Wear, moisture, odour" },
      { component: "Infotainment", hint: "Display, audio, connectivity" },
    ],
  },
  {
    key: "engine_fluids",
    label: "Engine & Fluids",
    hint: "Fluid levels, leaks, belts and the battery.",
    items: [
      { component: "Engine Oil", hint: "Level, colour, leaks" },
      { component: "Coolant", hint: "Level, leaks, hoses" },
      { component: "Brake Fluid", hint: "Level, colour" },
      { component: "Power Steering Fluid", hint: "Level, leaks" },
      { component: "Belts & Hoses", hint: "Cracks, tension, wear" },
      { component: "Battery", hint: "Terminals, charge, mounting" },
    ],
  },
  {
    key: "brakes",
    label: "Brakes",
    hint: "Pads, discs and the handbrake.",
    items: [
      { component: "Front Brake Pads", hint: "Thickness, wear pattern" },
      { component: "Rear Brake Pads / Shoes", hint: "Thickness, wear pattern" },
      { component: "Brake Discs & Drums", hint: "Scoring, warping" },
      { component: "Handbrake", hint: "Travel, holding" },
    ],
  },
  {
    key: "tyres_wheels",
    label: "Tyres & Wheels",
    hint: "Tread, pressure, sidewalls and the spare.",
    items: [
      { component: "Front Left Tyre", hint: "Tread depth, pressure, sidewall" },
      { component: "Front Right Tyre", hint: "Tread depth, pressure, sidewall" },
      { component: "Rear Tyres", hint: "Tread depth, pressure, sidewall" },
      { component: "Spare Wheel & Tools", hint: "Pressure, jack, wrench" },
    ],
  },
  {
    key: "suspension_steering",
    label: "Suspension & Steering",
    hint: "Shocks, bushings, steering play and alignment.",
    items: [
      { component: "Shock Absorbers", hint: "Leaks, bounce" },
      { component: "Steering Response", hint: "Play, noise, alignment" },
      { component: "Suspension Bushings", hint: "Cracks, looseness" },
      { component: "Wheel Alignment", hint: "Pull, uneven tyre wear" },
    ],
  },
  {
    key: "electrical_lights",
    label: "Electrical & Lights",
    hint: "Lights, horn, wipers and indicators.",
    items: [
      { component: "Headlights", hint: "Low / high beam, alignment" },
      { component: "Tail & Brake Lights", hint: "Function, lens condition" },
      { component: "Indicators & Hazards", hint: "Function, flash rate" },
      { component: "Horn", hint: "Function, tone" },
      { component: "Wipers & Washers", hint: "Blade condition, spray" },
    ],
  },
  {
    key: "ac_hvac",
    label: "AC & HVAC",
    hint: "Cooling, airflow, filter and compressor.",
    items: [
      { component: "Cooling Performance", hint: "Vent temperature" },
      { component: "Blower & Vents", hint: "Speeds, airflow direction" },
      { component: "Cabin Filter", hint: "Dust, blockage" },
      { component: "Compressor & Gas", hint: "Noise, pressure, leaks" },
    ],
  },
];

export const CUSTOM_SECTION = { key: "custom", label: "Other" } as const;

export function inspectionSectionLabel(key: string): string {
  return INSPECTION_SECTIONS.find((s) => s.key === key)?.label ?? (key === CUSTOM_SECTION.key ? CUSTOM_SECTION.label : key);
}

export const INSPECTION_ACTIONS = {
  no_action: "No Action",
  polish_repair: "Polish / Repair",
  replace: "Replace",
  dent_repair: "Dent Repair",
  repair: "Repair",
  tighten: "Tighten",
  clean_treat: "Clean / Treat",
  top_up: "Top Up",
  adjust: "Adjust",
  monitor: "Monitor",
} as const;
export type InspectionAction = keyof typeof INSPECTION_ACTIONS;

/** Actions that become a job card task. "monitor" becomes a recommendation instead. */
export function actionCreatesTask(action: string | null | undefined): boolean {
  return !!action && action !== "no_action" && action !== "monitor";
}

/** Picking a condition preselects the result and the action (Worn → Attention, Replace). */
export const INSPECTION_CONDITIONS = {
  good: { label: "Good", result: "ok", action: "no_action" },
  scratched: { label: "Scratched", result: "attention", action: "polish_repair" },
  dent: { label: "Dent", result: "issue", action: "dent_repair" },
  worn: { label: "Worn", result: "attention", action: "replace" },
  cracked: { label: "Cracked", result: "issue", action: "replace" },
  leaking: { label: "Leaking", result: "issue", action: "repair" },
  loose: { label: "Loose", result: "attention", action: "tighten" },
  damaged: { label: "Damaged", result: "issue", action: "replace" },
  corroded: { label: "Corroded", result: "attention", action: "clean_treat" },
  low: { label: "Low", result: "attention", action: "top_up" },
} as const satisfies Record<string, { label: string; result: "ok" | "attention" | "issue"; action: InspectionAction }>;
export type InspectionCondition = keyof typeof INSPECTION_CONDITIONS;

/** Task title for an actioned inspection item: "Replace · Front Brake Pads". */
export function taskTitle(action: string, component: string): string {
  return `${INSPECTION_ACTIONS[action as InspectionAction] ?? action} · ${component}`;
}

// ---------- QC ----------

export type QcSection = { key: string; label: string; items: string[] };

export const QC_SECTIONS: QcSection[] = [
  {
    key: "engine_mechanical",
    label: "Engine & Mechanical",
    items: ["Oil level", "Engine noise", "Fluid levels (coolant, brake, washer)", "Drive belt condition", "No leaks after test run"],
  },
  {
    key: "brakes_suspension",
    label: "Brakes & Suspension",
    items: ["Brake pad thickness", "Brake pedal feel", "Suspension travel", "Wheel nut torque"],
  },
  {
    key: "electrical",
    label: "Electrical & Lights",
    items: ["All lights working", "Horn and wipers", "No warning lights on dashboard"],
  },
  {
    key: "road_test",
    label: "Road Test",
    items: ["Steering straight, no pull", "Gear shifts smooth", "No abnormal noise or vibration"],
  },
  {
    key: "finish",
    label: "Finish & Handover",
    items: ["Replaced parts kept for customer", "Interior and exterior clean", "Work matches the job card"],
  },
];

export function qcSectionLabel(key: string): string {
  return QC_SECTIONS.find((s) => s.key === key)?.label ?? key;
}

/** Fuel level is no longer recorded; kept only so GET /api/v1/options/job-card still returns fuelLevels to older app builds. */
export const FUEL_LEVELS = { empty: "Empty", quarter: "¼", half: "½", three_quarter: "¾", full: "Full" } as const;
export const JOB_SOURCES = { walk_in: "Walk-in", appointment: "Appointment", pick_up: "Pick-Up", tow_in: "Tow-In" } as const;
export const INSPECTION_TYPES = {
  pre_service: "Pre-Service",
  insurance_survey: "Insurance Survey",
  pre_delivery: "Pre-Delivery",
  diagnostics: "Diagnostics",
  full: "Full",
} as const;
export const RWR_REASONS = {
  cost_too_high: "Cost too high",
  repair_elsewhere: "Repairing elsewhere",
  diagnosis_only: "Diagnosis only",
  parts_unavailable: "Parts unavailable",
  time_too_long: "Takes too long",
  other: "Other",
} as const;
/** Why a completed job card is reopened. "Other" asks for the reason in the person's own words. */
export const REOPEN_REASONS = {
  issue_not_fixed: "Issue not fixed",
  failed_test_drive: "Problem found on test drive",
  customer_added_work: "Customer asked for more work",
  job_card_correction: "Job card needs correcting",
  other: "Other",
} as const;

/** Labour and other charges offered first wherever one is added (Job Card, Estimate, Invoice); any other text can be typed. */
export const CHARGE_PRESETS = ["Labour Charge", "General Check-Up", "Other Charge"] as const;
