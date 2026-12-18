import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "@/openapi";
import { ROOT, sourceFiles } from "./files";

/*
 * The OpenAPI document (src/openapi) must list exactly the operations the route files export:
 * every exported GET/POST/PUT/PATCH/DELETE under src/app, and nothing a route doesn't serve.
 * The docs routes themselves (/docs, /openapi.json) aren't API and are left out.
 *
 * openapi.json at this app's root is the committed copy of the document (for Postman, codegen and
 * the Android apps). It must match; regenerate it with `pnpm openapi:export`.
 */

const APP = path.join(ROOT, "src", "app");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const NOT_API = new Set(["/docs", "/docs/swagger-init.js", "/openapi.json"]);
const EXPORTED = path.join(ROOT, "openapi.json");

/** src/app/api/v1/job-cards/[id]/route.ts → /api/v1/job-cards/{id}; [...all] → {all}. */
function routePath(file: string): string {
  const rel = path.relative(APP, path.dirname(file)).split(path.sep).join("/");
  const p = `/${rel}`.replace(/\[\.\.\.(\w+)\]/g, "{$1}").replace(/\[(\w+)\]/g, "{$1}");
  return p === "/" ? "/" : p.replace(/\/$/, "");
}

function routeOperations(): string[] {
  const ops: string[] = [];
  for (const file of sourceFiles(APP).filter((f) => path.basename(f) === "route.ts")) {
    const p = routePath(file);
    if (NOT_API.has(p)) continue;
    const src = readFileSync(file, "utf8");
    for (const m of METHODS) if (new RegExp(`export\\s+const\\s+${m}\\b`).test(src)) ops.push(`${m} ${p}`);
  }
  return ops.sort();
}

const doc = buildOpenApiDocument();

function specOperations(): string[] {
  return Object.entries(doc.paths)
    .flatMap(([p, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${p}`))
    .sort();
}

describe("guardrail: the OpenAPI document matches the routes", () => {
  it("finds the routes", () => {
    expect(routeOperations().length).toBeGreaterThan(80);
  });

  it("documents every route operation, and only those", () => {
    const routes = routeOperations();
    const spec = specOperations();
    expect(routes.filter((o) => !spec.includes(o)), "routes missing from src/openapi").toEqual([]);
    expect(spec.filter((o) => !routes.includes(o)), "documented operations no route serves").toEqual([]);
  });

  it("gives every operation a unique operationId, tags, summary, security and responses", () => {
    const ids = new Set<string>();
    for (const [p, item] of Object.entries(doc.paths)) {
      for (const [m, op] of Object.entries(item)) {
        if (!op) continue;
        const where = `${m.toUpperCase()} ${p}`;
        expect(op.operationId, where).toMatch(/^[a-z][A-Za-z0-9]+$/);
        expect(ids.has(op.operationId), `duplicate operationId ${op.operationId}`).toBe(false);
        ids.add(op.operationId);
        expect(op.tags?.length, where).toBeGreaterThan(0);
        expect(op.summary, where).toBeTruthy();
        expect(op.security, `${where}: say who may call it (SECURITY.none for public)`).toBeDefined();
        expect(Object.keys(op.responses).length, where).toBeGreaterThan(0);
      }
    }
  });

  it("declares every path parameter", () => {
    for (const [p, item] of Object.entries(doc.paths)) {
      const names = [...p.matchAll(/\{(\w+)\}/g)].map((x) => x[1]);
      for (const [m, op] of Object.entries(item)) {
        if (!op) continue;
        const declared = (op.parameters ?? []).flatMap((x) => ("in" in x && x.in === "path" ? [x.name] : []));
        expect(declared.sort(), `${m.toUpperCase()} ${p}`).toEqual([...names].sort());
      }
    }
  });

  it("resolves every $ref", () => {
    const json = JSON.stringify(doc);
    for (const [, kind, name] of json.matchAll(/"\$ref":"#\/components\/(\w+)\/(\w+)"/g)) {
      const group = (doc.components as Record<string, Record<string, unknown>>)[kind];
      expect(group?.[name], `#/components/${kind}/${name}`).toBeDefined();
    }
  });

  it("matches the committed openapi.json (pnpm openapi:export)", () => {
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    if (process.env.UPDATE_OPENAPI === "1") writeFileSync(EXPORTED, text);
    expect(existsSync(EXPORTED), "run pnpm openapi:export").toBe(true);
    expect(readFileSync(EXPORTED, "utf8") === text, "openapi.json is stale: run pnpm openapi:export").toBe(true);
  });
});
