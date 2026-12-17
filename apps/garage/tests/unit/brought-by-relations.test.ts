import { describe, expect, it } from "vitest";
import { broughtByRelation } from "@bms-carvolf/database/schema";
import { BROUGHT_BY_LABELS, BROUGHT_BY_RELATIONS } from "@bms-carvolf/core/features/job-sheets/create-schema";

// The form's list is kept apart from the schema so the client bundle never imports the database.
describe("brought-by relations", () => {
  it("match the brought_by_relation enum, each with a label", () => {
    expect([...BROUGHT_BY_RELATIONS]).toEqual(broughtByRelation.enumValues);
    expect(Object.keys(BROUGHT_BY_LABELS).sort()).toEqual([...BROUGHT_BY_RELATIONS].sort());
  });
});
