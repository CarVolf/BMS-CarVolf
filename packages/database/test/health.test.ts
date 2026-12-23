import { describe, expect, it } from "vitest";
import { pgErrorCode, probeAuthSchema } from "@bms-carvolf/database/health";

type FakeDb = Parameters<typeof probeAuthSchema>[0];

/** A Drizzle-shaped client whose LIMIT 0 selects throw `err` on the nth table (or never). */
function fakeDb(err?: unknown, failAt = 0) {
  const state = { tables: 0 };
  const db = {
    select: () => ({
      from: () => ({
        limit: async (n: number) => {
          expect(n).toBe(0);
          if (err !== undefined && state.tables === failAt) throw err;
          state.tables++;
          return [];
        },
      }),
    }),
  };
  return { db: db as unknown as FakeDb, state };
}

// Drizzle wraps the driver error: Error("Failed query: …", { cause: DatabaseError{ code } }).
const wrapped = (code: string) => new Error("Failed query: select …", { cause: Object.assign(new Error("pg"), { code }) });

describe("pgErrorCode", () => {
  it("finds the SQLSTATE under Drizzle's wrapper", () => {
    expect(pgErrorCode(wrapped("42703"))).toBe("42703");
  });
  it("reads a bare driver error", () => {
    expect(pgErrorCode(Object.assign(new Error("x"), { code: "42P01" }))).toBe("42P01");
  });
  it("ignores Node error codes and non-errors", () => {
    expect(pgErrorCode(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBeUndefined();
    expect(pgErrorCode(null)).toBeUndefined();
    expect(pgErrorCode("boom")).toBeUndefined();
  });
});

describe("probeAuthSchema", () => {
  it("is ok when every required table answers", async () => {
    const f = fakeDb();
    await expect(probeAuthSchema(f.db)).resolves.toBe("ok");
    expect(f.state.tables).toBe(10);
  });

  it("reports a mismatch for a missing column (the 8 Dec 2026 outage)", async () => {
    await expect(probeAuthSchema(fakeDb(wrapped("42703"), 1).db)).resolves.toBe("mismatch");
  });

  it("reports a mismatch for a missing product table", async () => {
    await expect(probeAuthSchema(fakeDb(wrapped("42P01"), 7).db)).resolves.toBe("mismatch");
  });

  it("rethrows anything else, so the caller reports the database down", async () => {
    const down = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    await expect(probeAuthSchema(fakeDb(down).db)).rejects.toBe(down);
  });
});
