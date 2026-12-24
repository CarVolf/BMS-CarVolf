/**
 * Demo data for the demo garage (CVG001 · Main Branch · Jaipur): 20 customers, 26 vehicles,
 * six months of finished visits and open work at every stage, built through the real
 * services so numbering, ledgers, stock, timelines and notifications stay consistent.
 * Development only: refuses NODE_ENV=production and any DATABASE_URL that isn't localhost.
 *
 * Usage: npm run db:demo   (after npm run db:seed; reads .env.local / .env)
 *
 * Runs once per garage: the garage_setting row `demo_data_loaded` marks the batch. To load it
 * again, reset the local database: stop db:local, delete .data/pglite, then run db:local,
 * db:migrate, db:seed and db:demo.
 *
 * Backdating: each step runs in its own transaction at real time and records its time window.
 * At the end, every CVG001 row stamped inside a step's window is shifted to that step's target
 * time (one CASE per timestamp column), so the visit order, document numbers and ledgers stay
 * as the services wrote them. Steps run oldest first, so numbers are allocated in date order.
 */
import { config } from "dotenv";
config({ path: [".env.local", ".env"] });

import type { Tx } from "@bms-carvolf/core/server/db/types";
import type { ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import type { EstimateLineDraft } from "@bms-carvolf/core/features/estimates/schemas";
import type { InspectionItemValues } from "@bms-carvolf/core/features/inspections/schemas";
import type { GatePassInput } from "@bms-carvolf/core/features/delivery/schemas";
import type { PaymentMethod } from "@bms-carvolf/core/features/payments/service";
import type { InvoiceLineDraft } from "@bms-carvolf/core/features/invoices/schemas";

const MARKER = "demo_data_loaded";
const IST = "+05:30";

function assertSafeTarget() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to load demo data with NODE_ENV=production.");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to load demo data into ${host}: DATABASE_URL must point at localhost.`);
}

// ---------- Content ----------

type CustomerSpec = {
  key: string;
  name: string;
  phone: string;
  type: "individual" | "business" | "fleet";
  gstinBase?: string; // first 14 characters; the checksum is computed
  email?: string;
  address: string;
  area: string;
  pincode: string;
  state?: "RJ" | "MH";
  city?: string;
  channel: "whatsapp" | "phone" | "email" | "sms";
  tags?: string[];
  notes?: string;
  contact?: string;
};

const CUSTOMERS: CustomerSpec[] = [
  { key: "rajesh", name: "Rajesh Sharma", phone: "9829145670", type: "individual", email: "rajesh.sharma@gmail.com", address: "B-42, Shanti Path", area: "Vaishali Nagar", pincode: "302021", channel: "whatsapp", tags: ["Regular"] },
  { key: "sunita", name: "Sunita Agarwal", phone: "9414078231", type: "individual", address: "7/112, Sector 7", area: "Malviya Nagar", pincode: "302017", channel: "whatsapp" },
  { key: "vikram", name: "Vikram Singh Rathore", phone: "9783012456", type: "individual", email: "vsrathore@outlook.com", address: "C-19, Ashok Marg", area: "C-Scheme", pincode: "302001", channel: "phone", tags: ["VIP"] },
  { key: "neha", name: "Neha Khandelwal", phone: "9001234786", type: "individual", address: "112/45, Kaveri Path", area: "Mansarovar", pincode: "302020", channel: "whatsapp" },
  { key: "amit", name: "Amit Choudhary", phone: "8890456123", type: "individual", address: "Plot 23, Gokul Vatika", area: "Jagatpura", pincode: "302017", channel: "whatsapp" },
  { key: "pooja", name: "Pooja Jain", phone: "9928374615", type: "individual", email: "pooja.jain84@gmail.com", address: "D-8, Moti Marg", area: "Raja Park", pincode: "302004", channel: "email" },
  { key: "mohit", name: "Mohit Saini", phone: "7597123408", type: "individual", address: "45, Shivaji Nagar", area: "Sodala", pincode: "302006", channel: "whatsapp" },
  { key: "kavita", name: "Kavita Meena", phone: "9460987215", type: "individual", address: "88/202, Haldighati Marg", area: "Pratap Nagar", pincode: "302033", channel: "sms" },
  { key: "arvind", name: "Arvind Gupta", phone: "9314567820", type: "individual", email: "arvind.gupta@yahoo.co.in", address: "A-5, Kanti Chandra Road", area: "Bani Park", pincode: "302016", channel: "phone", tags: ["Regular"] },
  { key: "deepak", name: "Deepak Yadav", phone: "6350289174", type: "individual", address: "17, Krishna Colony", area: "Sanganer", pincode: "302029", channel: "whatsapp" },
  { key: "ritu", name: "Ritu Bansal", phone: "9887654310", type: "individual", address: "F-301, Mahima Elanza", area: "Durgapura, Tonk Road", pincode: "302018", channel: "whatsapp" },
  { key: "sandeep", name: "Sandeep Kumawat", phone: "8003456192", type: "individual", address: "62, Gurunanakpura", area: "Jhotwara", pincode: "302012", channel: "phone" },
  { key: "anil", name: "Anil Mathur", phone: "9829567134", type: "individual", address: "14, Gandhi Path", area: "Shyam Nagar", pincode: "302019", channel: "whatsapp" },
  { key: "shalini", name: "Shalini Verma", phone: "7014523689", type: "individual", email: "shalini.v@gmail.com", address: "B-210, Sector 3", area: "Nirman Nagar", pincode: "302019", channel: "email" },
  { key: "harish", name: "Harish Purohit", phone: "9413298756", type: "individual", address: "Sector 6, Plot 41", area: "Vidyadhar Nagar", pincode: "302039", channel: "whatsapp" },
  { key: "gaurav", name: "Gaurav Tiwari", phone: "9636278145", type: "individual", address: "Shop 9, Ajmer Road", area: "Bhankrota", pincode: "302026", channel: "whatsapp" },
  {
    key: "marudhar",
    name: "Marudhar Logistics Pvt Ltd",
    phone: "9414112233",
    type: "fleet",
    gstinBase: "08AAGCM4512K1Z",
    email: "fleet@marudharlogistics.in",
    address: "F-87, Road No. 9",
    area: "VKI Area",
    pincode: "302013",
    channel: "email",
    tags: ["Fleet", "Credit 14 days"],
    contact: "Manoj Bhati",
    notes: "Fleet account. Contact: Manoj Bhati (fleet manager). Bills on 14-day credit.",
  },
  {
    key: "pinkcity",
    name: "Pink City Tours & Travels",
    phone: "9828055661",
    type: "business",
    gstinBase: "08AAJFP7821L1Z",
    email: "accounts@pinkcitytours.in",
    address: "202, Ganpati Plaza, MI Road",
    area: "MI Road",
    pincode: "302001",
    channel: "whatsapp",
    tags: ["Fleet"],
    contact: "Imran Qureshi",
    notes: "Taxi operator. Contact: Imran Qureshi.",
  },
  {
    key: "shekhawati",
    name: "Shekhawati Agro Industries",
    phone: "9782234510",
    type: "business",
    gstinBase: "08ABMFS3398C1Z",
    address: "E-114, RIICO Industrial Area",
    area: "Sitapura",
    pincode: "302022",
    channel: "phone",
    contact: "Naresh Jangid",
    notes: "Contact: Naresh Jangid (admin).",
  },
  {
    key: "western",
    name: "Western India Engineering Co.",
    phone: "9820457712",
    type: "business",
    gstinBase: "27AACFW6234R1Z",
    email: "admin@westernindiaeng.com",
    address: "Unit 14, Marol Industrial Estate, Andheri East",
    area: "Andheri East",
    pincode: "400059",
    state: "MH",
    city: "Mumbai",
    channel: "email",
    contact: "Prakash Deshmukh",
    notes: "Mumbai company with a project site in Jaipur. Bills carry IGST. Contact: Prakash Deshmukh.",
  },
];

type VehicleSpec = {
  key: string;
  owner: string;
  reg: string;
  make: string;
  model: string;
  variant: string;
  year: number;
  fuel: "petrol" | "diesel";
  colour: string;
  insurer?: string;
  insuranceInDays?: number; // expiry relative to today
  pucInDays?: number;
  nextServiceInDays?: number;
};

const VEHICLES: VehicleSpec[] = [
  { key: "V1", owner: "rajesh", reg: "RJ-14-CK-4521", make: "Maruti Suzuki", model: "Swift", variant: "VXI", year: 2021, fuel: "petrol", colour: "Pearl Arctic White", insurer: "ICICI Lombard", insuranceInDays: 140, pucInDays: 60 },
  { key: "V2", owner: "rajesh", reg: "RJ-14-UA-1187", make: "Hyundai", model: "Creta", variant: "SX", year: 2023, fuel: "petrol", colour: "Titan Grey", insurer: "HDFC ERGO", insuranceInDays: 22, pucInDays: 95 },
  { key: "V3", owner: "sunita", reg: "RJ-14-CJ-9083", make: "Maruti Suzuki", model: "Baleno", variant: "Zeta", year: 2022, fuel: "petrol", colour: "Nexa Blue", insurer: "Bajaj Allianz", insuranceInDays: 210, pucInDays: -6 },
  { key: "V4", owner: "vikram", reg: "RJ-14-TD-0707", make: "Mahindra", model: "XUV700", variant: "AX7", year: 2023, fuel: "diesel", colour: "Midnight Black", insurer: "Tata AIG", insuranceInDays: 180, pucInDays: 120, nextServiceInDays: 45 },
  { key: "V5", owner: "vikram", reg: "RJ-45-CA-2211", make: "Mahindra", model: "Scorpio N", variant: "Z8", year: 2024, fuel: "diesel", colour: "Everest White", insurer: "Tata AIG", insuranceInDays: 300, pucInDays: 200 },
  { key: "V6", owner: "neha", reg: "RJ-14-CM-3345", make: "Hyundai", model: "i20", variant: "Asta", year: 2022, fuel: "petrol", colour: "Fiery Red", insurer: "ICICI Lombard", insuranceInDays: 75, pucInDays: 18 },
  { key: "V7", owner: "amit", reg: "RJ-14-CL-6619", make: "Tata Motors", model: "Nexon", variant: "Creative", year: 2022, fuel: "petrol", colour: "Foliage Green", insurer: "New India Assurance", insuranceInDays: 120, pucInDays: 40 },
  { key: "V8", owner: "pooja", reg: "RJ-14-CP-2078", make: "Honda", model: "City", variant: "VX", year: 2021, fuel: "petrol", colour: "Radiant Red", insurer: "HDFC ERGO", insuranceInDays: -12, pucInDays: 70 },
  { key: "V9", owner: "mohit", reg: "RJ-45-CB-5532", make: "Tata Motors", model: "Punch", variant: "Adventure", year: 2023, fuel: "petrol", colour: "Tornado Blue", insurer: "Bajaj Allianz", insuranceInDays: 250, pucInDays: 150 },
  { key: "V10", owner: "kavita", reg: "RJ-14-CN-8814", make: "Maruti Suzuki", model: "Brezza", variant: "ZXI", year: 2023, fuel: "petrol", colour: "Sizzling Red", insurer: "ICICI Lombard", insuranceInDays: 160, pucInDays: 25 },
  { key: "V11", owner: "arvind", reg: "RJ-14-CE-4410", make: "Toyota", model: "Innova Crysta", variant: "VX", year: 2020, fuel: "diesel", colour: "Silver Metallic", insurer: "New India Assurance", insuranceInDays: 9, pucInDays: 30 },
  { key: "V12", owner: "arvind", reg: "RJ-14-CR-7756", make: "Hyundai", model: "Venue", variant: "SX", year: 2022, fuel: "petrol", colour: "Typhoon Silver", insurer: "HDFC ERGO", insuranceInDays: 190, pucInDays: 90 },
  { key: "V13", owner: "deepak", reg: "RJ-45-CC-1029", make: "Maruti Suzuki", model: "Swift", variant: "LXI", year: 2019, fuel: "petrol", colour: "Silky Silver", insurer: "Bajaj Allianz", insuranceInDays: 55, pucInDays: 12 },
  { key: "V14", owner: "ritu", reg: "RJ-14-CQ-5098", make: "Kia", model: "Seltos", variant: "HTX", year: 2022, fuel: "petrol", colour: "Gravity Grey", insurer: "Tata AIG", insuranceInDays: 230, pucInDays: 110, nextServiceInDays: 20 },
  { key: "V15", owner: "sandeep", reg: "RJ-45-CD-3367", make: "Tata Motors", model: "Nexon", variant: "Fearless", year: 2021, fuel: "diesel", colour: "Calgary White", insurer: "ICICI Lombard", insuranceInDays: 100, pucInDays: 50 },
  { key: "V16", owner: "anil", reg: "RJ-14-CG-2290", make: "Honda", model: "City", variant: "V", year: 2019, fuel: "petrol", colour: "Golden Brown", insurer: "New India Assurance", insuranceInDays: 28, pucInDays: -2 },
  { key: "V17", owner: "shalini", reg: "RJ-14-CS-6631", make: "Hyundai", model: "Venue", variant: "S", year: 2021, fuel: "petrol", colour: "Polar White", insurer: "HDFC ERGO", insuranceInDays: 130, pucInDays: 80 },
  { key: "V18", owner: "harish", reg: "RJ-14-CT-1145", make: "Maruti Suzuki", model: "Baleno", variant: "Delta", year: 2020, fuel: "petrol", colour: "Grandeur Grey", insurer: "Bajaj Allianz", insuranceInDays: 65, pucInDays: 35 },
  { key: "V19", owner: "marudhar", reg: "RJ-14-TB-4402", make: "Toyota", model: "Innova Crysta", variant: "GX", year: 2021, fuel: "diesel", colour: "Super White", insurer: "Tata AIG", insuranceInDays: 85, pucInDays: 15, nextServiceInDays: 75 },
  { key: "V20", owner: "marudhar", reg: "RJ-14-TB-4403", make: "Mahindra", model: "Scorpio N", variant: "Z4", year: 2023, fuel: "diesel", colour: "Napoli Black", insurer: "Tata AIG", insuranceInDays: 85, pucInDays: 70 },
  { key: "V21", owner: "pinkcity", reg: "RJ-14-TA-9090", make: "Toyota", model: "Innova Crysta", variant: "ZX", year: 2022, fuel: "diesel", colour: "Attitude Black", insurer: "ICICI Lombard", insuranceInDays: 170, pucInDays: 140, nextServiceInDays: 85 },
  { key: "V22", owner: "pinkcity", reg: "RJ-14-TA-9091", make: "Maruti Suzuki", model: "Brezza", variant: "VXI", year: 2022, fuel: "petrol", colour: "Pearl Arctic White", insurer: "ICICI Lombard", insuranceInDays: 170, pucInDays: 20 },
  { key: "V23", owner: "shekhawati", reg: "RJ-45-UB-6672", make: "Mahindra", model: "XUV700", variant: "AX5", year: 2022, fuel: "diesel", colour: "Red Rage", insurer: "New India Assurance", insuranceInDays: 200, pucInDays: 45 },
  { key: "V24", owner: "western", reg: "RJ-14-UC-3318", make: "Kia", model: "Seltos", variant: "GTX+", year: 2023, fuel: "diesel", colour: "Glacier White Pearl", insurer: "HDFC ERGO", insuranceInDays: 240, pucInDays: 160 },
  { key: "V25", owner: "gaurav", reg: "RJ-14-CU-8857", make: "Tata Motors", model: "Punch", variant: "Pure", year: 2024, fuel: "petrol", colour: "Daytona Grey", insurer: "Bajaj Allianz", insuranceInDays: 320, pucInDays: 260 },
  { key: "V26", owner: "neha", reg: "RJ-14-CV-0412", make: "Hyundai", model: "Creta", variant: "E", year: 2020, fuel: "petrol", colour: "Phantom Black", insurer: "ICICI Lombard", insuranceInDays: 44, pucInDays: 5 },
];

// ---------- Helpers ----------

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Append the mod-36 checksum (same rule as src/lib/validation.ts). */
function withChecksum(base: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(base[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return base + GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Stable small number from a string (ID last-4s, references). */
function hashNum(s: string, mod: number): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h % mod;
}

type Win = { s: number; e: number; t: number };

async function main() {
  assertSafeTarget();
  const { and, asc, eq, inArray, isNull, sql } = await import("drizzle-orm");
  const { db } = await import("@bms-carvolf/core/server/db");
  const s = await import("@bms-carvolf/database/schema");
  const jobs = await import("@bms-carvolf/core/features/jobs/service");
  const est = await import("@bms-carvolf/core/features/estimates/service");
  const insp = await import("@bms-carvolf/core/features/inspections/service");
  const sheets = await import("@bms-carvolf/core/features/job-sheets/workflow");
  const qc = await import("@bms-carvolf/core/features/qc/service");
  const billing = await import("@bms-carvolf/core/features/invoices/billing");
  const drafts = await import("@bms-carvolf/core/features/invoices/drafts");
  const payments = await import("@bms-carvolf/core/features/payments/service");
  const dlv = await import("@bms-carvolf/core/features/delivery/service");
  const rwr = await import("@bms-carvolf/core/features/rwr/service");
  const po = await import("@bms-carvolf/core/features/inventory/purchase-orders/service");
  const { allocateNumber } = await import("@bms-carvolf/core/server/db/sequence");
  const { logActivity } = await import("@bms-carvolf/core/server/audit");
  const { registrationKey, financialYear } = await import("@bms-carvolf/core/lib/numbering");
  const { newQrToken } = await import("@bms-carvolf/core/features/vehicles/qr-token");
  const { gstinChecksumValid } = await import("@bms-carvolf/core/lib/validation");
  const { INSPECTION_SECTIONS, INSPECTION_CONDITIONS, QC_SECTIONS } = await import("@bms-carvolf/core/config/checklists");
  const { MANUAL_CHECK_KEYS } = await import("@bms-carvolf/core/features/delivery/schemas");
  const { formatINR } = await import("@bms-carvolf/utils/format");

  // ---------- Garage, guard, actors ----------
  const [g] = await db.select().from(s.garage).where(eq(s.garage.code, "CVG001"));
  if (!g) throw new Error("Demo garage CVG001 not found. Run npm run db:seed first.");
  const garageId = g.id;
  const [marker] = await db
    .select({ value: s.garageSetting.value })
    .from(s.garageSetting)
    .where(and(eq(s.garageSetting.garageId, garageId), eq(s.garageSetting.key, MARKER)));
  if (marker) {
    const v = marker.value as { status?: string; loadedAt?: string };
    if (v.status === "complete") {
      console.log(`Demo data is already loaded in CVG001 (${v.loadedAt ?? "earlier"}). Nothing to do.`);
      console.log("To load it again, reset the local database (see the header of scripts/demo-data.ts).");
      process.exit(0);
    }
    console.error("A previous demo-data run stopped partway (garage_setting demo_data_loaded = loading).");
    console.error("Reset the local database and run db:migrate, db:seed and db:demo again.");
    process.exit(1);
  }
  const [branch] = await db
    .select({ id: s.branch.id, stateId: s.branch.stateId })
    .from(s.branch)
    .where(and(eq(s.branch.garageId, garageId), eq(s.branch.code, "MAIN")));
  if (!branch?.stateId) throw new Error("Main branch not found (or has no state). Run npm run db:seed first.");

  const team = await db
    .select({ staffId: s.staff.id, staffName: s.staff.name, code: s.staff.employeeCode, userId: s.user.id, userName: s.user.name, email: s.user.email, roleKey: s.role.key, roleName: s.role.name })
    .from(s.staff)
    .innerJoin(s.user, eq(s.user.id, s.staff.userId))
    .innerJoin(s.role, eq(s.role.id, s.staff.roleId))
    .where(and(eq(s.staff.garageId, garageId), isNull(s.staff.deletedAt)));
  type Actor = ServiceActor & { staffId: string };
  const actor = (code: string, roleKey: string): Actor => {
    const m = team.find((t) => t.code === code && t.roleKey === roleKey) ?? team.find((t) => t.roleKey === roleKey);
    if (!m) throw new Error(`No ${roleKey} login in CVG001. Run npm run db:seed first.`);
    return {
      staffId: m.staffId,
      user: { id: m.userId, name: m.userName, email: m.email },
      garage: { id: garageId, name: g.name, code: g.code, status: g.status },
      staff: { id: m.staffId, name: m.staffName, roleKey: m.roleKey, roleName: m.roleName },
    };
  };
  const owner = actor("EMP-0001", "garage_admin");
  const advisor = actor("EMP-0003", "cco");
  const tech = actor("EMP-0004", "technician");
  const qcLead = actor("EMP-0002", "manager");
  const accounts = actor("EMP-0003", "cco");

  // ---------- Catalogue and places ----------
  const partRows = await db
    .select({ id: s.part.id, no: s.part.partNumber, name: s.part.name, price: s.part.sellingPrice, taxRate: s.part.taxRate })
    .from(s.part)
    .where(and(eq(s.part.garageId, garageId), isNull(s.part.deletedAt)));
  const parts = new Map(partRows.map((p) => [p.no, p]));
  const svcRows = await db
    .select({ id: s.garageService.id, name: s.garageService.name, price: s.garageService.price, minutes: s.garageService.minutes })
    .from(s.garageService)
    .where(and(eq(s.garageService.garageId, garageId), isNull(s.garageService.serviceMasterId)));
  const services = new Map(svcRows.map((r) => [r.name, r]));
  const bays = await db.select({ id: s.bay.id, name: s.bay.name }).from(s.bay).where(eq(s.bay.garageId, garageId));
  const suppliers = await db.select({ id: s.supplier.id, name: s.supplier.name }).from(s.supplier).where(eq(s.supplier.garageId, garageId));
  const states = await db.select({ id: s.state.id, code: s.state.code }).from(s.state).where(inArray(s.state.code, ["RJ", "MH"]));
  const stateId = (code: string) => states.find((x) => x.code === code)?.id ?? null;
  const cities = await db.select({ id: s.city.id, name: s.city.name, stateId: s.city.stateId }).from(s.city);
  const cityId = (st: string | null, name: string) => cities.find((c) => c.stateId === st && c.name === name)?.id ?? null;
  const variants = await db
    .select({ id: s.vehicleVariant.id, variant: s.vehicleVariant.name, model: s.vehicleModel.name, make: s.vehicleMake.name, transmission: s.vehicleVariant.transmission })
    .from(s.vehicleVariant)
    .innerJoin(s.vehicleModel, eq(s.vehicleModel.id, s.vehicleVariant.modelId))
    .innerJoin(s.vehicleMake, eq(s.vehicleMake.id, s.vehicleModel.makeId));

  const svcLine = (name: string, quantity = "1"): EstimateLineDraft => {
    const x = services.get(name);
    if (!x) throw new Error(`Service "${name}" is not in the CVG001 catalogue.`);
    return { kind: "service", garageServiceId: x.id, partId: null, description: x.name, quantity, unitPrice: x.price, taxRate: 1800, minutes: x.minutes };
  };
  const partLine = (no: string, quantity: string): EstimateLineDraft => {
    const p = parts.get(no);
    if (!p) throw new Error(`Part ${no} is not in the CVG001 catalogue.`);
    return { kind: "part", garageServiceId: null, partId: p.id, description: p.name, quantity, unitPrice: p.price, taxRate: p.taxRate, minutes: null };
  };
  const labour = (description: string, rupees: number, minutes = 60): EstimateLineDraft => ({
    kind: "labour",
    garageServiceId: null,
    partId: null,
    description,
    quantity: "1",
    unitPrice: rupees * 100,
    taxRate: 1800,
    minutes,
  });
  const partId = (no: string) => {
    const p = parts.get(no);
    if (!p) throw new Error(`Part ${no} is not in the CVG001 catalogue.`);
    return p.id;
  };
  const bayId = (name: string) => bays.find((b) => b.name === name)?.id ?? null;
  const supplierId = (name: string) => suppliers.find((x) => x.name === name)?.id ?? null;

  // ---------- Time ----------
  const NOW = new Date();
  const istDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
  const dateIn = (days: number) => istDate(new Date(NOW.getTime() + days * 864e5));
  /** History stays inside the current financial year and calendar year (number series periods). */
  const fyStart = new Date(`${financialYear(NOW).slice(0, 4)}-04-01T00:00:00${IST}`);
  const janFirst = new Date(`${istDate(NOW).slice(0, 4)}-01-01T00:00:00${IST}`);
  const seriesStart = Math.max(fyStart.getTime(), janFirst.getTime());
  const maxBack = Math.floor((NOW.getTime() - seriesStart) / 864e5) - 2;
  const scale = Math.min(1, maxBack / 180);
  if (scale < 1) console.warn(`Only ${maxBack} days since the start of the number series; history is compressed to fit.`);
  const hd = (days: number) => Math.max(1, Math.round(days * scale));
  /** `days` ago (history scale applied when days ≥ 3) at hh:mm India time. */
  const at = (days: number, hhmm: string) => {
    const d = days >= 3 ? hd(days) : days;
    const t = new Date(`${istDate(new Date(NOW.getTime() - d * 864e5))}T${hhmm}:00${IST}`);
    if (t.getTime() > NOW.getTime() - 60_000) throw new Error(`Target time ${t.toISOString()} is not in the past.`);
    return t;
  };
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
  const plus = (t: Date, minutes: number) => new Date(t.getTime() + minutes * 60_000);

  // ---------- Steps ----------
  type Step = { at: number; seq: number; label: string; run: (tx: Tx) => Promise<void> };
  const steps: Step[] = [];
  const plan = (t: Date, label: string, run: (tx: Tx) => Promise<void>) => steps.push({ at: t.getTime(), seq: steps.length, label, run });

  const customerIds = new Map<string, string>();
  const vehicleIds = new Map<string, string>();
  const demoInvoices = new Set<string>();
  const dueDates = new Map<string, string>(); // invoice id → due date (Pay Later)
  const counts = { customers: 0, vehicles: 0 };
  const gateOtps = new Map<string, string>(); // gate pass OTPs, used at release and then dropped
  let counterSaleId: string | undefined;
  let shortagePo: string | undefined;

  type Visit = {
    label: string;
    veh: VehicleSpec;
    odometer: number;
    jobId?: string;
    jobNumber?: string;
    estimateId?: string;
    inspectionId?: string;
    woId?: string;
    invoiceId?: string;
    gatePassId?: string;
    checkInAt?: number;
  };
  const visits: Visit[] = [];
  const need = <T,>(v: T | undefined, what: string, visit: Visit): T => {
    if (v === undefined) throw new Error(`${visit.label}: ${what} missing (step order).`);
    return v;
  };
  const customerOf = (veh: VehicleSpec) => {
    const id = customerIds.get(veh.owner);
    if (!id) throw new Error(`Customer ${veh.owner} not registered yet.`);
    return id;
  };

  function visit(label: string, vehKey: string, odometer: number): Visit {
    const veh = VEHICLES.find((x) => x.key === vehKey);
    if (!veh) throw new Error(`Unknown vehicle ${vehKey}`);
    const v: Visit = { label, veh, odometer };
    visits.push(v);
    return v;
  }

  const checkIn = (v: Visit, t: Date, complaint: string, source: "walk_in" | "appointment" | "pick_up" | "tow_in" = "walk_in") => {
    v.checkInAt = Math.min(v.checkInAt ?? Infinity, t.getTime());
    plan(t, `${v.label}: check in`, async (tx) => {
      const r = await jobs.checkInVehicle(tx, owner, {
        branchId: branch.id,
        customerId: customerOf(v.veh),
        vehicleId: need(vehicleIds.get(v.veh.key), "vehicle", v),
        source,
        complaint,
        odometerIn: v.odometer,
        advisorStaffId: advisor.staffId,
      });
      v.jobId = r.id;
      v.jobNumber = r.jobNumber;
    });
  };

  const estimate = (v: Visit, t: Date, lines: EstimateLineDraft[], notes: string | null = null, discountRupees = 0) =>
    plan(t, `${v.label}: estimate`, async (tx) => {
      const r = await est.createEstimate(
        tx,
        owner,
        need(v.jobId, "job", v),
        { lines, discountMode: "amount", discountValue: String(discountRupees), withGst: true, notes },
        true,
      );
      v.estimateId = r.id;
    });

  const approve = (v: Visit, t: Date) =>
    plan(t, `${v.label}: approve estimate`, async (tx) => {
      const r = await est.approveEstimate(tx, owner, need(v.estimateId, "estimate", v));
      v.woId = r.workOrder.id;
    });

  const assign = (v: Visit, t: Date, bay: string, expectedHours = 6) =>
    plan(t, `${v.label}: assign`, async (tx) => {
      await sheets.assignWorkOrder(tx, owner, need(v.woId, "job sheet", v), {
        engineerStaffId: tech.staffId,
        bayId: bayId(bay),
        expectedDeliveryAt: plus(t, expectedHours * 60),
      });
    });

  /** Mark the next `n` open tasks (all when n is omitted) with `status`. */
  const tasks = (v: Visit, t: Date, n?: number, status: "done" | "in_progress" = "done") =>
    plan(t, `${v.label}: tasks ${status}`, async (tx) => {
      const woId = need(v.woId, "job sheet", v);
      const open = await tx
        .select({ id: s.workOrderTask.id })
        .from(s.workOrderTask)
        .where(and(eq(s.workOrderTask.workOrderId, woId), inArray(s.workOrderTask.status, status === "done" ? ["pending", "in_progress"] : ["pending"])))
        .orderBy(asc(s.workOrderTask.sortOrder));
      for (const task of open.slice(0, n ?? open.length)) await sheets.setTaskStatus(tx, tech, woId, task.id, status);
    });

  const addLine = (v: Visit, t: Date, line: EstimateLineDraft) =>
    plan(t, `${v.label}: add ${line.description}`, async (tx) => {
      await sheets.addSheetLine(tx, owner, need(v.woId, "job sheet", v), {
        kind: line.kind,
        garageServiceId: line.garageServiceId,
        partId: line.partId,
        description: line.description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        taxRate: line.taxRate,
      });
    });

  const recommend = (v: Visit, t: Date, text: string, priority: "low" | "medium" | "high", dueKm: number | null) =>
    plan(t, `${v.label}: recommendation`, async (tx) => {
      await sheets.addRecommendation(tx, tech, need(v.woId, "job sheet", v), { text, priority, dueKm, dueDate: null });
    });

  const completeWork = (v: Visit, t: Date) =>
    plan(t, `${v.label}: work complete`, async (tx) => {
      await sheets.completeWork(tx, tech, need(v.woId, "job sheet", v));
    });

  const qcItems = (fails: Record<string, string>) =>
    QC_SECTIONS.flatMap((sec) => sec.items.map((item) => ({ section: sec.key, item, passed: !(item in fails), remarks: fails[item] ?? null })));

  const qcCheck = (v: Visit, t: Date, fails: Record<string, string> = {}, notes: string | null = null) =>
    plan(t, `${v.label}: QC ${Object.keys(fails).length ? "fail" : "pass"}`, async (tx) => {
      const r = await qc.submitQcCheck(tx, qcLead, { workOrderId: need(v.woId, "job sheet", v), inspectorStaffId: qcLead.staffId, items: qcItems(fails), notes });
      if (r.invoiceId) {
        v.invoiceId = r.invoiceId;
        demoInvoices.add(r.invoiceId);
      }
    });

  const issue = (v: Visit, t: Date) =>
    plan(t, `${v.label}: issue invoice`, async (tx) => {
      await drafts.issueDraftInvoice(tx, accounts, need(v.invoiceId, "invoice", v));
    });

  const pay = (v: Visit, t: Date, method: PaymentMethod, amount: number | "balance", reference: string | null = null, note: string | null = null) =>
    plan(t, `${v.label}: payment`, async (tx) => {
      const invoiceId = need(v.invoiceId, "invoice", v);
      const [inv] = await tx.select({ total: s.invoice.total, paid: s.invoice.amountPaid }).from(s.invoice).where(eq(s.invoice.id, invoiceId));
      const value = amount === "balance" ? inv!.total - inv!.paid : amount;
      await payments.recordPayment(tx, accounts, { customerId: customerOf(v.veh), method, amount: value, reference, note, allocations: [{ invoiceId, amount: value }] });
    });

  const payLater = (v: Visit, t: Date, dueDate: string) =>
    plan(t, `${v.label}: pay later`, async (tx) => {
      const invoiceId = need(v.invoiceId, "invoice", v);
      // The service only takes a date from today on; the real due date is set after backdating.
      await billing.setPayLater(tx, accounts, invoiceId, billing.todayIST());
      dueDates.set(invoiceId, dueDate);
    });

  const receiver = (v: Visit, who?: { name: string; phone: string; relation: GatePassInput["relation"] }): GatePassInput => {
    const c = CUSTOMERS.find((x) => x.key === v.veh.owner)!;
    const r = who ?? { name: c.contact ?? c.name, phone: c.phone, relation: c.type === "individual" ? ("owner" as const) : ("company_representative" as const) };
    const proofs: GatePassInput["idProofType"][] = ["driving_licence", "aadhaar", "driving_licence", "pan", "company_id"];
    const idProofType = c.type === "individual" ? proofs[hashNum(v.label, 4)]! : "company_id";
    return {
      receiverName: r.name,
      receiverPhone: `+91${r.phone}`,
      relation: r.relation,
      idProofType,
      idProofLast4: String(1000 + hashNum(`${v.label}:id`, 9000)),
      odometerOut: v.odometer + 4 + hashNum(v.label, 9),
    };
  };

  const handover = (v: Visit, t: Date) =>
    plan(t, `${v.label}: handover checklist`, async (tx) => {
      for (const key of MANUAL_CHECK_KEYS) await dlv.setChecklistItem(tx, owner, need(v.jobId, "job", v), key, true);
    });

  const gatePass = (v: Visit, t: Date, who?: Parameters<typeof receiver>[1]) =>
    plan(t, `${v.label}: gate pass`, async (tx) => {
      const r = await dlv.issueGatePass(tx, owner, need(v.jobId, "job", v), receiver(v, who));
      v.gatePassId = r.id;
      gateOtps.set(v.label, r.otp);
    });
  const releaseAtGate = (v: Visit, t: Date) =>
    plan(t, `${v.label}: release at gate`, async (tx) => {
      const otp = gateOtps.get(v.label);
      const r = await dlv.verifyAtGate(tx, owner, { gatePassId: need(v.gatePassId, "gate pass", v), otp: need(otp, "otp", v) });
      if (!r.released) throw new Error(`${v.label}: gate refused (${r.message})`);
      gateOtps.delete(v.label);
    });

  const deliver = (v: Visit, t: Date, who?: Parameters<typeof receiver>[1]) => {
    handover(v, t);
    gatePass(v, plus(t, 4), who);
    releaseAtGate(v, plus(t, 11));
  };

  type Finding = { result: "ok" | "attention" | "issue"; action: InspectionItemValues["action"]; condition?: InspectionItemValues["condition"]; part?: string; remarks?: string };
  const finding = (condition: keyof typeof INSPECTION_CONDITIONS, extra: { part?: string; remarks?: string } = {}): Finding => {
    const c = INSPECTION_CONDITIONS[condition];
    return { result: c.result, action: c.action, condition, ...extra };
  };
  /** Full checklist; components not in `findings` are Good. `upTo` leaves the rest unanswered (a draft). */
  const checklist = (findings: Record<string, Finding>, opts: { upTo?: number; extra?: { component: string; finding: Finding }[] } = {}): InspectionItemValues[] => {
    const rows: InspectionItemValues[] = [];
    let i = 0;
    for (const sec of INSPECTION_SECTIONS) {
      for (const item of sec.items) {
        const answered = opts.upTo === undefined || i < opts.upTo;
        const f = findings[item.component] ?? finding("good");
        rows.push(
          answered
            ? { section: sec.key, component: item.component, result: f.result, condition: f.condition ?? null, action: f.action, partId: f.part ? partId(f.part) : null, remarks: f.remarks ?? null }
            : { section: sec.key, component: item.component, result: null, condition: null, action: null, partId: null, remarks: null },
        );
        i++;
      }
    }
    for (const x of opts.extra ?? []) {
      const f = x.finding;
      rows.push({ section: "custom", component: x.component, result: f.result, condition: f.condition ?? null, action: f.action, partId: f.part ? partId(f.part) : null, remarks: f.remarks ?? null });
    }
    return rows;
  };

  const startInspection = (v: Visit, t: Date, type: "pre_service" | "insurance_survey" | "diagnostics" | "full", priority: "low" | "medium" | "high") =>
    plan(t, `${v.label}: start inspection`, async (tx) => {
      const r = await insp.startInspection(tx, owner, need(v.jobId, "job", v), { type, priority, inspectorStaffId: tech.staffId });
      v.inspectionId = r.id;
    });
  const saveInspection = (v: Visit, t: Date, items: InspectionItemValues[]) =>
    plan(t, `${v.label}: inspection draft`, async (tx) => {
      await insp.saveInspectionDraft(tx, tech, need(v.inspectionId, "inspection", v), items);
    });
  const completeInspection = (v: Visit, t: Date, items: InspectionItemValues[]) =>
    plan(t, `${v.label}: complete inspection`, async (tx) => {
      const r = await insp.completeInspection(tx, tech, need(v.inspectionId, "inspection", v), items);
      v.woId = r.workOrder?.id ?? r.existingWorkOrder?.id;
    });

  const followUp = (v: Visit, t: Date, status: "not_contacted" | "will_return" | "not_interested", notes: string, followUpOn: string | null) =>
    plan(t, `${v.label}: RWR follow-up`, async (tx) => {
      const [c] = await tx.select({ id: s.rwrCase.id }).from(s.rwrCase).where(and(eq(s.rwrCase.garageId, garageId), eq(s.rwrCase.jobId, need(v.jobId, "job", v))));
      await rwr.updateFollowUp(tx, owner, c!.id, { status, notes, followUpOn });
    });
  const handBack = (v: Visit, t: Date) =>
    plan(t, `${v.label}: handed back`, async (tx) => {
      const [c] = await tx.select({ id: s.rwrCase.id }).from(s.rwrCase).where(and(eq(s.rwrCase.garageId, garageId), eq(s.rwrCase.jobId, need(v.jobId, "job", v))));
      await rwr.markHandedBack(tx, owner, c!.id);
    });

  /** The common finished visit: estimate → approve → sheet → work → QC → bill → pay → gate. */
  type Done = {
    d: number;
    duration?: number; // days in the workshop
    bay: string;
    complaint: string;
    lines: EstimateLineDraft[];
    source?: "walk_in" | "appointment" | "pick_up" | "tow_in";
    method?: PaymentMethod;
    reference?: string;
    qcFail?: Record<string, string>;
    payLaterDue?: string;
    partial?: { amount: number; method: PaymentMethod; reference?: string };
    voidReissue?: { reason: string; discountRupees: number };
    recommendation?: { text: string; priority: "low" | "medium" | "high"; dueKm: number | null };
    who?: Parameters<typeof receiver>[1];
    notes?: string;
  };
  function finishedVisit(v: Visit, o: Done) {
    const end = o.d - (o.duration ?? 0);
    checkIn(v, at(o.d, "09:40"), o.complaint, o.source);
    estimate(v, at(o.d, "10:15"), o.lines, o.notes ?? null);
    approve(v, at(o.d, "10:55"));
    assign(v, at(o.d, "11:00"), o.bay, 6 + (o.duration ?? 0) * 24);
    afterApproval(v, o, end);
  }
  type Finish = Pick<Done, "method" | "reference" | "qcFail" | "payLaterDue" | "partial" | "voidReissue" | "recommendation" | "who">;
  function afterApproval(v: Visit, o: Finish, end: number) {
    tasks(v, at(end, "14:10"));
    if (o.recommendation) recommend(v, at(end, "14:20"), o.recommendation.text, o.recommendation.priority, o.recommendation.dueKm);
    completeWork(v, at(end, "15:10"));
    let billDay = end;
    let billAt = "16:05";
    if (o.qcFail) {
      qcCheck(v, at(end, "15:45"), o.qcFail, "Sent back for rework.");
      tasks(v, at(end, "17:30"));
      completeWork(v, at(end, "17:50"));
      billDay = end - 1;
      qcCheck(v, at(billDay, "10:15"), {}, "Rework checked on road test.");
      billAt = "10:40";
    } else {
      qcCheck(v, at(end, "15:45"));
    }
    issue(v, at(billDay, billAt));
    const [h, m] = billAt.split(":").map(Number) as [number, number];
    /** billAt + mins, as hh:mm. */
    const hhmm = (mins: number) => {
      const x = h * 60 + m + mins;
      return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
    };
    if (o.voidReissue) {
      const vr = o.voidReissue;
      plan(at(billDay, hhmm(25)), `${v.label}: void invoice`, async (tx) => {
        await drafts.voidAndRestock(tx, accounts, need(v.invoiceId, "invoice", v), vr.reason);
      });
      plan(at(billDay, hhmm(27)), `${v.label}: reissue invoice`, async (tx) => {
        const r = await drafts.reissueInvoice(tx, accounts, need(v.invoiceId, "invoice", v));
        v.invoiceId = r.id;
        demoInvoices.add(r.id);
      });
      plan(at(billDay, hhmm(31)), `${v.label}: apply discount on the new draft`, async (tx) => {
        const id = need(v.invoiceId, "invoice", v);
        const [inv] = await tx.select().from(s.invoice).where(eq(s.invoice.id, id));
        const lines = await tx.select().from(s.invoiceLine).where(eq(s.invoiceLine.invoiceId, id)).orderBy(asc(s.invoiceLine.sortOrder));
        let discounted = false;
        const draftLines: InvoiceLineDraft[] = lines.map((l) => {
          const discount = !discounted && l.kind === "labour" ? vr.discountRupees * 100 : l.discount;
          if (discount !== l.discount) discounted = true;
          return { kind: l.kind, garageServiceId: l.garageServiceId, partId: l.partId, description: l.description, hsnSac: l.hsnSac, quantity: l.quantity, unit: l.unit ?? "nos", unitPrice: l.unitPrice, discount, taxRate: l.taxRate };
        });
        await drafts.saveInvoiceDraft(tx, accounts, { invoiceId: id }, {
          customerId: inv!.customerId,
          vehicleId: inv!.vehicleId,
          customerGstin: inv!.customerGstin,
          placeOfSupplyStateId: inv!.placeOfSupplyStateId ?? branch.stateId!,
          withGst: true,
          lines: draftLines,
          dueDate: null,
          notes: `Loyalty discount of ₹${vr.discountRupees} on labour.`,
          terms: inv!.terms,
        });
      });
      plan(at(billDay, hhmm(35)), `${v.label}: issue corrected invoice`, async (tx) => {
        await drafts.issueDraftInvoice(tx, accounts, need(v.invoiceId, "invoice", v));
      });
    }
    if (o.partial) pay(v, at(billDay, hhmm(70)), o.partial.method, o.partial.amount, o.partial.reference ?? null);
    if (o.payLaterDue) payLater(v, at(billDay, hhmm(75)), o.payLaterDue);
    else if (!o.partial) pay(v, at(billDay, hhmm(75)), o.method ?? "upi", "balance", o.reference ?? null);
    deliver(v, at(billDay, hhmm(85)), o.who);
  }

  // =====================================================================================
  // Purchase orders and stock
  // =====================================================================================
  type PoRef = { id?: string; lineIds: Map<string, string> };
  const placePo = (ref: PoRef, t: Date, supplier: string, lines: [string, string][], notes: string, expectedInDays: number | null) =>
    plan(t, `PO for ${supplier}`, async (tx) => {
      const r = await po.createPurchaseOrder(
        tx,
        owner,
        {
          supplierId: supplierId(supplier),
          branchId: branch.id,
          expectedDate: expectedInDays === null ? null : istDate(new Date(t.getTime() + expectedInDays * 864e5)),
          notes,
          lines: lines.map(([no, quantity]) => ({ partId: partId(no), quantity })),
        },
        "pending",
      );
      ref.id = r.id;
      const rows = await tx.select({ id: s.purchaseOrderLine.id, partId: s.purchaseOrderLine.partId }).from(s.purchaseOrderLine).where(eq(s.purchaseOrderLine.purchaseOrderId, r.id));
      for (const row of rows) ref.lineIds.set(row.partId, row.id);
    });
  const receivePo = (ref: PoRef, t: Date, lines: [string, string][]) =>
    plan(t, "Receive PO", async (tx) => {
      const id = ref.id;
      if (!id) throw new Error("PO not created yet.");
      await po.receivePurchaseOrder(
        tx,
        owner,
        id,
        lines.map(([no, quantity]) => ({ lineId: ref.lineIds.get(partId(no))!, quantity })),
      );
    });

  // Top-up for the first months (received in full).
  const poA: PoRef = { lineIds: new Map() };
  const poALines: [string, string][] = [
    ["EO-5W30-4L", "16"],
    ["CL-PRE-1L", "10"],
    ["BF-DOT4-500", "12"],
    ["PS-FLD-1L", "6"],
    ["AF-CRETA", "6"],
    ["CF-I20", "6"],
    // The seed stocks none (its out-of-stock example); one for H3, so it ends out of stock again.
    ["CF-NX-220", "1"],
  ];
  placePo(poA, at(178, "11:30"), "Maharashtra Auto Parts", poALines, "Lubricants, fluids and filters for the season", 2);
  receivePo(poA, at(176, "15:20"), poALines);

  // Last week's order: coolant and wipers arrived, batteries still awaited (partially received).
  const poB: PoRef = { lineIds: new Map() };
  placePo(
    poB,
    at(9, "11:30"),
    "Maharashtra Auto Parts",
    [
      ["CL-PRE-1L", "12"],
      ["WB-24-16", "10"],
      ["BAT-60AH", "4"],
    ],
    "Coolant, wiper sets and 60Ah batteries",
    5,
  );
  receivePo(poB, at(6, "16:00"), [
    ["CL-PRE-1L", "12"],
    ["WB-24-16", "6"],
    ["BAT-60AH", "0"],
  ]);

  // =====================================================================================
  // Finished visits (oldest first by target time; numbers follow the dates)
  // =====================================================================================
  finishedVisit(visit("H1", "V13", 30_120), {
    d: 175,
    bay: "Bay 1",
    complaint: "Periodic service due at 30,000 km; engine oil change",
    lines: [labour("Periodic Service (30,000 km)", 1200, 90), partLine("OF-K11", "1"), partLine("EO-10W30-1L", "3.5"), svcLine("Service Reminder Reset")],
    method: "upi",
    reference: "UPI 418230977215",
  });
  finishedVisit(visit("H2", "V2", 18_450), {
    d: 163,
    bay: "Lift 1",
    complaint: "Squealing noise from the front brakes",
    lines: [svcLine("Brake Repair"), partLine("BP-CRETA-F", "1"), partLine("BF-DOT4-500", "1")],
    method: "card",
    reference: "524417",
  });
  finishedVisit(visit("H3", "V7", 26_700), {
    d: 150,
    bay: "Bay 1",
    complaint: "AC not cooling enough in traffic",
    lines: [svcLine("AC Cooling Diagnosis"), svcLine("AC Service & Gas Refill"), svcLine("Cabin AC Filter Replacement"), partLine("CF-NX-220", "1")],
    method: "cash",
  });
  finishedVisit(visit("H4", "V24", 41_200), {
    d: 138,
    bay: "Lift 2",
    complaint: "Periodic service and wheel alignment before a Mumbai trip",
    lines: [labour("Periodic Service (40,000 km)", 1500, 120), partLine("EO-5W30-4L", "1"), partLine("AF-CRETA", "1"), labour("Wheel Alignment & Balancing", 800, 45), partLine("WBW-PACK", "1")],
    method: "bank_transfer",
    reference: "UTR HDFCN52026071512",
    who: { name: "Prakash Deshmukh", phone: "9820457712", relation: "company_representative" },
  });
  finishedVisit(visit("H5", "V3", 35_210), {
    d: 126,
    bay: "Lift 1",
    complaint: "Steering feels heavy; knocking over speed breakers",
    lines: [svcLine("Suspension & Steering Repair"), partLine("PS-FLD-1L", "1"), labour("Wheel Alignment & Balancing", 800, 45), partLine("WBW-PACK", "1")],
    qcFail: { "Steering straight, no pull": "Pulls left at 60 km/h; redo the alignment" },
    method: "upi",
    reference: "UPI 502911874630",
  });
  finishedVisit(visit("H6", "V4", 22_800), {
    d: 113,
    bay: "Lift 2",
    complaint: "Periodic service; fan belt squeals on cold start",
    lines: [labour("Periodic Service (diesel)", 1800, 120), partLine("EO-5W30-4L", "2"), partLine("DB-UNI", "1"), partLine("CL-PRE-1L", "2"), svcLine("Engine Bay Cleaning")],
    voidReissue: { reason: "Issued before the agreed loyalty discount was applied", discountRupees: 300 },
    method: "card",
    reference: "430707",
  });

  // H7: inspection-led visit.
  {
    const v = visit("H7", "V14", 40_150);
    const d = 100;
    checkIn(v, at(d, "09:30"), "Vibration in the steering above 80 km/h; 40,000 km service due", "appointment");
    startInspection(v, at(d, "09:45"), "pre_service", "medium");
    completeInspection(
      v,
      at(d, "10:40"),
      checklist(
        {
          "Engine Oil": { result: "attention", action: "replace", part: "EO-5W30-4L", remarks: "Due at 40,000 km; oil dark" },
          "Wipers & Washers": finding("worn", { part: "WB-24-16", remarks: "Streaking on the driver side" }),
          "Wheel Alignment": { result: "attention", action: "adjust", remarks: "Steering off-centre; vibration at 80+ km/h" },
          "Front Left Tyre": { result: "attention", action: "monitor", remarks: "Tread 3 mm; replace within 5,000 km" },
          "Front Right Tyre": { result: "attention", action: "monitor", remarks: "Tread 3.5 mm" },
        },
        { extra: [{ component: "Engine Air Filter", finding: finding("worn", { part: "AF-CRETA", remarks: "Clogged" }) }] },
      ),
    );
    addLine(v, at(d, "10:50"), labour("Periodic Service (40,000 km)", 1500, 120));
    addLine(v, at(d, "10:52"), labour("Wheel Alignment & Balancing", 800, 45));
    addLine(v, at(d, "10:53"), partLine("WBW-PACK", "1"));
    assign(v, at(d, "11:00"), "Lift 1");
    afterApproval(v, { method: "upi", reference: "UPI 611029384756", recommendation: { text: "Replace both front tyres (tread 3 mm)", priority: "high", dueKm: 45_000 } }, d);
  }

  finishedVisit(visit("H8", "V8", 52_300), {
    d: 88,
    duration: 1,
    bay: "Lift 2",
    complaint: "Clutch pedal hard and gears grind when shifting",
    lines: [svcLine("Clutch Repair & Replacement"), labour("Clutch release bearing replacement", 900, 60), partLine("GO-75W90-1L", "1.5")],
    method: "cash",
  });

  // H10: inspection-led, battery and headlight.
  {
    const v = visit("H10", "V6", 31_890);
    const d = 72;
    checkIn(v, at(d, "09:30"), "Car struggles to start in the morning; left headlight dim");
    startInspection(v, at(d, "09:40"), "diagnostics", "high");
    completeInspection(
      v,
      at(d, "10:20"),
      checklist({
        Battery: { result: "issue", action: "replace", part: "BAT-35AH", remarks: "Cranking voltage 9.6 V; battery 4 years old" },
        Headlights: { result: "attention", action: "replace", part: "HB-H4", remarks: "Left low beam dim" },
        "Wipers & Washers": finding("low", { remarks: "Washer fluid low" }),
      }),
    );
    addLine(v, at(d, "10:30"), svcLine("Battery Testing & Replacement"));
    addLine(v, at(d, "10:31"), svcLine("Headlight & Taillight Repair"));
    assign(v, at(d, "10:35"), "Bay 1");
    afterApproval(v, { method: "card", reference: "461345" }, d);
  }

  // H9: fleet bill on credit, part-paid, now 40+ days overdue.
  finishedVisit(visit("H9", "V20", 48_600), {
    d: 56,
    duration: 1,
    bay: "Lift 1",
    complaint: "Front suspension knock and weak AC (fleet vehicle)",
    lines: [svcLine("Suspension & Steering Repair"), svcLine("AC Service & Gas Refill"), labour("Periodic Service (diesel)", 1800, 120), partLine("EO-5W30-4L", "1")],
    payLaterDue: dateIn(-42),
    who: { name: "Bhanwar Lal", phone: "9928011456", relation: "driver" },
    notes: "Fleet account: 14-day credit.",
  });
  {
    const h9 = visits.find((x) => x.label === "H9")!;
    pay(h9, at(35, "12:30"), "bank_transfer", 10_000_00, "NEFT AXIS N2026103581", "Part payment; balance promised next week");
  }

  // H11: Pay Later, unpaid, ~10 days overdue.
  finishedVisit(visit("H11", "V9", 15_400), {
    d: 24,
    bay: "Bay 1",
    complaint: "Brake pedal feels spongy; 15,000 km service",
    lines: [svcLine("Brake Repair"), partLine("BF-DOT4-500", "2"), labour("Periodic Service (15,000 km)", 1100, 90), partLine("EO-10W30-1L", "3")],
    payLaterDue: dateIn(-10),
  });

  // H12: part-paid at delivery, balance on Pay Later (not due yet).
  finishedVisit(visit("H12", "V10", 20_350), {
    d: 19,
    bay: "Bay 1",
    complaint: "20,000 km service; rough idling at signals",
    lines: [labour("Periodic Service (20,000 km)", 1200, 90), partLine("OF-K11", "1"), partLine("EO-10W30-1L", "3.5"), partLine("SP-IR-4", "1"), svcLine("Engine Error Code Diagnosis")],
    partial: { amount: 3_000_00, method: "upi", reference: "UPI 733519204411" },
    payLaterDue: dateIn(11),
  });

  // Counter sale: parts over the counter, paid in cash.
  plan(at(15, "12:20"), "Counter sale", async (tx) => {
    const lines: InvoiceLineDraft[] = (
      [
        ["WB-24-16", "1"],
        ["HB-H4", "2"],
        ["EO-10W30-1L", "1"],
      ] as const
    ).map(([no, quantity]) => {
      const p = parts.get(no)!;
      return { kind: "part", garageServiceId: null, partId: p.id, description: p.name, hsnSac: null, quantity, unit: "nos", unitPrice: p.price, discount: 0, taxRate: p.taxRate };
    });
    const r = await drafts.saveInvoiceDraft(tx, accounts, { branchId: branch.id }, {
      customerId: customerIds.get("harish")!,
      vehicleId: vehicleIds.get("V18") ?? null,
      customerGstin: null,
      placeOfSupplyStateId: branch.stateId!,
      withGst: true,
      lines,
      dueDate: null,
      notes: "Counter sale",
      terms: null,
    });
    demoInvoices.add(r.id);
    counterSaleId = r.id;
    await drafts.issueDraftInvoice(tx, accounts, r.id);
  });
  plan(at(15, "12:24"), "Counter sale payment", async (tx) => {
    const [inv] = await tx.select({ total: s.invoice.total }).from(s.invoice).where(eq(s.invoice.id, counterSaleId!));
    await payments.recordPayment(tx, accounts, {
      customerId: customerIds.get("harish")!,
      method: "cash",
      amount: inv!.total,
      allocations: [{ invoiceId: counterSaleId!, amount: inv!.total }],
    });
  });

  finishedVisit(visit("H13", "V1", 44_780), {
    d: 11,
    bay: "Lift 1",
    complaint: "Clunking from the front suspension over potholes",
    lines: [svcLine("Suspension & Steering Repair"), partLine("SHK-SW-F", "2"), labour("Wheel Alignment & Balancing", 800, 45)],
    method: "cash",
    recommendation: { text: "Rear brake shoes at 40%; check at the next service", priority: "medium", dueKm: 50_000 },
  });
  finishedVisit(visit("H14", "V21", 86_400), {
    d: 5,
    bay: "Lift 2",
    complaint: "Fleet periodic service; battery warning on the dashboard",
    lines: [labour("Periodic Service (diesel)", 1800, 120), partLine("EO-5W30-4L", "2"), partLine("BAT-60AH", "1"), svcLine("Battery Testing & Replacement")],
    method: "upi",
    reference: "UPI 845502193377",
    who: { name: "Salim Khan", phone: "9785523410", relation: "driver" },
  });

  // =====================================================================================
  // RWR cases
  // =====================================================================================
  // Estimate rejected on cost, handed back, will return.
  {
    const v = visit("R2", "V8", 55_960);
    checkIn(v, at(30, "10:00"), "Quote for machine polishing and ceramic coating");
    estimate(v, at(30, "10:40"), [svcLine("Machine Polishing & Waxing"), svcLine("Ceramic / Graphene Coating")]);
    plan(at(29, "11:00"), "R2: reject estimate", async (tx) => {
      await est.rejectEstimate(tx, owner, need(v.estimateId, "estimate", v), { reason: "cost_too_high", note: "Found a ceramic package for ₹9,500 elsewhere" });
    });
    handBack(v, at(29, "11:30"));
    followUp(v, at(29, "17:00"), "will_return", "Will come back for polishing only after the wedding season.", dateIn(7));
  }
  // RWR at job sheet stage: the gearbox job takes too long.
  {
    const v = visit("R3", "V7", 31_480);
    checkIn(v, at(4, "09:45"), "Whining noise from the gearbox in 2nd and 3rd gear");
    estimate(v, at(4, "10:30"), [svcLine("Gearbox & Transmission Repair"), partLine("GO-75W90-1L", "3")]);
    approve(v, at(4, "12:00"));
    assign(v, at(4, "12:05"), "Lift 2", 6 * 24);
    tasks(v, at(3, "10:00"), 1, "in_progress");
    plan(at(3, "15:00"), "R3: RWR from the job sheet", async (tx) => {
      await sheets.returnSheetWithoutRepair(tx, owner, need(v.woId, "job sheet", v), {
        reason: "time_too_long",
        note: "Gearbox overhaul needs 6 days; customer needs the car for an outstation trip",
      });
    });
    followUp(v, at(2, "11:00"), "not_interested", "Getting it done at the Tata service centre under extended warranty.", null);
  }
  // RWR at check-in: wanted a quote only.
  {
    const v = visit("R1", "V3", 39_870);
    checkIn(v, at(3, "10:20"), "Clutch slipping; wants a price for clutch replacement");
    plan(at(3, "11:05"), "R1: RWR at check-in", async (tx) => {
      await jobs.returnWithoutRepair(tx, owner, need(v.jobId, "job", v), { reason: "repair_elsewhere", note: "Getting the clutch done at the dealer under extended warranty" });
    });
  }

  // =====================================================================================
  // Open work today
  // =====================================================================================
  // Checked in, awaiting a decision.
  {
    const v = visit("O1", "V25", 8_420);
    checkIn(v, ago(95), "Check engine light on; pickup feels low on the highway");
  }
  {
    const v = visit("O2", "V17", 20_110);
    checkIn(v, ago(35), "Periodic service due at 20,000 km; musty smell from the AC", "appointment");
  }
  // Inspection: a draft with some items checked, and one just started.
  {
    const v = visit("O3", "V15", 57_340);
    checkIn(v, ago(300), "Grinding noise from the front wheels while braking");
    startInspection(v, ago(285), "pre_service", "high");
    saveInspection(
      v,
      ago(200),
      checklist(
        {
          "Brake Fluid": finding("low", { remarks: "Below MIN mark" }),
          "Front Brake Pads": finding("worn", { remarks: "Pads down to 2 mm" }),
          "Brake Discs & Drums": finding("cracked", { part: "BD-NX-F", remarks: "Front left disc scored and cracked" }),
          "Rear Bumper": finding("scratched", { remarks: "Minor scuff, customer aware" }),
        },
        { upTo: 21 },
      ),
    );
  }
  {
    const v = visit("O4", "V23", 33_905);
    checkIn(v, ago(150), "Front bumper and left headlamp damaged in a minor collision; insurance claim", "tow_in");
    startInspection(v, ago(120), "insurance_survey", "high");
  }
  // Estimates sent: one awaiting approval, one expired.
  {
    const v = visit("O5", "V16", 68_200);
    checkIn(v, at(1, "11:15"), "AC not cooling; rattling noise when the AC is on");
    estimate(v, at(1, "12:40"), [svcLine("AC Cooling Diagnosis"), svcLine("AC Compressor Repair"), svcLine("AC Service & Gas Refill")], "Compressor clutch replacement included.");
  }
  {
    const v = visit("O6", "V18", 61_045);
    checkIn(v, at(20, "10:05"), "Dent on the rear bumper and scratches on the left doors");
    estimate(v, at(20, "11:30"), [svcLine("Denting & Panel Repair"), svcLine("Single Panel Painting", "2"), svcLine("Scratch Removal")], "Paint match to Grandeur Grey.");
  }
  // In service: in progress, awaiting parts (PO raised), paused.
  {
    const v = visit("O7", "V11", 81_250);
    checkIn(v, at(1, "09:50"), "80,000 km service; clutch slipping on inclines", "appointment");
    estimate(v, at(1, "10:30"), [svcLine("Clutch Repair & Replacement"), labour("Periodic Service (80,000 km)", 1800, 150), partLine("EO-5W30-4L", "2"), partLine("GO-75W90-1L", "2"), svcLine("Engine Bay Cleaning")]);
    approve(v, at(1, "12:10"));
    assign(v, at(1, "12:15"), "Lift 2", 54);
    tasks(v, ago(240), 1);
    tasks(v, ago(120), 1);
  }
  {
    const v = visit("O8", "V13", 38_960);
    checkIn(v, at(2, "10:30"), "Front suspension noise over bumps; car dips under braking");
    estimate(v, at(2, "11:00"), [svcLine("Suspension & Steering Repair"), partLine("SHK-SW-F", "2"), labour("Wheel Alignment & Balancing", 800, 45)]);
    approve(v, at(2, "12:30"));
    assign(v, at(2, "12:35"), "Lift 1", 72);
    plan(at(2, "12:50"), "O8: the job card's draft PO (raised with its parts)", async (tx) => {
      const woId = need(v.woId, "job sheet", v);
      const [draft] = await tx
        .select({ id: s.purchaseOrder.id })
        .from(s.purchaseOrder)
        .where(and(eq(s.purchaseOrder.garageId, owner.garage.id), eq(s.purchaseOrder.workOrderId, woId), eq(s.purchaseOrder.status, "draft")));
      shortagePo = draft?.id ?? (await sheets.raisePurchaseOrderForShortages(tx, owner, woId)).id;
    });
    plan(at(2, "14:00"), "O8: place the PO", async (tx) => {
      await po.placePurchaseOrder(tx, owner, shortagePo!);
    });
  }
  {
    const v = visit("O9", "V5", 14_380);
    checkIn(v, at(1, "15:00"), "Driver-side power window stuck; central locking works intermittently");
    estimate(v, at(1, "15:30"), [svcLine("Power Window Repair"), svcLine("Central Locking Repair"), svcLine("Wiring & Fuse Repair"), partLine("FUSE-KIT", "1")]);
    approve(v, at(1, "16:30"));
    assign(v, at(1, "16:35"), "Bay 1", 24);
    tasks(v, ago(300), 1);
    plan(ago(260), "O9: pause", async (tx) => {
      await sheets.pauseWorkOrder(tx, tech, need(v.woId, "job sheet", v), "Waiting for the customer to approve a new window regulator (₹4,200)");
    });
  }
  // Awaiting QC.
  {
    const v = visit("O10", "V12", 27_640);
    checkIn(v, at(1, "16:10"), "Brakes squeak; AC airflow weak");
    estimate(v, at(1, "16:40"), [svcLine("Brake Repair"), partLine("BF-DOT4-500", "1"), svcLine("Cabin AC Filter Replacement"), partLine("CF-I20", "1")]);
    approve(v, at(1, "17:30"));
    assign(v, at(1, "17:35"), "Bay 1", 44);
    tasks(v, ago(180));
    completeWork(v, ago(90));
  }
  {
    const v = visit("O11", "V22", 10_220);
    checkIn(v, at(1, "10:20"), "10,000 km fleet service", "pick_up");
    estimate(v, at(1, "10:50"), [labour("Periodic Service (10,000 km)", 1100, 90), partLine("OF-K11", "1"), partLine("EO-10W30-1L", "3.5"), svcLine("Premium Foam Wash")]);
    approve(v, at(1, "11:40"));
    assign(v, at(1, "11:45"), "Detailing", 54);
    tasks(v, ago(150));
    completeWork(v, ago(60));
  }
  // Ready for delivery: invoice issued and unpaid; paid with a gate pass waiting at the gate.
  {
    const v = visit("O12", "V26", 64_310);
    checkIn(v, at(2, "09:30"), "Wipers smear; headlights dim at night");
    estimate(v, at(2, "10:00"), [partLine("WB-24-16", "1"), svcLine("Headlight & Taillight Repair"), partLine("HB-H4", "2"), svcLine("Exterior Car Wash")]);
    approve(v, at(2, "11:00"));
    assign(v, at(2, "11:05"), "Bay 1", 30);
    tasks(v, at(1, "14:00"));
    completeWork(v, at(1, "16:00"));
    qcCheck(v, at(1, "17:00"));
    issue(v, ago(180));
  }
  {
    const v = visit("O13", "V19", 92_870);
    checkIn(v, at(1, "09:15"), "Fleet periodic service at 92,000 km", "pick_up");
    estimate(v, at(1, "09:45"), [labour("Periodic Service (diesel)", 1800, 120), partLine("EO-5W30-4L", "2"), partLine("CL-PRE-1L", "2"), svcLine("Engine Bay Cleaning")]);
    approve(v, at(1, "10:30"));
    assign(v, at(1, "10:35"), "Lift 1", 8);
    tasks(v, at(1, "15:00"));
    completeWork(v, at(1, "16:30"));
    qcCheck(v, at(1, "17:30"));
    issue(v, ago(240));
    pay(v, ago(100), "upi", "balance", "UPI 902215538470");
    handover(v, ago(50));
    gatePass(v, ago(30), { name: "Bhanwar Lal", phone: "9928011456", relation: "driver" });
  }

  // Register each customer and vehicle a few minutes before the vehicle's first check-in.
  const firstSeen = new Map<string, number>();
  for (const v of visits) {
    if (v.checkInAt === undefined) continue;
    firstSeen.set(v.veh.key, Math.min(firstSeen.get(v.veh.key) ?? Infinity, v.checkInAt));
  }
  for (const veh of VEHICLES) {
    const first = firstSeen.get(veh.key);
    if (first === undefined) throw new Error(`Vehicle ${veh.key} has no visit.`);
    plan(new Date(first - 7 * 60_000), `Register ${veh.reg}`, async (tx) => {
      if (!customerIds.has(veh.owner)) await registerCustomer(tx, CUSTOMERS.find((c) => c.key === veh.owner)!);
      await registerVehicle(tx, veh);
    });
  }

  async function registerCustomer(tx: Tx, c: CustomerSpec) {
    const gstin = c.gstinBase ? withChecksum(c.gstinBase) : null;
    if (gstin && !gstinChecksumValid(gstin)) throw new Error(`GSTIN for ${c.name} fails the checksum.`);
    const st = stateId(c.state ?? "RJ");
    const code = await allocateNumber(tx, { garageId, garageCode: g!.code, kind: "customer" });
    const phone = `+91${c.phone}`;
    const [row] = await tx
      .insert(s.customer)
      .values({
        garageId,
        code,
        createdBy: owner.user.id,
        name: c.name,
        phone,
        whatsapp: phone,
        email: c.email ?? null,
        type: c.type,
        companyName: c.type === "individual" ? null : c.name,
        gstin,
        addressLine1: c.address,
        addressLine2: c.area,
        stateId: st,
        cityId: cityId(st, c.city ?? "Jaipur"),
        pincode: c.pincode,
        preferredChannel: c.channel,
        tags: c.tags ?? [],
        notes: c.notes ?? null,
      })
      .returning({ id: s.customer.id });
    await logActivity(tx, owner, { action: "create", entityType: "customer", entityId: row!.id, summary: `Added customer ${c.name} (${code})` });
    customerIds.set(c.key, row!.id);
    counts.customers++;
  }

  async function registerVehicle(tx: Tx, veh: VehicleSpec) {
    const owner_ = customerIds.get(veh.owner)!;
    const variant = variants.find((x) => x.make === veh.make && x.model === veh.model && x.variant === veh.variant);
    const [row] = await tx
      .insert(s.vehicle)
      .values({
        garageId,
        customerId: owner_,
        qrToken: newQrToken(),
        createdBy: owner.user.id,
        registrationNo: veh.reg,
        registrationKey: registrationKey(veh.reg),
        make: veh.make,
        model: veh.model,
        variant: veh.variant,
        variantId: variant?.id ?? null,
        year: veh.year,
        fuel: veh.fuel,
        transmission: variant?.transmission ?? "manual",
        colour: veh.colour,
        insuranceProvider: veh.insurer ?? null,
        insuranceExpiry: veh.insuranceInDays === undefined ? null : dateIn(veh.insuranceInDays),
        pucExpiry: veh.pucInDays === undefined ? null : dateIn(veh.pucInDays),
        nextServiceDue: veh.nextServiceInDays === undefined ? null : dateIn(veh.nextServiceInDays),
      })
      .returning({ id: s.vehicle.id });
    await tx.insert(s.vehicleOwnership).values({ garageId, vehicleId: row!.id, customerId: owner_, changedBy: owner.user.id });
    const c = CUSTOMERS.find((x) => x.key === veh.owner)!;
    await logActivity(tx, owner, { action: "create", entityType: "vehicle", entityId: row!.id, summary: `Added ${veh.reg} (${veh.make} ${veh.model}) for ${c.name}` });
    vehicleIds.set(veh.key, row!.id);
    counts.vehicles++;
  }

  // ---------- Run ----------
  steps.sort((a, b) => a.at - b.at || a.seq - b.seq);
  await db.insert(s.garageSetting).values({ garageId, key: MARKER, value: { status: "loading", startedAt: new Date().toISOString() }, updatedBy: owner.user.id });

  const windows: Win[] = [];
  console.log(`Running ${steps.length} steps…`);
  for (const [i, step] of steps.entries()) {
    const start = Date.now();
    try {
      await db.transaction(step.run);
    } catch (err) {
      console.error(`\nStep ${i + 1}/${steps.length} failed: ${step.label}`);
      throw err;
    }
    const end = Date.now();
    windows.push({ s: start - 1, e: end + 1, t: step.at });
    await sleep(4);
    if ((i + 1) % 50 === 0) console.log(`  ${i + 1} steps done`);
  }

  // ---------- Backdate ----------
  console.log("Backdating timestamps…");
  const lit = (ms: number) => `'${new Date(ms).toISOString()}'::timestamptz`;
  const lo = lit(Math.min(...windows.map((w) => w.s)));
  const hi = lit(Math.max(...windows.map((w) => w.e)));
  const deltaCase = (col: string) => `(case ${windows.map((w) => `when ${col} between ${lit(w.s)} and ${lit(w.e)} then interval '${w.t - w.s} milliseconds'`).join(" ")} else interval '0' end)`;
  const ident = (x: string) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(x)) throw new Error(`Unexpected identifier ${x}`);
    return `"${x}"`;
  };
  const gid = `'${garageId}'`;
  /** Child tables without garage_id: [foreign key, parent table]. */
  const PARENT: Record<string, [string, string]> = {
    work_order_task: ["work_order_id", "work_order"],
    work_order_line: ["work_order_id", "work_order"],
    estimate_line: ["estimate_id", "estimate"],
    invoice_line: ["invoice_id", "invoice"],
    inspection_item: ["inspection_id", "inspection"],
    qc_check_item: ["qc_check_id", "qc_check"],
    payment_allocation: ["payment_id", "payment"],
    purchase_order_line: ["purchase_order_id", "purchase_order"],
  };
  /** Future-dated columns follow their row's own shift instead of a window. */
  const RELATIVE: Record<string, [string, string]> = {
    "estimate.valid_until": ["estimate", "sent_at"],
    "gate_pass.otp_expires_at": ["gate_pass", "created_at"],
  };
  const SKIP = new Set([...Object.keys(RELATIVE), "work_order.expected_delivery_at", "rwr_case.follow_up_at"]);

  await db.transaction(async (tx) => {
    for (const [qualified, [table, key]] of Object.entries(RELATIVE)) {
      const col = qualified.split(".")[1]!;
      await tx.execute(
        sql.raw(`update ${ident(table)} set ${ident(col)} = ${ident(col)} + ${deltaCase(ident(key))} where garage_id = ${gid} and ${ident(key)} between ${lo} and ${hi} and ${ident(col)} is not null`),
      );
    }
    const cols = await tx.execute<{ t: string; c: string; scoped: boolean }>(
      sql.raw(`select c.table_name as t, c.column_name as c,
          exists (select 1 from information_schema.columns g where g.table_schema = 'public' and g.table_name = c.table_name and g.column_name = 'garage_id') as scoped
        from information_schema.columns c
        where c.table_schema = 'public' and c.data_type = 'timestamp with time zone'
        order by 1, 2`),
    );
    for (const { t, c, scoped } of cols.rows) {
      if (SKIP.has(`${t}.${c}`)) continue;
      const col = ident(c);
      const set = `${col} = ${col} + ${deltaCase(col)}`;
      if (scoped) {
        await tx.execute(sql.raw(`update ${ident(t)} set ${set} where garage_id = ${gid} and ${col} between ${lo} and ${hi}`));
      } else if (PARENT[t]) {
        const [fk, parent] = PARENT[t]!;
        await tx.execute(sql.raw(`update ${ident(t)} set ${set} where ${col} between ${lo} and ${hi} and ${ident(fk)} in (select id from ${ident(parent)} where garage_id = ${gid})`));
      }
    }

    // Due dates: the issue date in India, or the agreed Pay Later date.
    const ids = [...demoInvoices];
    if (ids.length) {
      await tx.execute(
        sql`update invoice set due_date = (issued_at at time zone 'Asia/Kolkata')::date where garage_id = ${garageId} and issued_at is not null and id in (${sql.join(
          ids.map((x) => sql`${x}`),
          sql`, `,
        )})`,
      );
    }
    for (const [id, due] of dueDates) await tx.update(s.invoice).set({ dueDate: due }).where(and(eq(s.invoice.id, id), eq(s.invoice.garageId, garageId)));

    // History notifications are old news: mark them read; today's stay unread.
    await tx.execute(sql`update notification set read_at = created_at + interval '25 minutes' where garage_id = ${garageId} and read_at is null and created_at < now() - interval '1 day'`);

    // Odometer on the vehicle record = the latest reading.
    await tx.execute(sql`update vehicle v set odometer_km = x.km from (select vehicle_id, max(odometer_in) km from job where garage_id = ${garageId} group by vehicle_id) x where v.id = x.vehicle_id and v.garage_id = ${garageId} and v.odometer_km is null`);

    await tx
      .update(s.garageSetting)
      .set({ value: { status: "complete", loadedAt: new Date().toISOString(), steps: steps.length }, updatedAt: new Date() })
      .where(and(eq(s.garageSetting.garageId, garageId), eq(s.garageSetting.key, MARKER)));
  });

  // ---------- Summary ----------
  const q = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => (await db.execute<T>(query)).rows;
  const byStage = await q<{ stage: string; n: number }>(sql`select stage, count(*)::int n from job where garage_id = ${garageId} group by stage order by 2 desc`);
  const inv = await q<{ status: string; payment_status: string; n: number; total: string; paid: string }>(
    sql`select status, payment_status, count(*)::int n, sum(total)::text total, sum(amount_paid)::text paid from invoice where garage_id = ${garageId} group by 1, 2 order by 1, 2`,
  );
  const [paid] = await q<{ n: number; total: string }>(sql`select count(*)::int n, coalesce(sum(amount), 0)::text total from payment where garage_id = ${garageId}`);
  const rwrRows = await q<{ job_number: string; stage: string; reason: string; follow_up_status: string; handed_back: boolean }>(
    sql`select j.job_number, r.stage, r.reason, r.follow_up_status, r.handed_back_at is not null handed_back from rwr_case r join job j on j.id = r.job_id where r.garage_id = ${garageId} order by j.job_number`,
  );
  const pos = await q<{ number: string; status: string }>(sql`select number, status from purchase_order where garage_id = ${garageId} order by number`);

  console.log(`\nDemo data loaded into CVG001: ${counts.customers} customers, ${counts.vehicles} vehicles, ${visits.length} visits.`);
  console.log("Jobs by stage:", byStage.map((r) => `${r.stage} ${r.n}`).join(", "));
  console.log("Invoices:");
  for (const r of inv) console.log(`  ${r.status}/${r.payment_status}: ${r.n} (total ${formatINR(Number(r.total) / 100)}, paid ${formatINR(Number(r.paid) / 100)})`);
  console.log(`Payments: ${paid!.n} totalling ${formatINR(Number(paid!.total) / 100)}`);
  console.log("RWR:", rwrRows.map((r) => `${r.job_number} ${r.stage}/${r.reason}/${r.follow_up_status}${r.handed_back ? "/handed back" : ""}`).join("; "));
  console.log("Purchase orders:", pos.map((r) => `${r.number} ${r.status}`).join(", "));
  console.log("Where to look:");
  for (const v of visits) console.log(`  ${v.label.padEnd(4)} ${v.jobNumber ?? "-"}  ${v.veh.reg}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
