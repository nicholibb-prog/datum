# datum

A local-first 3D globe intelligence dashboard built on Next.js. Datum fuses a WebGL-rendered world view with a compact API surface for triage, summarization, spend, ledger, and session workflows, so you can explore geospatial context and operate on structured event data from a single interface. It is designed to run on the loopback interface by default, keeping your working data and model interactions on your machine unless you deliberately expose the server.

## Key Features

- **Interactive 3D globe** — WebGL globe powered by `three`, `globe.gl`, and `react-globe.gl`, with country boundaries sourced from `world-atlas` / `topojson-client`.
- **Event-led intelligence panel** — Card-based event stream (`event-card.tsx`) paired with a dashboard shell for browsing and acting on records.
- **Bundled API routes** — First-party endpoints for health, ledger, session, spend, summarize, triage, and split operations, plus an unlock route for gated flows.
- **Type-safe stack** — React 19 + TypeScript throughout, with strict lint/typecheck scripts wired into the pipeline.
- **Fast feedback loops** — Vitest for unit tests, Playwright for end-to-end runs, and a preflight check executed automatically before `dev`, `build`, and `start`.
- **Zero telemetry by default** — Next.js telemetry is explicitly disabled in all runtime scripts.

## Tech Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16 |
| UI | React 19, Tailwind CSS 4, shadcn, Base UI, `class-variance-authority` |
| Icons | `lucide-react` |
| 3D / Geo | `three`, `globe.gl`, `react-globe.gl`, `world-atlas`, `topojson-client` |
| Data parsing | `fast-xml-parser`, `fflate` |
| Animation | `tw-animate-css` |
| Language | TypeScript 5 |
| Testing | Vitest, Playwright |
| Linting | ESLint 9 with `eslint-config-next` |
| Load testing | `autocannon` |

## Local Development

**Requirements:** Node.js `>=22.6`.

```bash
# Install dependencies
npm install

# Start the dev server (runs preflight, then binds locally)
npm run dev

# Run unit tests
npm test

# Run type checking
npm run typecheck

# Run linting
npm run lint

# End-to-end tests
npm run test:e2e

# Production build & start
npm run build
npm run start
```

`predev`, `prebuild`, and `prestart` invoke `scripts/preflight.mjs` automatically; if it fails, fix the reported issue before the command will proceed. The dev and start scripts use a local bind wrapper (`scripts/next-bind.mjs`) that keeps the server on loopback by default.

## Project Structure

```
datum/
├── src/
│   ├── components/
│   │   ├── dashboard.tsx        # Main dashboard shell and layout
│   │   ├── globe-view.tsx       # 3D globe rendering
│   │   ├── globe-boundary.tsx   # Country boundary overlays
│   │   ├── event-card.tsx       # Event record card
│   │   └── nest.tsx             # Nested/composite view container
│   └── app/
│       └── api/
│           ├── health/          # Liveness / readiness probe
│           ├── ledger/          # Ledger records
│           ├── okkin-split/     # Split operation
│           ├── session/         # Session lifecycle
│           ├── spend/           # Spend accounting
│           ├── summarize/       # Summarization endpoint
│           └── triage/          # Triage endpoint
├── scripts/
│   ├── preflight.mjs            # Pre-run environment validation
│   ├── next-bind.mjs            # Loopback bind wrapper for Next.js
│   └── okkin.mjs                # Auxiliary CLI
├── e2e/                         # Playwright end-to-end suite
└── package.json
```

## Security & Privacy

- **Loopback-first.** Dev and start commands are wrapped by `scripts/next-bind.mjs`, which binds the server to localhost by default. Exposing the app to a network interface is a deliberate, manual change — treat it as a security decision.
- **No secrets in the repo.** Configuration is expected to come from the environment. Never commit `.env` files, API keys, or credentials. If you add provider keys for the summarize/triage flows, keep them in untracked env files or your local secret manager.
- **Telemetry disabled.** `NEXT_TELEMETRY_DISABLED=1` is set on `dev`, `build`, and `start`; no usage data is sent upstream.
- **Local data paths.** Runtime state and caches live under the project directory or your OS temp/app-data locations — nothing is uploaded by default.
- **Dependency hygiene.** Run `npm audit` and keep `package.json` pinned via the lockfile when deploying.
