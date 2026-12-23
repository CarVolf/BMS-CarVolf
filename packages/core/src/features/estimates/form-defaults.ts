import type { BodyAction, BodyPanel } from "../../config/body-panels";
import type { EstimateFormOptions } from "./queries";
import { paiseToInput, type EstimateInput } from "./schemas";

/** A blank builder: one empty catalogue service row when the catalogue has services. */
export function blankEstimateInput(options: EstimateFormOptions, notes = ""): EstimateInput {
  const hasCatalogue = options.services.some((s) => s.isActive);
  return {
    services: hasCatalogue ? [{ custom: false, garageServiceId: "", description: "", minutes: "", unitPrice: "", taxRate: "1800" }] : [],
    parts: [],
    charges: [],
    discountMode: "amount",
    discountValue: "",
    withGst: true,
    notes,
    intent: "draft",
  };
}

type SavedLine = {
  kind: "service" | "part" | "labour" | "other";
  garageServiceId: string | null;
  partId: string | null;
  description: string;
  quantity: string;
  unitPrice: number;
  taxRate: number;
  minutes: number | null;
  panel?: string | null;
  bodyAction?: string | null;
};

/** Only on lines that have them: a Garage estimate's values stay as they were. */
const bodyInput = (l: SavedLine) => ({ ...(l.panel ? { panel: l.panel as BodyPanel } : {}), ...(l.bodyAction ? { bodyAction: l.bodyAction as BodyAction } : {}) });

/**
 * Builder values from a saved estimate. The discount comes back as a rupee amount (the split
 * across lines is redone on save). Without GST the stored rates are 0, so the catalogue rate
 * is offered again in case GST is switched back on.
 */
export function estimateToInput(
  e: { withGst: boolean; discount: number; notes: string | null },
  lines: SavedLine[],
  options: EstimateFormOptions,
): EstimateInput {
  const svc = new Map(options.services.map((s) => [s.id, s]));
  const prt = new Map(options.parts.map((p) => [p.id, p]));
  const rate = (l: SavedLine) => {
    if (e.withGst) return String(l.taxRate);
    const fromCatalogue = l.partId ? prt.get(l.partId)?.taxRate : l.garageServiceId ? svc.get(l.garageServiceId)?.taxRate : undefined;
    return String(fromCatalogue ?? 1800);
  };
  return {
    services: lines
      .filter((l) => l.kind === "service")
      .map((l) => ({
        custom: !l.garageServiceId || !svc.has(l.garageServiceId),
        garageServiceId: l.garageServiceId && svc.has(l.garageServiceId) ? l.garageServiceId : "",
        description: l.description,
        minutes: l.minutes != null ? String(l.minutes) : "",
        unitPrice: paiseToInput(l.unitPrice),
        taxRate: rate(l),
        ...bodyInput(l),
      })),
    parts: lines
      .filter((l) => l.kind === "part")
      .map((l) => ({ partId: l.partId ?? "", description: l.description, quantity: l.quantity, unitPrice: paiseToInput(l.unitPrice), taxRate: rate(l), ...bodyInput(l) })),
    charges: lines
      .filter((l) => l.kind === "labour" || l.kind === "other")
      .map((l) => ({ kind: l.kind as "labour" | "other", description: l.description, unitPrice: paiseToInput(l.unitPrice), taxRate: rate(l), ...bodyInput(l) })),
    discountMode: "amount",
    discountValue: e.discount ? paiseToInput(e.discount) : "",
    withGst: e.withGst,
    notes: e.notes ?? "",
    intent: "draft",
  };
}
