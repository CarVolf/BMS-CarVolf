import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ update: [] as string[], revalidate: [] as [string, unknown][] }));
vi.mock("next/cache", () => ({
  updateTag: (tag: string) => void calls.update.push(tag),
  revalidateTag: (tag: string, profile: unknown) => void calls.revalidate.push([tag, profile]),
}));

const { clearCacheTag, updateGarageTags } = await import("@bms-carvolf/core/server/cache-tags");
const { surfaceRoute } = await import("@bms-carvolf/core/server/surface");

beforeEach(() => {
  calls.update = [];
  calls.revalidate = [];
});

/** A request as CarVolf-API's proxy hands it on. */
const request = () => new Request("http://localhost:6003/api/console/v1/master/locations/states", { method: "POST", headers: { "x-carvolf-surface": "console" } });

describe("clearCacheTag: updateTag in a Server Action, an expiry in a route handler", () => {
  it("uses updateTag outside a route handler (Server Actions: read-your-own-writes)", () => {
    clearCacheTag("master:locations");
    expect(calls.update).toEqual(["master:locations"]);
    expect(calls.revalidate).toEqual([]);
  });

  it("expires the tag inside a route handler, where updateTag would throw after the write", async () => {
    const route = surfaceRoute(async () => {
      clearCacheTag("master:locations");
      updateGarageTags("g1", "tax");
      return Response.json({ ok: true });
    });
    expect((await route(request())).status).toBe(200);
    expect(calls.update).toEqual([]);
    expect(calls.revalidate).toEqual([
      ["master:locations", { expire: 0 }],
      ["garage:g1:tax", { expire: 0 }],
    ]);
  });

  it("stays in the route handler's context across awaits", async () => {
    const route = surfaceRoute(async () => {
      await new Promise((r) => setTimeout(r, 1));
      clearCacheTag("master:vehicles");
      return Response.json({ ok: true });
    });
    await route(request());
    expect(calls.revalidate).toEqual([["master:vehicles", { expire: 0 }]]);
  });
});
