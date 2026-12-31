/*
 * Car sizes for services priced by size (detailing: a wash costs more on an SUV than on a
 * hatchback). Pure, so the service form, the pickers and the tests share it. Stored on the vehicle
 * once someone sets it; until then it is suggested from the Vehicle Master.
 */

export const CAR_SIZES = ["hatchback", "sedan", "suv", "luxury"] as const;
export type CarSize = (typeof CAR_SIZES)[number];
export const CAR_SIZE_LABELS: Record<CarSize, string> = { hatchback: "Hatchback", sedan: "Sedan", suv: "SUV", luxury: "Luxury" };

export const isCarSize = (v: unknown): v is CarSize => (CAR_SIZES as readonly unknown[]).includes(v);

/** Prices in paise, before GST, for the sizes that differ from the service's own price. */
export type SizePrices = Partial<Record<CarSize, number>>;

/** Stored sizes in a fixed order without unknown keys or bad amounts; null when none are left. */
export function cleanSizePrices(raw: unknown): SizePrices | null {
  if (!raw || typeof raw !== "object") return null;
  const entries = CAR_SIZES.flatMap((s) => {
    const v = (raw as Record<string, unknown>)[s];
    return typeof v === "number" && Number.isInteger(v) && v >= 0 ? [[s, v] as const] : [];
  });
  return entries.length ? (Object.fromEntries(entries) as SizePrices) : null;
}

/** What the service costs on this car: its size's price, else the service's own. */
export function priceForSize(price: number, sizePrices: unknown, size: CarSize | null): number {
  return (size && cleanSizePrices(sizePrices)?.[size]) ?? price;
}

const BODY_SIZE: Record<string, CarSize> = {
  hatchback: "hatchback",
  sedan: "sedan",
  coupe: "sedan",
  convertible: "sedan",
  suv: "suv",
  crossover: "suv",
  muv: "suv",
  van: "suv",
  pickup: "suv",
  "luxury suv": "luxury",
  "sports car": "luxury",
};

/** The size to suggest from the Vehicle Master's model: luxury makes are Luxury, else by body type. Null when unknown. */
export function suggestCarSize(model: { bodyType: string | null; segment: string | null } | null): CarSize | null {
  if (!model) return null;
  if (model.segment === "luxury" || model.segment === "performance") return "luxury";
  return BODY_SIZE[model.bodyType?.trim().toLowerCase().replace(/[_-]+/g, " ") ?? ""] ?? null;
}
