import { describe, expect, it } from "vitest";
import { addLineSchema } from "@bms-carvolf/core/features/job-sheets/schemas";

/* Add Part on an existing job card: an inventory part, or an outside part typed by name. */

const PART_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

describe("addLineSchema: parts", () => {
  it("accepts an inventory part without a name or GST", () => {
    const r = addLineSchema.safeParse({ kind: "part", partId: PART_ID, quantity: "2", unitPrice: "450" });
    expect(r.success).toBe(true);
  });

  it("accepts an outside part with a name and GST", () => {
    const r = addLineSchema.safeParse({ kind: "part", partId: "", description: "Wiper blade", quantity: "1", unitPrice: "350", taxRate: "1800" });
    expect(r.success && r.data).toMatchObject({ partId: "", description: "Wiper blade", unitPrice: 35000, taxRate: 1800 });
  });

  it("asks for a part or a typed name", () => {
    const r = addLineSchema.safeParse({ kind: "part", partId: "", quantity: "1", unitPrice: "350", taxRate: "1800" });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join("."))).toContain("partId");
  });

  it("asks for GST on an outside part", () => {
    const r = addLineSchema.safeParse({ kind: "part", partId: "", description: "Wiper blade", quantity: "1", unitPrice: "350" });
    expect(r.error?.issues.map((i) => i.path.join("."))).toContain("taxRate");
  });

  it("takes Covered in Warranty on a part and leaves it off by default", () => {
    const part = { kind: "part" as const, partId: PART_ID, quantity: "1", unitPrice: "0" };
    expect(addLineSchema.parse({ ...part, underWarranty: true })).toMatchObject({ underWarranty: true });
    expect(addLineSchema.parse(part)).not.toHaveProperty("underWarranty");
  });
});
