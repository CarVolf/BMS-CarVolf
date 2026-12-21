import { readdirSync, statSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");
/** packages/core: the server code (features, server, lib, config, env) moved out of this app. */
export const CORE_ROOT = path.resolve(ROOT, "../../packages/core");
const REPO_ROOT = path.resolve(ROOT, "../..");

/** A file's path from the repository root ("apps/garage/src/…" or "packages/core/src/…"), with forward slashes. */
export function relPath(file: string): string {
  return path.relative(REPO_ROOT, file).split(path.sep).join("/");
}

/**
 * Application source files the guardrails scan: this app's src and packages/core/src (schema
 * definitions and seed scripts excluded). The /api/* route handlers live in CarVolf/API-CarVolf,
 * whose own guardrails scan them.
 */
export function sourceFiles(dir?: string): string[] {
  if (!dir) return [...sourceFiles(path.join(ROOT, "src")), ...sourceFiles(path.join(CORE_ROOT, "src"))];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      // The schema itself defines tables; seed scripts run outside any tenant.
      if (full.endsWith(path.join("server", "db", "schema")) || full.endsWith(path.join("server", "db", "seed"))) continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}
