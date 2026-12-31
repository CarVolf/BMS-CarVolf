import { describe, expect, it } from "vitest";
import { fitmentFor, fitsLabel, fittingCatalogue, hiddenMatches, partFits, partMisfits, pickerParts, type CarFit } from "@bms-carvolf/core/features/job-sheets/fitment";

const maruti = "make-maruti";
const hyundai = "make-hyundai";
const swift = "m-swift";
const dzire = "m-dzire";
const creta = "m-creta";

const pads = { id: "pads", isUniversal: false, modelIds: [swift, dzire], makeIds: [maruti] };
const oil = { id: "oil", isUniversal: true, modelIds: [], makeIds: [] };
const filter = { id: "filter", isUniversal: false, modelIds: [creta], makeIds: [hyundai] };
const untagged = { id: "untagged", isUniversal: false, modelIds: [], makeIds: [] };
const all = [pads, oil, filter, untagged];

const swiftCar: CarFit = { modelId: swift, makeId: maruti };
const marutiOnly: CarFit = { modelId: null, makeId: maruti };
const unplaced: CarFit = { modelId: null, makeId: null };

describe("part fitment", () => {
  it("fits by model: parts linked to the car's model and universal parts", () => {
    expect(partFits(pads, swiftCar)).toBe(true);
    expect(partFits(oil, swiftCar)).toBe(true);
    expect(partFits(filter, swiftCar)).toBe(false);
  });

  it("fits by make when the model isn't in the master", () => {
    expect(partFits(pads, marutiOnly)).toBe(true);
    expect(partFits(filter, marutiOnly)).toBe(false);
    expect(partFits(oil, marutiOnly)).toBe(true);
  });

  it("a model match is strict: another model of the same make doesn't fit", () => {
    const ertigaOnly = { id: "e", isUniversal: false, modelIds: ["m-ertiga"], makeIds: [maruti] };
    expect(partFits(ertigaOnly, swiftCar)).toBe(false);
    expect(partFits(ertigaOnly, marutiOnly)).toBe(true);
  });

  it("a part with no models recorded doesn't fit a placed car", () => {
    expect(partFits(untagged, swiftCar)).toBe(false);
    expect(partFits(untagged, marutiOnly)).toBe(false);
  });

  it("every part fits when there is no car", () => {
    for (const p of all) expect(partFits(p, null)).toBe(true);
  });

  it("only universal parts fit a car the master can't place", () => {
    expect(all.filter((p) => partFits(p, unplaced)).map((p) => p.id)).toEqual(["oil"]);
    expect(pickerParts(all, unplaced).map((p) => p.id)).toEqual(["oil"]);
    expect(pickerParts(all, unplaced, { showAll: true })).toHaveLength(4);
    // A service still brings its own parts.
    expect(partMisfits(filter, unplaced)).toBe(false);
  });
});

describe("picker list", () => {
  it("lists fitting and universal parts, keeps parts already on the document, and Show All lists everything", () => {
    expect(pickerParts(all, swiftCar).map((p) => p.id)).toEqual(["pads", "oil"]);
    expect(pickerParts(all, swiftCar, { keep: new Set(["filter"]) }).map((p) => p.id)).toEqual(["pads", "oil", "filter"]);
    expect(pickerParts(all, swiftCar, { showAll: true })).toHaveLength(4);
    expect(pickerParts(all, null)).toHaveLength(4);
  });

  it("cuts the mobile catalogue and drops service parts recorded for other cars only", () => {
    const services = [{ id: "svc", parts: [{ partId: "pads" }, { partId: "filter" }, { partId: "untagged" }] }];
    const r = fittingCatalogue({ parts: all, services }, swiftCar);
    expect(r.parts.map((p) => p.id)).toEqual(["pads", "oil"]);
    expect(r.services[0]!.parts.map((p) => p.partId)).toEqual(["pads", "untagged"]);
    expect(fittingCatalogue({ parts: all, services }, swiftCar, true).parts).toHaveLength(4);
    expect(fittingCatalogue({ parts: all, services }, null).services[0]!.parts).toHaveLength(3);
    expect(partMisfits(untagged, swiftCar)).toBe(false);
    expect(partMisfits(filter, swiftCar)).toBe(true);
  });
});

describe("hidden matches", () => {
  const named = [
    { ...pads, name: "Brake pads — front", partNumber: "BP-SW-1", brand: "Bosch", fits: "Maruti Suzuki Swift, Dzire" },
    { ...filter, name: "Air filter", partNumber: "AF-CR-1", brand: "Bosch", fits: "Hyundai Creta" },
    { ...untagged, name: "Air filter — old stock", partNumber: "AF-OLD", brand: null, fits: "" },
  ];

  it("counts hidden parts matching every typed word, in name, number, brand or fits", () => {
    expect(hiddenMatches(named, swiftCar, "air filter")).toBe(2);
    expect(hiddenMatches(named, swiftCar, "af-cr")).toBe(1);
    expect(hiddenMatches(named, swiftCar, "creta")).toBe(1);
    expect(hiddenMatches(named, swiftCar, "bosch")).toBe(1);
    expect(hiddenMatches(named, swiftCar, "brake")).toBe(0);
  });

  it("counts nothing with no search, no car, or a part kept on the document", () => {
    expect(hiddenMatches(named, swiftCar, "  ")).toBe(0);
    expect(hiddenMatches(named, null, "air")).toBe(0);
    expect(hiddenMatches(named, swiftCar, "air", new Set(["filter"]))).toBe(1);
  });
});

describe("fits label", () => {
  it("groups models under their make", () => {
    const fits = [
      { make: "Hyundai", model: "i20" },
      { make: "Maruti Suzuki", model: "Swift" },
      { make: "Maruti Suzuki", model: "Dzire" },
    ];
    expect(fitsLabel({ isUniversal: false, fits })).toBe("Hyundai i20; Maruti Suzuki Swift, Dzire");
    expect(fitsLabel({ isUniversal: true, fits })).toBe("Universal");
    expect(fitsLabel({ isUniversal: false, fits: [] })).toBe("");
  });
});

describe("fitmentFor", () => {
  const part = { isUniversal: false, modelIds: ["swift", "city"], makeIds: ["maruti", "honda"] };
  it("keeps only the car's own ids, so partFits answers the same", () => {
    for (const car of [{ modelId: "swift", makeId: "maruti" }, { modelId: "dzire", makeId: "maruti" }, { modelId: null, makeId: "honda" }, { modelId: null, makeId: null }, null]) {
      expect(partFits({ isUniversal: false, ...fitmentFor(part, car) }, car)).toBe(partFits(part, car));
    }
    expect(fitmentFor(part, { modelId: "swift", makeId: "maruti" })).toEqual({ modelIds: ["swift"], makeIds: ["maruti"] });
  });
});
