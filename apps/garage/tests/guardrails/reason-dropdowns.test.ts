import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REASONS } from "@bms-carvolf/core/config/reasons";

/* A field labelled "Reason" is a dropdown of set reasons, in both apps (design-system.md → Reasons). */

const APPS = path.resolve(import.meta.dirname, "../../..");
const tsx = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => path.join(dir, f));

describe("reasons are dropdowns", () => {
  it("no Reason field is a free text box", () => {
    const typed: string[] = [];
    let fields = 0;
    for (const file of ["garage", "volfconsole"].flatMap((a) => tsx(path.join(APPS, a, "src")))) {
      for (const [field] of readFileSync(file, "utf8").matchAll(/<FormField\b[^>]*label="Reason"[\s\S]*?<\/FormField>/g)) {
        fields++;
        if (/<(Textarea|Input)\b/.test(field)) typed.push(path.relative(APPS, file));
      }
    }
    expect(fields).toBeGreaterThan(15);
    expect(typed).toEqual([]);
  });

  it("every set reason is long enough for the server's checks and listed once", () => {
    for (const [key, list] of Object.entries(REASONS)) {
      expect(new Set(list).size, key).toBe(list.length);
      for (const r of list) expect(r.length, r).toBeGreaterThanOrEqual(5);
    }
  });
});
