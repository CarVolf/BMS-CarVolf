/*
 * Part fitment: which catalogue parts a part picker offers for the document's car.
 *
 * Parts are linked to master models (part_compatibility; for a part imported from the Inventory
 * Master with no models of its own, the master's inventory_master_fit). A car is placed by its
 * master model, or only by its make when the model isn't in the master. The pickers show the parts
 * that fit plus universal parts; Show All Parts reaches the rest, because advisors sometimes fit a
 * part the data doesn't list yet.
 *
 * - No car (counter sale without a vehicle): every part.
 * - A car whose make isn't in the master: universal parts only, since nothing says another part fits.
 * - A car placed by model: parts linked to that model.
 * - A car placed by make only: parts linked to any model of that make.
 * - A part with no models recorded that isn't universal: not shown as fitting (Show All Parts).
 */
import { matchesSearch } from "@bms-carvolf/utils/search";

/** Where a car sits in the Vehicle Master; both null when it can't be placed. No car at all is null. */
export type CarFit = { modelId: string | null; makeId: string | null };

export type PartFitment = { isUniversal: boolean; modelIds: readonly string[]; makeIds: readonly string[] };

/** Whether there is a car to narrow the parts for. */
export function canFilter(car: CarFit | null | undefined): car is CarFit {
  return Boolean(car);
}

/** Whether the Vehicle Master knows the car, at least by make. */
export function isPlaced(car: CarFit | null | undefined): car is CarFit {
  return Boolean(car && (car.modelId || car.makeId));
}

/** Whether a part fits the car. Every part fits when there is no car; only universal parts fit one the master can't place. */
export function partFits(p: PartFitment, car: CarFit | null | undefined): boolean {
  if (!canFilter(car) || p.isUniversal) return true;
  if (car.modelId) return p.modelIds.includes(car.modelId);
  return car.makeId ? p.makeIds.includes(car.makeId) : false;
}

/**
 * A part's fitment cut to one car: `partFits` gives the same answer, without every other model's id.
 * A common part fits dozens of models, and those ids were most of what a page sent for its pickers.
 */
export function fitmentFor(p: PartFitment, car: CarFit | null | undefined): { modelIds: string[]; makeIds: string[] } {
  return {
    modelIds: car?.modelId && p.modelIds.includes(car.modelId) ? [car.modelId] : [],
    makeIds: car?.makeId && p.makeIds.includes(car.makeId) ? [car.makeId] : [],
  };
}

/**
 * Whether a part is recorded as fitting other cars only. Used for the parts a service brings onto a
 * job card: a part with no models recorded stays, since the garage chose it for that service, and so
 * does every part when the master can't place the car.
 */
export function partMisfits(p: PartFitment, car: CarFit | null | undefined): boolean {
  return isPlaced(car) && p.modelIds.length > 0 && !partFits(p, car);
}

/**
 * The cars a part fits, for the picker's detail line: models grouped under their make, makes in
 * order. "Maruti Suzuki Swift, Dzire; Hyundai i20", or "Universal". Empty when nothing is recorded.
 */
export function fitsLabel(p: { isUniversal: boolean; fits: readonly { make: string; model: string }[] }): string {
  if (p.isUniversal) return "Universal";
  const byMake = new Map<string, string[]>();
  for (const f of p.fits) byMake.set(f.make, [...(byMake.get(f.make) ?? []), f.model]);
  return [...byMake].map(([make, models]) => `${make} ${models.join(", ")}`).join("; ");
}

/**
 * The parts a picker lists: those that fit, plus any already on the document, or every one with
 * Show All Parts. `keep` holds part ids on the document so their lines keep showing.
 */
export function pickerParts<P extends PartFitment & { id: string }>(parts: readonly P[], car: CarFit | null | undefined, opts: { showAll?: boolean; keep?: ReadonlySet<string> } = {}): P[] {
  if (opts.showAll || !canFilter(car)) return [...parts];
  return parts.filter((p) => partFits(p, car) || opts.keep?.has(p.id));
}

/**
 * How many parts the filter hides that match what's typed in the picker's search (every word, in
 * the name, part number, brand or fits), so the picker can point to Show All Parts rather than
 * leave only Add "…" (an outside part, not taken from stock).
 */
export function hiddenMatches<P extends PartFitment & { id: string; name: string; partNumber: string; brand: string | null; fits: string }>(
  parts: readonly P[],
  car: CarFit | null | undefined,
  query: string,
  keep?: ReadonlySet<string>,
): number {
  if (!canFilter(car) || !query.trim()) return 0;
  return parts.filter((p) => {
    if (partFits(p, car) || keep?.has(p.id)) return false;
    return matchesSearch(`${p.name} ${p.partNumber} ${p.brand ?? ""} ${p.fits}`, query);
  }).length;
}

/**
 * The mobile app's job card catalogue cut to the parts that fit (or all of them), and each
 * service's own parts without those recorded for other cars.
 */
export function fittingCatalogue<P extends PartFitment & { id: string }, S extends { parts: readonly { partId: string }[] }>(
  options: { parts: P[]; services: S[] },
  car: CarFit | null | undefined,
  showAll = false,
): { parts: P[]; services: S[] } {
  if (!canFilter(car)) return options;
  const byId = new Map(options.parts.map((p) => [p.id, p]));
  const services = options.services.map((s) => ({
    ...s,
    parts: s.parts.filter((sp) => {
      const p = byId.get(sp.partId);
      return !p || !partMisfits(p, car);
    }),
  }));
  return { parts: pickerParts(options.parts, car, { showAll }), services };
}
