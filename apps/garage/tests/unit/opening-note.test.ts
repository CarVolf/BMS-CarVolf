import { describe, expect, it } from "vitest";
import { openingNote, type OpeningCount } from "@bms-carvolf/core/features/inventory/stock-counts/opening-note";

const ready: OpeningCount = { id: "1", number: "SC-0001", branchName: "Main", status: "submitted", counted: 1240, left: 1, submittedAt: "2026-12-20T06:00:00.000Z" };

describe("what turning on Track Inventory says it will do", () => {
  it("names the count, its age and what starts at zero", () => {
    const n = openingNote([ready]);
    expect(n.blocked).toBe(false);
    expect(n.text).toMatch(/Main starts from SC-0001: 1,240 parts counted, submitted 20 Dec 2026; 1 part not counted starts at zero/);
  });
  it("blocks while any branch is still counting", () => {
    expect(openingNote([ready, { ...ready, number: "SC-0002", branchName: "Shop", status: "counting" }])).toEqual({
      blocked: true,
      text: "Still being counted: SC-0002 at Shop. Ask the garage to submit or cancel it first.",
    });
  });
  it("says stock carries on from old figures when there is no count", () => {
    expect(openingNote([])).toMatchObject({ blocked: false, text: expect.stringMatching(/figures last recorded, or zero/) });
  });
});
