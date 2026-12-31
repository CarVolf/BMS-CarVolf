@AGENTS.md

# CarVolf customer website: working notes for Claude

- For car owners, not garage staff. Plan and open decisions: `docs/architecture/customer-app.md`.
- **Its own look.** Brand yellow `#FFD600` with near-black on it, pill buttons and fields, 16px cards, the number plate (`Plate`) as the signature. Ghost-UI and `check:design` don't apply here, and none of this goes into the garage or console. Tokens and `btn`, `field`, `card`, `chip` live in `src/app/globals.css`; no hex values in screens. Yellow is a fill, never text or a link.
- Load the `taste` skill for copy. Its writing, form and accessibility rules still apply.
- Screens use only `api`, `useLoad` and `useAction` from `src/data/api.ts`. The contract is `CustomerApi` in `src/data/types.ts`; `src/data/sample.ts` implements it in the browser. Connecting the real API means replacing that one implementation.
- The sample data and rules match the Android app (`Customer-CarVolf App/shared`). Change both, each in its own session.
- Never import `@bms-carvolf/core` or `@bms-carvolf/database`: customers reach data only through the customer API, never staff code.
- A booking is a request until the garage confirms it. `visiblePrice` alone decides whether a price shows. Reasons are dropdowns.
- Times are India time, as plain text (`src/lib/time.ts`).
