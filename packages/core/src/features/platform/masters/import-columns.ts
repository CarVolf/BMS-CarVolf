import type { PlatformArea } from "@bms-carvolf/config/modules";
import type { DeleteAllKind } from "./schemas";

/*
 * The columns of each master list's import file, which are also the columns of its CSV export
 * (/admin/master/export/<kind>), so an exported file can be edited and imported back. Headers
 * match ignoring case, spaces and punctuation; column order doesn't matter. A file needs every
 * column (a blank cell is a value: it clears the field on an update).
 */

export type MasterListKind = DeleteAllKind;

export type ImportColumn = {
  header: string;
  /** The cell can't be blank. Every column must be in the file either way. */
  required?: boolean;
  /** Form fields whose errors belong to this column. */
  fields?: string[];
  /** What the cell takes, shown in the import dialog. */
  hint?: string;
};

export type ImportList = {
  /** "Inventory Master items". */
  title: string;
  area: PlatformArea;
  /** Facilities and vehicle options: only Super Admins add or edit them. */
  superAdmin?: boolean;
  /** How a row finds the one it updates; anything else is added. */
  matchOn: string;
  columns: ImportColumn[];
};

const STATUS: ImportColumn = { header: "Status", fields: ["status"], hint: "Active, Inactive or Upcoming; blank is Active" };
const OPTION_STATUS: ImportColumn = { header: "Status", fields: ["status"], hint: "Active or Inactive; blank is Active" };
const option = (title: string): ImportList => ({
  title,
  area: "vehicle_master",
  superAdmin: true,
  matchOn: "Name",
  columns: [{ header: "Name", required: true, fields: ["name"] }, OPTION_STATUS],
});

export const IMPORT_LISTS: Record<MasterListKind, ImportList> = {
  inventory: {
    title: "Inventory Master items",
    area: "parts_master",
    matchOn: "Part Number. A blank part number adds a new item with the next number",
    columns: [
      { header: "Part Number", fields: ["partNumber"], hint: "Blank for a new item: numbered CV-<category>-NNN" },
      { header: "Name", required: true, fields: ["name"] },
      { header: "Type", required: true, fields: ["type"], hint: "Part, Consumable, Tool or Other" },
      { header: "Category", fields: ["categoryId"], hint: "A part category in the Parts Master" },
      { header: "Brand", fields: ["brandId"], hint: "A brand in the Parts Master" },
      { header: "Unit", required: true, fields: ["unit"], hint: "nos, litre, can, set or pair" },
      { header: "HSN Code", fields: ["hsnCode"] },
      { header: "GST %", required: true, fields: ["taxRate"], hint: "0, 5, 12, 18, 28 or 40" },
      { header: "MRP", fields: ["mrp"], hint: "Rupees, e.g. 1250.50" },
      { header: "Selling Price", fields: ["sellingPrice"], hint: "Rupees, GST extra" },
      { header: "Universal", fields: ["isUniversal"], hint: "Yes or No; blank is No" },
      { header: "Fits Models", fields: ["modelIds"], hint: "Make - Model, separated by ; e.g. Maruti Suzuki - Swift; Hyundai - i20" },
      { header: "Active", fields: ["isActive"], hint: "Yes or No; blank is Yes" },
      { header: "Description", fields: ["description"] },
    ],
  },
  partCategories: {
    title: "part categories",
    area: "parts_master",
    matchOn: "Name",
    columns: [
      { header: "Name", required: true, fields: ["name"] },
      { header: "HSN Code", fields: ["hsnCode"] },
      { header: "GST %", fields: ["defaultTaxRate"], hint: "0, 5, 12, 18, 28 or 40" },
    ],
  },
  partBrands: {
    title: "brands",
    area: "parts_master",
    matchOn: "Name",
    columns: [
      { header: "Name", required: true, fields: ["name"] },
      { header: "OEM", fields: ["isOem"], hint: "Yes or No; blank is No" },
    ],
  },
  facilities: {
    title: "facilities",
    area: "service_master",
    superAdmin: true,
    matchOn: "Name",
    columns: [{ header: "Name", required: true, fields: ["name"] }],
  },
  services: {
    title: "services",
    area: "service_master",
    matchOn: "Category and Name. A category not in the Service Master is added",
    columns: [
      { header: "Category", required: true, fields: ["categoryId"] },
      { header: "Name", required: true, fields: ["name"] },
      { header: "Description", fields: ["description"] },
      { header: "SAC Code", fields: ["sacCode"] },
      { header: "Price", required: true, fields: ["price"], hint: "Rupees, GST extra" },
      { header: "Minutes", required: true, fields: ["minutes"], hint: "Whole minutes, e.g. 90" },
      { header: "GST %", required: true, fields: ["taxRate"], hint: "0, 5, 12, 18, 28 or 40" },
      STATUS,
    ],
  },
  makes: {
    title: "manufacturers",
    area: "vehicle_master",
    matchOn: "Name",
    columns: [
      { header: "Name", required: true, fields: ["name"] },
      { header: "Segment", required: true, fields: ["segment"], hint: "A segment in the Vehicle Master, e.g. Mass" },
      { header: "Country", fields: ["country"] },
      STATUS,
    ],
  },
  models: {
    title: "models",
    area: "vehicle_master",
    matchOn: "Manufacturer and Name",
    columns: [
      { header: "Manufacturer", required: true, fields: ["makeId"] },
      { header: "Name", required: true, fields: ["name"] },
      { header: "Body Type", fields: ["bodyType"], hint: "Hatchback, Sedan, SUV and so on" },
      { header: "Launch Year", fields: ["launchYear"] },
      STATUS,
    ],
  },
  variants: {
    title: "variants",
    area: "vehicle_master",
    matchOn: "Manufacturer, Model, Name, Fuel and Transmission",
    columns: [
      { header: "Manufacturer", required: true, fields: ["makeId"] },
      { header: "Model", required: true, fields: ["modelId"] },
      { header: "Name", required: true, fields: ["name"] },
      { header: "Fuel", required: true, fields: ["fuel"], hint: "A fuel type in the Vehicle Master, e.g. Petrol" },
      { header: "Transmission", required: true, fields: ["transmission"], hint: "e.g. Manual, AMT" },
      { header: "Engine cc", fields: ["engineCc"] },
      STATUS,
    ],
  },
  fuel: option("fuel types"),
  transmission: option("transmissions"),
  segment: option("segments"),
  states: {
    title: "states",
    area: "locations",
    matchOn: "RTO Code",
    columns: [
      { header: "Name", required: true, fields: ["name"] },
      { header: "RTO Code", required: true, fields: ["code"], hint: "Two letters, e.g. RJ" },
      { header: "GST Code", required: true, fields: ["gstCode"], hint: "Two digits, e.g. 08" },
      { header: "Union Territory", fields: ["isUnionTerritory"], hint: "Yes or No; blank is No" },
    ],
  },
  cities: {
    title: "cities",
    area: "locations",
    matchOn: "State and Name",
    columns: [
      { header: "State", required: true, fields: ["stateId"], hint: "State name or RTO code" },
      { header: "Name", required: true, fields: ["name"] },
    ],
  },
};

/** File name of a list's export, before the date. */
export const exportFileName = (kind: MasterListKind) => `master-${kind.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
