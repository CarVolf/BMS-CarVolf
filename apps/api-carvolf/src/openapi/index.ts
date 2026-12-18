import { version } from "../../package.json";
import { components } from "./components";
import { consolePaths } from "./paths/console";
import { mobilePaths } from "./paths/mobile";
import { servicePaths } from "./paths/service";
import type { Paths } from "./types";

/*
 * CarVolf-API's OpenAPI 3.1 document: served at /openapi.json (and Swagger UI at /docs) when
 * API_DOCS_ENABLED=true or in development, and exported to openapi.json by `pnpm openapi:export`.
 * tests/guardrails/openapi-routes.test.ts fails when a route.ts and this document disagree.
 */

const sortPaths = (paths: Paths): Paths => Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b)));

const TAG_DESCRIPTIONS: Record<string, string> = {
  "Mobile · Auth": "Garage mobile app: sign-in with email and password, bearer tokens.",
  "Console · Auth": "CarVolf Console app: sign-in with two-step verification.",
};
const GROUP_ORDER = ["Mobile", "Console", "Service"];

/** Every tag the operations use, grouped Mobile, Console, Service, then by name. */
function tagsFor(paths: Paths) {
  const names = new Set(Object.values(paths).flatMap((item) => Object.values(item).flatMap((op) => op?.tags ?? [])));
  const group = (t: string) => {
    const i = GROUP_ORDER.indexOf(t.split(" · ")[0]);
    return i === -1 ? GROUP_ORDER.length : i;
  };
  return [...names]
    .sort((a, b) => group(a) - group(b) || a.localeCompare(b))
    .map((name) => (TAG_DESCRIPTIONS[name] ? { name, description: TAG_DESCRIPTIONS[name] } : { name }));
}

export function buildOpenApiDocument() {
  const paths = sortPaths({ ...servicePaths, ...mobilePaths, ...consolePaths });
  return {
    openapi: "3.1.0",
    info: {
      title: "CarVolf-API",
      version,
      description: [
        "Every /api/* endpoint of CarVolf BMS: the garage mobile app's API (/api/v1), the CarVolf Console app's API (/api/console/v1), authentication, notifications, backups, scheduled jobs and health.",
        "",
        "**Envelopes.** Successful JSON answers are `{ data, message? }`; errors are `{ error: { code, message, fieldErrors? } }` (service routes noted otherwise). Every answer is `cache-control: private, no-store`.",
        "",
        "**Switches.** /api/v1 answers 404 unless MOBILE_API_ENABLED=true; /api/console/v1 answers 404 unless CONSOLE_API_ENABLED=true.",
        "",
        "**Money.** Request bodies send amounts as rupee decimal strings (\"1250.00\"), as the web forms do. Responses return integer paise (1 rupee = 100 paise). Each field's schema says which.",
        "",
        "**Searches** are POST with the query in the body, so names, phone numbers and emails never appear in URLs or logs.",
      ].join("\n"),
    },
    servers: [
      { url: "https://api.carvolf.com", description: "Production" },
      { url: "http://localhost:6003", description: "Local (pnpm dev)" },
    ],
    tags: tagsFor(paths),
    paths,
    components,
  };
}

export type OpenApiDocument = ReturnType<typeof buildOpenApiDocument>;
