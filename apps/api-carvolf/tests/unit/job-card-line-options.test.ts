import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * lineOptions (GET /api/v1/options/job-card-lines): the stock fields the app's job card pickers read.
 * With Track Inventory off `available` is "0" on every part, so `inStock` and `trackQuantity` must
 * come through, for catalogue parts and for the parts a service brings. The catalogue is faked.
 */
const catalogue = vi.hoisted(() => ({ lineCatalogue: vi.fn() }));
vi.mock("@bms-carvolf/core/features/estimates/queries", () => catalogue);
const settings = vi.hoisted(() => ({ getInventorySettings: vi.fn() }));
vi.mock("@bms-carvolf/core/features/settings/settings-store", () => settings);
vi.mock("@bms-carvolf/core/server/db", () => ({ db: {} }));
vi.mock("@bms-carvolf/authorization/access", () => ({ hasFeature: () => true }));

const ctx = { garage: { id: "g1" } } as never;

function part(id: string, stock: { available: string; inStock: boolean; trackQuantity: boolean }) {
  return { id, partNumber: `PN-${id}`, name: `Part ${id}`, brand: null, unit: "nos", sellingPrice: 10_000, taxRate: 1800, isActive: true, modelIds: [], ...stock };
}

describe("lineOptions stock", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sends inStock and trackQuantity false when the garage doesn't count stock", async () => {
    catalogue.lineCatalogue.mockResolvedValue({
      parts: [part("p1", { available: "0", inStock: true, trackQuantity: false }), part("p2", { available: "0", inStock: false, trackQuantity: false })],
      services: [
        {
          id: "s1", name: "Oil change", category: null, minutes: 30, unitPrice: 50_000, taxRate: 1800, isActive: true,
          parts: [{ partId: "p1", name: "Part p1", partNumber: "PN-p1", unit: "nos", quantity: "1", unitPrice: 10_000, taxRate: 1800, available: "0", inStock: true, trackQuantity: false }],
          missingParts: [],
        },
      ],
    });
    const { lineOptions } = await import("@bms-carvolf/core/features/job-sheets/api-options");
    const out = await lineOptions(ctx, "b1", null);
    expect(out.trackQuantity).toBe(false);
    expect(out.parts.map((p) => [p.id, p.available, p.inStock])).toEqual([["p1", "0", true], ["p2", "0", false]]);
    expect(out.services[0]?.parts[0]).toMatchObject({ partId: "p1", available: "0", inStock: true });
    expect(settings.getInventorySettings).not.toHaveBeenCalled();
  });

  it("reads the setting when there are no parts to carry it", async () => {
    catalogue.lineCatalogue.mockResolvedValue({ parts: [], services: [] });
    settings.getInventorySettings.mockResolvedValue({ trackQuantity: true });
    const { lineOptions } = await import("@bms-carvolf/core/features/job-sheets/api-options");
    expect((await lineOptions(ctx, "b1", null)).trackQuantity).toBe(true);
    expect(settings.getInventorySettings).toHaveBeenCalledWith("g1");
  });
});
