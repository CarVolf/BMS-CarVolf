import { describe, expect, it } from "vitest";
import { matchesSearch, searchRank } from "../src/search";

const oilFilter = "Oil Filter K11 OF-K11 · Maruti Suzuki Swift · OEM · ₹450 · In stock";
const engineOil = "Engine Oil 5W-30 EO-5W30-4L · Universal · After-Market · ₹3,850 · In stock";
const pads = "Front Brake Pads Set BP-SW-1102 · Maruti Suzuki Swift";

describe("matchesSearch", () => {
  it("needs every typed word, in any order", () => {
    expect(matchesSearch(oilFilter, "oil filter")).toBe(true);
    expect(matchesSearch(oilFilter, "Filter Oil")).toBe(true);
    expect(matchesSearch(oilFilter, "oil fil")).toBe(true);
    expect(matchesSearch(oilFilter, "oil filters")).toBe(true);
    expect(matchesSearch(engineOil, "oil filter")).toBe(false);
    expect(matchesSearch(engineOil, "oil fil")).toBe(false);
    expect(matchesSearch(engineOil, "oil")).toBe(true);
  });

  it("matches from the start of a word, not inside one", () => {
    expect(matchesSearch("Ignition Coil", "oil")).toBe(false);
  });

  it("finds codes from any part, with or without punctuation", () => {
    for (const q of ["1102", "bp-sw", "BP-SW-1102", "sw1102", "swift pads"]) expect(matchesSearch(pads, q), q).toBe(true);
    for (const q of ["5w30", "5W-30", "3850"]) expect(matchesSearch(engineOil, q), q).toBe(true);
    expect(matchesSearch(pads, "1103")).toBe(false);
  });

  it("matches everything for an empty query", () => {
    expect(matchesSearch(pads, "  ")).toBe(true);
  });
});

describe("searchRank", () => {
  it("puts names that start with the query first, then names, then details", () => {
    const ranks = [searchRank("Oil Filter", "", "oil"), searchRank("Engine Oil", "", "oil"), searchRank("Sump Plug", "Oil system", "oil"), searchRank("Wiper", "", "oil")];
    expect(ranks).toEqual([...ranks].sort((a, b) => b - a));
    expect(new Set(ranks).size).toBe(4);
    expect(ranks[3]).toBe(0);
  });
});
