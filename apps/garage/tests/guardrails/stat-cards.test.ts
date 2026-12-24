import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { relPath, ROOT, sourceFiles } from "./files";

/*
 * Design system → Stat cards: a page that shows stat cards shows at least four, so the row never has a
 * gap. Counts the cards written out in each stat grid (a grid holding <StatCard>, or a report's <Stats>),
 * in both apps. A grid that maps over a list isn't counted here; a list that can come up short (the console
 * home) checks its own length.
 */
const MIN = 4;

/** Stat grids with fewer than MIN cards, as "<cards found>". */
export function shortStatGrids(src: string): number[] {
  const grids = src.matchAll(/^([ \t]*)<(div className="[^"]*\bgrid\b[^"]*"|Stats)>\n([\s\S]*?)\n\1<\/(?:div|Stats)>/gm);
  return [...grids]
    .map((m) => m[3]!)
    .filter((body) => /<StatCard\b/.test(body) && !/\.map\(/.test(body))
    // A card built by hand (QC's Common Failure Points) counts too.
    .map((body) => (body.match(/<(StatCard|Card)\b/g) ?? []).length)
    .filter((n) => n < MIN);
}

describe("stat cards", () => {
  it("finds a short grid", () => {
    const grid = (n: number) => `  <div className="mb-4 grid grid-cols-2">\n${"    <StatCard />\n".repeat(n)}  </div>`;
    expect(shortStatGrids(grid(3))).toEqual([3]);
    expect(shortStatGrids(grid(4))).toEqual([]);
  });

  it("come at least four to a page", () => {
    const files = [...sourceFiles(path.join(ROOT, "src")), ...sourceFiles(path.join(ROOT, "../volfconsole/src"))].filter((f) => f.endsWith(".tsx"));
    const short = files.flatMap((f) => shortStatGrids(readFileSync(f, "utf8")).map((n) => `${relPath(f)}: ${n} cards`));
    expect(short, "Add a useful figure, or leave the row out").toEqual([]);
  });
});
