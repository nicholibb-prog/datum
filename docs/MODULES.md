# Module boundaries

Who owns what, and what may not be imported from where. A module that
crosses one of these lines is a defect even if every test is green, because the
next change will not know which side owns the truth.

## Layers

```
src/lib/*            pure domain logic, no React, no Next, no DOM
src/components/*     React views; may import lib, may not do I/O directly
src/app/**           routing, request handling, server-only wiring
src/proxy.ts         runs before every page and route (auth + CSP nonce), no domain logic
scripts/*            command-line helpers; may import only lib files without `@/` imports,
                     because plain Node runs them; never imported by src
e2e/*                browser and contract proof, never imported by src
```

## Rules

| Rule | Why | Enforced by |
|---|---|---|
| `src/lib` must not import `react`, `next/*`, or `@/components` | the domain must be testable without a DOM and reusable by the poller | `eslint` + `src/lib/boundaries.test.ts` |
| `src/components` must not import `next/server` or `node:fs` | a view that reads the filesystem cannot render on the client | `src/lib/boundaries.test.ts` |
| `src/lib` reads `process.env` only inside an exported function that takes an env argument with a default | tests can pass a fake env instead of mutating the process | review (a `process.env` read at module scope is the smell) |
| `src/lib/cache.ts` owns the snapshot; nothing else writes `bag()` | one writer means the revision is meaningful | `cache.ts` exports no setter except the test hooks |
| `src/lib/assemble.ts` owns the rail; components sort nothing | the 100-cap, the window, and the outlet rule live in one function | `rail-cap.test.ts`, `spec-invariants.test.ts` |
| a component may fetch only this app's own routes | every fetch is on a route or the poller, so failure copy has one owner | `src/components/*.test.tsx` |
| `e2e/*` may import nothing from `src/*` except types | a proof that reuses the implementation proves nothing | review |

## The three seams

- **Feed in:** `src/lib/parse-feed.ts` (bytes → items) then `src/lib/assemble.ts`
  (items → rail). Failure handling lives in `src/lib/cache.ts`'s `refreshFeed`.
- **Snapshot out:** `src/lib/cache.ts` publishes one `Snapshot`; every route and
  page reads it. `src/lib/types.ts` is the only shared shape.
- **User action:** components call routes (`/api/summarize`, `/api/session`) and
  never the upstream services. The refresh path makes no model call.
- **Labels:** `src/lib/triage-lane-run.ts` runs one round over `claude-lane.ts` or the
  local model, `triage-ledger.ts` keeps the answers, and `assemble.ts` puts them on the
  rows. `lane-health.ts` decides when a model rests, `lane-message.ts` how that is said.
- **Status:** `src/lib/desk-status.ts` alone decides green, amber or red.

## Adding a module

1. Put pure logic in `src/lib/<name>.ts` with a colocated `<name>.test.ts`.
2. If it needs the network, put the call in `src/app/api/**/route.ts` and the
   decision in `src/lib`.
3. If it renders, keep the state in the component and the rules in `src/lib`.
