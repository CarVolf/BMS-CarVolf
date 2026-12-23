import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { latestBundledMigration } from "../../scripts/check-schema-current.mjs";

/*
 * scripts/vercel-migrate.sh, run with a fake `node` (and `npx`) on PATH that only record their calls
 * and which database they were given. Covers 8 Dec 2026: DATABASE_URL_UNPOOLED pointed at another
 * Neon project, the script migrated it, and production 500ed on columns it never got.
 */

const script = path.resolve(import.meta.dirname, "../../scripts/vercel-migrate.sh");
const PROD = "postgresql://owner:pw@ep-prod-1234-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
const PROD_DIRECT = "postgresql://owner:pw@ep-prod-1234.us-east-1.aws.neon.tech/neondb?sslmode=require";
const OTHER = "postgresql://other:pw@ep-other-9999.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

let bin: string;
let calls: string;

beforeEach(() => {
  bin = mkdtempSync(path.join(tmpdir(), "vercel-migrate-"));
  calls = path.join(bin, "calls.log");
  writeFileSync(calls, "");
  for (const name of ["npx", "node"]) {
    const fake = path.join(bin, name);
    writeFileSync(fake, `#!/bin/sh\nprintf '%s %s | %s\\n' "${name}" "$*" "$DATABASE_URL" >> "${calls}"\n`);
    chmodSync(fake, 0o755);
  }
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

function run(env: Record<string, string>) {
  const result = spawnSync("sh", [script], {
    encoding: "utf8",
    // Only these variables: the developer's own DATABASE_URL must never leak into a case.
    env: { PATH: `${bin}:/usr/bin:/bin`, VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main", ...env } as unknown as NodeJS.ProcessEnv,
  });
  return { ...result, calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) };
}

describe("vercel-migrate.sh", () => {
  it("migrates the runtime DATABASE_URL's direct host, then checks the schema", () => {
    const r = run({ DATABASE_URL: PROD });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([`node scripts/migrate-locked.mjs | ${PROD_DIRECT}`, `node scripts/check-schema-current.mjs | ${PROD_DIRECT}`]);
  });

  it("refuses when DATABASE_URL_UNPOOLED names another database, before migrating anything", () => {
    const r = run({ DATABASE_URL: PROD, DATABASE_URL_UNPOOLED: OTHER });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("DATABASE_URL_UNPOOLED names a different database");
    expect(r.calls).toEqual([]);
    expect(r.stdout + r.stderr).not.toContain("pw@");
  });

  it("refuses a mismatched DATABASE_URL_DIRECT or DATABASE_APP_URL too", () => {
    expect(run({ DATABASE_URL: PROD, DATABASE_URL_DIRECT: OTHER }).status).toBe(1);
    expect(run({ DATABASE_URL: PROD, DATABASE_APP_URL: OTHER }).status).toBe(1);
  });

  it("accepts companions on the same host and database with another role", () => {
    const appRole = "postgresql://carvolf_app:x@ep-prod-1234-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
    const r = run({ DATABASE_URL: PROD, DATABASE_URL_UNPOOLED: PROD_DIRECT, DATABASE_APP_URL: appRole });
    expect(r.status).toBe(0);
    expect(r.calls[0]).toBe(`node scripts/migrate-locked.mjs | ${PROD_DIRECT}`);
  });

  it("treats another database name on the same host as different", () => {
    expect(run({ DATABASE_URL: PROD, DATABASE_URL_UNPOOLED: PROD_DIRECT.replace("/neondb", "/scratch") }).status).toBe(1);
  });

  it("console project migrates too: its build runs first and would otherwise ship on the old schema", () => {
    const r = run({ DATABASE_URL: PROD, APP_SURFACE: "console" });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([`node scripts/migrate-locked.mjs | ${PROD_DIRECT}`, `node scripts/check-schema-current.mjs | ${PROD_DIRECT}`]);
  });

  it("fails without DATABASE_URL", () => {
    const r = run({});
    expect(r.status).toBe(1);
    expect(r.calls).toEqual([]);
  });

  it("skips previews and refuses production builds of other branches", () => {
    expect(run({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feature", DATABASE_URL: PROD }).calls).toEqual([]);
    expect(run({ VERCEL_GIT_COMMIT_REF: "feature", DATABASE_URL: PROD }).status).toBe(1);
  });
});

describe("check-schema-current.mjs", () => {
  it("reads the last journal entry", () => {
    const journal = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../../../packages/database/drizzle/meta/_journal.json"), "utf8"));
    const last = journal.entries.at(-1);
    expect(latestBundledMigration()).toEqual({ tag: last.tag, when: last.when });
  });

});
