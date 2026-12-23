import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, smallint, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { partType, paymentMethod, purchaseOrderStatus, stockCountKind, stockCountStatus, stockReason, stockTransferStatus, supplierBillStatus } from "./enums";
import { idempotencyKey, money, pk, qty, rateBp, rowVersion, softDelete, timestamps, tstz } from "./_columns";
import { user } from "./auth";
import { inventoryMaster, partBrandMaster, partCategoryMaster, serviceMasterPart, vehicleModel } from "./platform";
import { workOrder } from "./service";
import { branch, garage, garageService } from "./tenancy";

/*
 * Inventory. The catalogue (part) is per garage; quantities are per branch (stock_level).
 * stock_movement is the append-only ledger and the source of truth; stock_level is a cache
 * updated in the same transaction as each movement.
 */

const garageId = () =>
  uuid()
    .notNull()
    .references(() => garage.id, { onDelete: "cascade" });

/*
 * The garage's own part categories and brands (Settings → Parts Master), offered beside the
 * shared CarVolf lists (part_category_master, part_brand_master). Names are unique per garage,
 * ignoring case. A part points at either a shared or a garage entry and keeps the name as a
 * snapshot in part.category / part.brand, which the catalogue filters on.
 */
export const garagePartCategory = pgTable(
  "garage_part_category",
  {
    id: pk(),
    garageId: garageId(),
    name: text().notNull(),
    hsnCode: text(),
    defaultTaxRate: rateBp(),
    ...timestamps,
  },
  (t) => [uniqueIndex("garage_part_category_name_uq").on(t.garageId, sql`lower(${t.name})`)],
);

export const garagePartBrand = pgTable(
  "garage_part_brand",
  {
    id: pk(),
    garageId: garageId(),
    name: text().notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex("garage_part_brand_name_uq").on(t.garageId, sql`lower(${t.name})`)],
);

export const part = pgTable(
  "part",
  {
    id: pk(),
    garageId: garageId(),
    partNumber: text().notNull(), // SKU / part no., e.g. BP-SW-1102
    name: text().notNull(),
    type: partType().notNull().default("part"),
    categoryId: uuid().references(() => partCategoryMaster.id, { onDelete: "set null" }),
    garageCategoryId: uuid().references(() => garagePartCategory.id, { onDelete: "set null" }),
    category: text(), // name snapshot of the shared or garage category
    brandId: uuid().references(() => partBrandMaster.id, { onDelete: "set null" }),
    garageBrandId: uuid().references(() => garagePartBrand.id, { onDelete: "set null" }),
    brand: text(), // name snapshot of the shared or garage brand, or a one-off name
    description: text(),
    unit: text().notNull().default("nos"), // nos, litre, can, set, pair (older parts may say kg)
    hsnCode: text(),
    taxRate: rateBp().notNull().default(1800),
    purchasePrice: money(),
    sellingPrice: money().notNull(),
    mrp: money(),
    reorderLevel: qty(),
    maxLevel: qty(),
    isUniversal: boolean().notNull().default(false),
    /**
     * In Stock / Out of Stock, set by hand, for garages that don't track quantities
     * (Settings → Inventory, trackQuantity off). Garages that track quantities ignore it.
     */
    isAvailable: boolean().notNull().default(true),
    /** The Inventory Master item this part was imported from; the part is the garage's own copy. */
    inventoryMasterId: uuid().references(() => inventoryMaster.id, { onDelete: "set null" }),
    /** Keeps batches (number and expiry): for paint, coatings and chemicals, not for most parts. */
    trackBatches: boolean().notNull().default(false),
    imageKeys: text().array().notNull().default([]),
    isActive: boolean().notNull().default(true),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex("part_garage_number_uq").on(t.garageId, t.partNumber).where(sql`${t.deletedAt} is null`),
    index("part_garage_name_idx").on(t.garageId, t.name),
    index("part_garage_category_idx").on(t.garageId, t.category),
    uniqueIndex("part_garage_inventory_master_uq").on(t.garageId, t.inventoryMasterId).where(sql`${t.deletedAt} is null and ${t.inventoryMasterId} is not null`),
  ],
);

/** Models a part fits. Universal parts have no rows here. */
export const partCompatibility = pgTable(
  "part_compatibility",
  {
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "cascade" }),
    vehicleModelId: uuid()
      .notNull()
      .references(() => vehicleModel.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.partId, t.vehicleModelId] }), index("part_compat_model_idx").on(t.vehicleModelId)],
);

export const stockLevel = pgTable(
  "stock_level",
  {
    garageId: garageId(),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "cascade" }),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    onHand: qty().notNull().default("0"),
    /** Held by open job cards, not yet issued. available = on_hand − reserved. */
    reserved: qty().notNull().default("0"),
    /** What on hand cost, in paise. Null: not costed yet, so worth on hand × the part's purchase price. */
    value: money(),
    /** The average cost per unit, kept when stock runs out. */
    unitCost: money(),
    rack: text(),
    shelf: text(),
    updatedAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.partId, t.branchId] }),
    index("stock_level_garage_branch_idx").on(t.garageId, t.branchId),
    check("stock_level_reserved_nonneg", sql`${t.reserved} >= 0`),
  ],
);

/**
 * What is on hand of a part that keeps batches, by batch number and expiry. Its rows add up to
 * stock_level.on_hand; the row with neither is stock nobody identified, and the only one that can go
 * below zero. Empty rows stay, for the movements that point at them.
 */
export const stockBatch = pgTable(
  "stock_batch",
  {
    id: pk(),
    garageId: garageId(),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "cascade" }),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    batchNo: text(),
    /** The last day it can be used. */
    expiresOn: date(),
    onHand: qty().notNull().default("0"),
    receivedAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    // The same batch received twice is one batch.
    unique("stock_batch_uq").on(t.partId, t.branchId, t.batchNo, t.expiresOn).nullsNotDistinct(),
    index("stock_batch_garage_expiry_idx").on(t.garageId, t.branchId, t.expiresOn),
    check("stock_batch_on_hand", sql`${t.onHand} >= 0 or (${t.batchNo} is null and ${t.expiresOn} is null)`),
  ],
);

export const stockMovement = pgTable(
  "stock_movement",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "restrict" }),
    /** Signed: + in, − out. */
    quantity: qty().notNull(),
    reason: stockReason().notNull(),
    unitCost: money(),
    /** What it added to the stock's value, in paise; negative going out. Null when stock wasn't costed. */
    value: money(),
    /** The batch it moved, for a part that keeps them. A move across two batches is two rows. */
    batchId: uuid().references(() => stockBatch.id, { onDelete: "set null" }),
    /** What caused it: purchase_order_line, work_order_line, transfer… */
    refType: text(),
    refId: uuid(),
    note: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    index("stock_movement_part_idx").on(t.partId, t.branchId, t.createdAt),
    index("stock_movement_garage_created_idx").on(t.garageId, t.createdAt),
    index("stock_movement_ref_idx").on(t.refType, t.refId),
    index("stock_movement_batch_idx").on(t.batchId).where(sql`${t.batchId} is not null`),
    check("stock_movement_nonzero", sql`${t.quantity} <> 0`),
  ],
);

/**
 * A physical count of a branch's store. People enter what is on the shelf while stock keeps moving;
 * approving applies each line's difference, never its total (features/inventory/stock-counts).
 */
export const stockCount = pgTable(
  "stock_count",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    number: text().notNull(), // SC-0001
    kind: stockCountKind().notNull(),
    status: stockCountStatus().notNull().default("counting"),
    /** partial: the part categories to count, by name as on part.category. */
    categories: text().array(),
    note: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    submittedBy: text().references(() => user.id, { onDelete: "set null" }),
    submittedAt: tstz(),
    /** Who approved or cancelled it, and when. */
    closedBy: text().references(() => user.id, { onDelete: "set null" }),
    closedAt: tstz(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("stock_count_garage_number_uq").on(t.garageId, t.number),
    // One open count per branch, so two counts can't both correct the same part.
    uniqueIndex("stock_count_branch_open_uq").on(t.branchId).where(sql`${t.status} in ('counting','submitted')`),
    index("stock_count_garage_branch_idx").on(t.garageId, t.branchId, t.createdAt),
  ],
);

export const stockCountLine = pgTable(
  "stock_count_line",
  {
    id: pk(),
    garageId: garageId(),
    countId: uuid()
      .notNull()
      .references(() => stockCount.id, { onDelete: "cascade" }),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "cascade" }),
    /** Everything on the shelf, parts held for job cards included. */
    counted: qty().notNull(),
    /** What the system had when this was entered: the difference is worked out against it. */
    onHandWhenCounted: qty().notNull(),
    countedBy: text().references(() => user.id, { onDelete: "set null" }),
    countedAt: tstz().notNull().defaultNow(),
    note: text(),
  },
  (t) => [
    uniqueIndex("stock_count_line_part_uq").on(t.countId, t.partId),
    index("stock_count_line_part_idx").on(t.partId),
    check("stock_count_line_counted_nonneg", sql`${t.counted} >= 0`),
  ],
);

export const supplier = pgTable(
  "supplier",
  {
    id: pk(),
    garageId: garageId(),
    name: text().notNull(),
    type: text(), // distributor, OEM dealer, local vendor…
    gstin: text(),
    pan: text(),
    contactPerson: text(),
    phone: text(),
    email: text(),
    address: text(),
    paymentTermsDays: smallint(),
    creditLimit: money(),
    /** Bank details; show masked, restrict to inventory "settings" right. */
    bankDetails: jsonb().$type<Record<string, string>>(),
    isDefault: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    index("supplier_garage_name_idx").on(t.garageId, t.name),
    uniqueIndex("supplier_garage_name_lower_uq").on(t.garageId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
  ],
);

export const purchaseOrder = pgTable(
  "purchase_order",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    supplierId: uuid()
      .notNull()
      .references(() => supplier.id, { onDelete: "restrict" }),
    number: text().notNull(), // CVG001_0091
    status: purchaseOrderStatus().notNull().default("draft"),
    /** Raised from a job card's missing parts; such POs cannot be deleted. */
    workOrderId: uuid().references(() => workOrder.id, { onDelete: "set null" }),
    expectedDate: date(),
    paymentTermsDays: smallint(),
    subtotal: money().notNull().default(0),
    taxTotal: money().notNull().default(0),
    total: money().notNull().default(0),
    notes: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    approvedBy: text().references(() => user.id, { onDelete: "set null" }),
    approvedAt: tstz(),
    idempotencyKey: idempotencyKey(),
    rowVersion: rowVersion(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("purchase_order_garage_number_uq").on(t.garageId, t.number),
    index("purchase_order_garage_status_idx").on(t.garageId, t.status, t.expectedDate),
    index("purchase_order_supplier_idx").on(t.supplierId),
    uniqueIndex("purchase_order_garage_idempotency_uq").on(t.garageId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  ],
);

export const purchaseOrderLine = pgTable(
  "purchase_order_line",
  {
    id: pk(),
    purchaseOrderId: uuid()
      .notNull()
      .references(() => purchaseOrder.id, { onDelete: "cascade" }),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "restrict" }),
    quantityOrdered: qty().notNull(),
    quantityReceived: qty().notNull().default("0"),
    /** Left empty on the printed PO for the supplier to fill, per product doc. */
    unitCost: money(),
    taxRate: rateBp().notNull().default(1800),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [
    index("purchase_order_line_po_idx").on(t.purchaseOrderId),
    // Parts Catalogue → Delete checks whether a part is on any purchase order.
    index("purchase_order_line_part_idx").on(t.partId),
    check("po_line_received_le_ordered", sql`${t.quantityReceived} <= ${t.quantityOrdered}`),
  ],
);

/**
 * Goods sent back to a supplier, against a purchase order or a Part In. The order's received quantity
 * stays as it was; the total is what the supplier owes back (features/inventory/supplier-returns).
 */
export const supplierReturn = pgTable(
  "supplier_return",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    supplierId: uuid()
      .notNull()
      .references(() => supplier.id, { onDelete: "restrict" }),
    /** Empty for a return against a Part In. */
    purchaseOrderId: uuid().references(() => purchaseOrder.id, { onDelete: "set null" }),
    number: text().notNull(), // SR-0001
    reason: text().notNull(), // RETURN_REASONS in features/inventory/supplier-returns/schemas.ts
    note: text(),
    subtotal: money().notNull().default(0),
    taxTotal: money().notNull().default(0),
    total: money().notNull().default(0),
    /** Whether it took stock out. A garage that doesn't count stock moves none, so cancelling adds none. */
    stockMoved: boolean().notNull(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    cancelledBy: text().references(() => user.id, { onDelete: "set null" }),
    cancelledAt: tstz(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("supplier_return_garage_number_uq").on(t.garageId, t.number),
    index("supplier_return_garage_created_idx").on(t.garageId, t.createdAt),
    index("supplier_return_supplier_idx").on(t.supplierId),
    index("supplier_return_po_idx").on(t.purchaseOrderId),
  ],
);

export const supplierReturnLine = pgTable(
  "supplier_return_line",
  {
    id: pk(),
    garageId: garageId(),
    returnId: uuid()
      .notNull()
      .references(() => supplierReturn.id, { onDelete: "cascade" }),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "restrict" }),
    /** What it came in on: an order's line, or the ledger row of a Part In. */
    purchaseOrderLineId: uuid().references(() => purchaseOrderLine.id, { onDelete: "set null" }),
    stockMovementId: uuid().references(() => stockMovement.id, { onDelete: "set null" }),
    quantity: qty().notNull(),
    /** The price paid; empty when it was never recorded. */
    unitCost: money(),
    taxRate: rateBp().notNull(),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [
    index("supplier_return_line_return_idx").on(t.returnId),
    index("supplier_return_line_part_idx").on(t.partId),
    index("supplier_return_line_po_line_idx").on(t.purchaseOrderLineId),
    index("supplier_return_line_movement_idx").on(t.stockMovementId),
    check("supplier_return_line_qty_positive", sql`${t.quantity} > 0`),
  ],
);

/**
 * Goods moving between two branches. Stock leaves the source when it is sent and reaches the
 * destination when it is received; in between it belongs to neither (features/inventory/transfers).
 */
export const stockTransfer = pgTable(
  "stock_transfer",
  {
    id: pk(),
    garageId: garageId(),
    number: text().notNull(), // ST-0001
    fromBranchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    toBranchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    status: stockTransferStatus().notNull().default("draft"),
    note: text(),
    /** Why goods that never arrived were written off. */
    writeOffReason: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    sentBy: text().references(() => user.id, { onDelete: "set null" }),
    sentAt: tstz(),
    /** When the last of it was received, brought back or written off, or the draft was cancelled. */
    closedAt: tstz(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("stock_transfer_garage_number_uq").on(t.garageId, t.number),
    index("stock_transfer_garage_created_idx").on(t.garageId, t.createdAt),
    index("stock_transfer_to_status_idx").on(t.toBranchId, t.status),
    index("stock_transfer_from_status_idx").on(t.fromBranchId, t.status),
    check("stock_transfer_two_branches", sql`${t.fromBranchId} <> ${t.toBranchId}`),
  ],
);

export const stockTransferLine = pgTable(
  "stock_transfer_line",
  {
    id: pk(),
    garageId: garageId(),
    transferId: uuid()
      .notNull()
      .references(() => stockTransfer.id, { onDelete: "cascade" }),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "restrict" }),
    /** To send while a draft, then what was sent. */
    quantity: qty().notNull(),
    received: qty().notNull().default("0"),
    /** Taken back into stock at the source. */
    returned: qty().notNull().default("0"),
    writtenOff: qty().notNull().default("0"),
    /** What the goods sent cost, in paise; they arrive at the same cost. Null when stock isn't costed. */
    value: money(),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [
    uniqueIndex("stock_transfer_line_part_uq").on(t.transferId, t.partId),
    index("stock_transfer_line_part_idx").on(t.partId),
    check("stock_transfer_line_qty_positive", sql`${t.quantity} > 0`),
    // Never more than was sent, however it is settled.
    check("stock_transfer_line_settled", sql`${t.received} >= 0 and ${t.returned} >= 0 and ${t.writtenOff} >= 0 and ${t.received} + ${t.returned} + ${t.writtenOff} <= ${t.quantity}`),
  ],
);

/**
 * The garage's parts for one of its services, added to a job card with the service. A row with
 * masterPartId fills that Service Master part type with this garage's exact stock part; a row
 * without it is the garage's own extra part.
 */
export const garageServicePart = pgTable(
  "garage_service_part",
  {
    id: pk(),
    garageId: garageId(),
    garageServiceId: uuid()
      .notNull()
      .references(() => garageService.id, { onDelete: "cascade" }),
    partId: uuid()
      .notNull()
      .references(() => part.id, { onDelete: "cascade" }),
    quantity: qty().notNull().default("1"),
    masterPartId: uuid().references(() => serviceMasterPart.id, { onDelete: "set null" }),
    sortOrder: smallint().notNull().default(0),
    updatedBy: text().references(() => user.id, { onDelete: "set null" }),
    updatedAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("garage_service_part_uq").on(t.garageServiceId, t.partId),
    index("garage_service_part_garage_idx").on(t.garageId),
    check("garage_service_part_qty_positive", sql`${t.quantity} > 0`),
  ],
);

/**
 * What a supplier charged (features/inventory/supplier-bills). A bill never moves stock: its lines may
 * point at what was received, so the two can be compared. What is still owed is
 * total − amount_paid − amount_credited; both amounts are caches of the allocation tables below,
 * updated in the same transaction.
 */
export const supplierBill = pgTable(
  "supplier_bill",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    supplierId: uuid()
      .notNull()
      .references(() => supplier.id, { onDelete: "restrict" }),
    /** SB-0001, given when it is posted. */
    number: text(),
    /** The number printed on the supplier's own bill. */
    supplierBillNo: text().notNull(),
    billDate: date().notNull(),
    /** Of the bill date, e.g. 2026-27: a supplier may start its numbers again each year. */
    financialYear: text().notNull(),
    dueDate: date().notNull(),
    status: supplierBillStatus().notNull().default("draft"),
    isInterState: boolean().notNull().default(false),
    taxableAmount: money().notNull().default(0),
    cgst: money().notNull().default(0),
    sgst: money().notNull().default(0),
    igst: money().notNull().default(0),
    /** The printed total less what the lines come to. */
    roundOff: money().notNull().default(0),
    total: money().notNull().default(0),
    amountPaid: money().notNull().default(0),
    amountCredited: money().notNull().default(0),
    note: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    postedBy: text().references(() => user.id, { onDelete: "set null" }),
    postedAt: tstz(),
    voidedBy: text().references(() => user.id, { onDelete: "set null" }),
    voidedAt: tstz(),
    voidReason: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("supplier_bill_garage_number_uq").on(t.garageId, t.number),
    // The same paper bill can't be entered twice; a voided one can be entered again.
    uniqueIndex("supplier_bill_no_uq")
      .on(t.garageId, t.supplierId, t.financialYear, sql`lower(${t.supplierBillNo})`)
      .where(sql`${t.status} <> 'void'`),
    index("supplier_bill_garage_status_due_idx").on(t.garageId, t.status, t.dueDate),
    index("supplier_bill_supplier_idx").on(t.supplierId),
    check("supplier_bill_settled_le_total", sql`${t.amountPaid} >= 0 and ${t.amountCredited} >= 0 and ${t.amountPaid} + ${t.amountCredited} <= ${t.total}`),
  ],
);

export const supplierBillLine = pgTable(
  "supplier_bill_line",
  {
    id: pk(),
    garageId: garageId(),
    billId: uuid()
      .notNull()
      .references(() => supplierBill.id, { onDelete: "cascade" }),
    /** Empty for a charge that isn't a part, such as freight. */
    partId: uuid().references(() => part.id, { onDelete: "restrict" }),
    /** What it is for: an order's line, or the ledger row of a Part In. Both empty when neither is known. */
    purchaseOrderLineId: uuid().references(() => purchaseOrderLine.id, { onDelete: "set null" }),
    stockMovementId: uuid().references(() => stockMovement.id, { onDelete: "set null" }),
    description: text().notNull(),
    quantity: qty().notNull(),
    unitCost: money().notNull(),
    taxRate: rateBp().notNull(),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [
    index("supplier_bill_line_bill_idx").on(t.billId),
    index("supplier_bill_line_part_idx").on(t.partId),
    index("supplier_bill_line_po_line_idx").on(t.purchaseOrderLineId),
    index("supplier_bill_line_movement_idx").on(t.stockMovementId),
    check("supplier_bill_line_qty_positive", sql`${t.quantity} > 0`),
    check("supplier_bill_line_one_source", sql`${t.purchaseOrderLineId} is null or ${t.stockMovementId} is null`),
  ],
);

/** Money paid to a supplier, against one or more of its bills. A cancelled one keeps its allocations as the record. */
export const supplierPayment = pgTable(
  "supplier_payment",
  {
    id: pk(),
    garageId: garageId(),
    branchId: uuid()
      .notNull()
      .references(() => branch.id, { onDelete: "restrict" }),
    supplierId: uuid()
      .notNull()
      .references(() => supplier.id, { onDelete: "restrict" }),
    number: text().notNull(), // SP-0001
    method: paymentMethod().notNull(),
    amount: money().notNull(),
    /** UTR, cheque no. or card digits. */
    reference: text(),
    paidOn: date().notNull(),
    note: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    cancelledBy: text().references(() => user.id, { onDelete: "set null" }),
    cancelledAt: tstz(),
    cancelReason: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("supplier_payment_garage_number_uq").on(t.garageId, t.number),
    index("supplier_payment_garage_paid_idx").on(t.garageId, t.paidOn),
    index("supplier_payment_supplier_idx").on(t.supplierId),
    check("supplier_payment_amount_positive", sql`${t.amount} > 0`),
  ],
);

export const supplierPaymentAllocation = pgTable(
  "supplier_payment_allocation",
  {
    id: pk(),
    garageId: garageId(),
    paymentId: uuid()
      .notNull()
      .references(() => supplierPayment.id, { onDelete: "cascade" }),
    billId: uuid()
      .notNull()
      .references(() => supplierBill.id, { onDelete: "restrict" }),
    amount: money().notNull(),
  },
  (t) => [
    uniqueIndex("supplier_payment_allocation_uq").on(t.paymentId, t.billId),
    index("supplier_payment_allocation_bill_idx").on(t.billId),
    check("supplier_payment_allocation_positive", sql`${t.amount} > 0`),
  ],
);

/** Credit from a supplier return used against a bill. What a return has left is its total less these. */
export const supplierCreditAllocation = pgTable(
  "supplier_credit_allocation",
  {
    id: pk(),
    garageId: garageId(),
    returnId: uuid()
      .notNull()
      .references(() => supplierReturn.id, { onDelete: "restrict" }),
    billId: uuid()
      .notNull()
      .references(() => supplierBill.id, { onDelete: "restrict" }),
    amount: money().notNull(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: tstz().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("supplier_credit_allocation_uq").on(t.returnId, t.billId),
    index("supplier_credit_allocation_bill_idx").on(t.billId),
    check("supplier_credit_allocation_positive", sql`${t.amount} > 0`),
  ],
);
