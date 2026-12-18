import { readdirSync, statSync } from "node:fs";
import path from "node:path";

/** This app's root (apps/api-carvolf). */
export const ROOT = path.resolve(import.meta.dirname, "../..");
/** packages/core: the server code the routes call. */
export const CORE_ROOT = path.resolve(ROOT, "../../packages/core");

/** .ts / .tsx files under a folder. (apps/garage/tests/guardrails scans this app's src too, for tenancy, audit and caching.) */
export function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}
