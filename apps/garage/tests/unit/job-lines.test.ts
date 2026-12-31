import { describe, expect, it } from "vitest";
import { newJobProduct } from "@bms-carvolf/core/features/jobs/lines";

describe("a new job's product line", () => {
  it("is the branch's only job line, or the first when none is sent", () => {
    expect(newJobProduct(["garage", "inventory"])).toEqual({ line: "garage" });
    expect(newJobProduct(["inventory", "detailing"])).toEqual({ line: "detailing" });
    expect(newJobProduct(["detailing", "garage"])).toEqual({ line: "garage" });
  });
  it("takes the chosen line only where the branch uses it", () => {
    expect(newJobProduct(["garage", "detailing"], "detailing")).toEqual({ line: "detailing" });
    expect(newJobProduct(["garage"], "detailing")).toEqual({ error: "This branch doesn't take Detailing Studio jobs. Choose another product line." });
  });
  it("refuses a branch without any job line", () => {
    expect(newJobProduct(["inventory"])).toEqual({ error: expect.stringMatching(/doesn't take job cards/) });
    expect(newJobProduct([])).toHaveProperty("error");
  });
});
