# CarVolf-API on Vercel (`api-carvolf`)

CarVolf-API is no longer in this repository. It lives in [CarVolf/API-CarVolf](https://github.com/CarVolf/API-CarVolf) (ADR 0002), and its deployment guide is `docs/deployment/api-carvolf-on-vercel.md` there.

What still matters here:

- The garage and console builds forward `/api/*` to it through `API_ORIGIN` (`apps/garage/next.config.ts`).
- After a database switch, deploy the garage first (its build migrates), then the console, then `api-carvolf`.
- A schema change is made and migrated here first. Copy `packages/database` to API-CarVolf before deploying an API change that uses it.
