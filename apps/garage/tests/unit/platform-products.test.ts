import { describe, expect, it } from "vitest";
import { BRANCH_LINES_ENABLED, jobLines, PRODUCT_LINES_REMOVABLE, PRODUCTS, RELEASED_PRODUCTS } from "@bms-carvolf/config/products";
import { branchJobLines, newJobLine } from "@bms-carvolf/core/features/jobs/lines";
import { newGarageLinesError, setProductLineSchema } from "@bms-carvolf/core/features/platform/products/schemas";

const GARAGE = "0190a3b4-0000-7000-8000-000000000010";

describe("which line a job is for", () => {
  it("offers only lines that use job cards", () => {
    expect(jobLines(["garage", "inventory", "body_shop", "used_cars"])).toEqual(["garage", "body_shop"]);
    const at = (products: ("garage" | "inventory")[]) => branchJobLines({ branch: { id: "b", name: "B", code: "B" }, branches: [{ id: "b", name: "B", code: "B", isPrimary: true, products }], products: ["garage", "inventory"] });
    expect(at(["garage", "inventory"])).toEqual(["garage"]);
    expect(at(["inventory"])).toEqual([]);
  });

  it("takes the chosen line, or the branch's first", () => {
    expect(newJobLine(["garage", "inventory", "body_shop"], "body_shop")).toEqual({ line: "body_shop" });
    expect(newJobLine(["garage", "inventory", "body_shop"], undefined)).toEqual({ line: "garage" });
    expect(newJobLine(["inventory", "body_shop"], undefined)).toEqual({ line: "body_shop" });
    expect(newJobLine(undefined, undefined)).toEqual({ line: "garage" }); // system job
  });

  it("refuses a line the branch doesn't use, or that has no job cards", () => {
    expect(newJobLine(["garage", "inventory"], "body_shop")).toEqual({ error: expect.stringMatching(/doesn't take Body Shop jobs/) });
    expect(newJobLine(["garage", "inventory"], "inventory")).toEqual({ error: expect.stringMatching(/doesn't take Inventory Management jobs/) });
    expect(newJobLine(["inventory"], undefined)).toEqual({ error: expect.stringMatching(/doesn't take jobs/) });
  });
});

describe("product line rules", () => {
  // Open it only once CarVolf-API applies product lines (docs/architecture/product-lines-plan.md, section 5).
  it("keeps both gates closed", () => {
    expect(PRODUCT_LINES_REMOVABLE).toBe(false);
    expect(BRANCH_LINES_ENABLED).toBe(false);
  });

  it("switches only released lines, with a reason", () => {
    const input = { garageId: GARAGE, productKey: "inventory", enabled: true, reason: "Owner asked for it" };
    expect(setProductLineSchema.safeParse(input).success).toBe(true);
    expect(setProductLineSchema.safeParse({ ...input, reason: " a " }).error?.issues[0]?.path).toEqual(["reason"]);
    for (const p of PRODUCTS.filter((p) => !RELEASED_PRODUCTS.includes(p.key))) {
      expect(setProductLineSchema.safeParse({ ...input, productKey: p.key }).success, p.key).toBe(false);
    }
  });

  it("creates a business with the defaults, and nothing less while the gate is closed", () => {
    expect(newGarageLinesError(["garage", "inventory"], false)).toBeNull();
    expect(newGarageLinesError(["inventory"], true)).toMatch(/Garage can't be left out/);
    expect(newGarageLinesError([], true)).toMatch(/at least one/);
  });

  it("lets only a Super Admin choose other lines once the gate is open", () => {
    expect(newGarageLinesError(["inventory"], true, true)).toBeNull();
    expect(newGarageLinesError(["inventory"], false, true)).toMatch(/Super Admin/);
    expect(newGarageLinesError(["garage", "inventory", "body_shop"], false, true)).toMatch(/Super Admin/);
    expect(newGarageLinesError(["garage", "inventory", "body_shop"], true)).toBeNull();
  });
});
