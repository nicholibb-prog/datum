// B9/B8 benchmark: build one desk from a fixed input, N times, and report each
// build's wall time. Run from the repo root:
//   source ops/datum-env.sh && npx tsx bench-build.ts [rows] [builds]
// Build 1 is cold (fresh jiti cache + fresh prepared set); builds 2..N are the
// poller's repeat case (same rows, same pins). The rows are synthetic but shaped
// like the live desk (~4.8k rows, utm params, mixed outlets/countries).
import { buildDesk } from "@/lib/assemble";
import type { RawItem } from "@/lib/types";

const rows = Number(process.argv[2] ?? 4800);
const builds = Number(process.argv[3] ?? 7);

function raw(n: number): RawItem[] {
  const out: RawItem[] = [];
  for (let i = 0; i < n; i += 1) {
    const hour = String(10 + (i % 12)).padStart(2, "0");
    out.push({
      outlet: ["Reuters", "AP", "Guardian", "Le Monde", "Anadolu"][i % 5]!,
      url: `https://bench.example/story-${i}?utm_source=x&utm_medium=y`,
      title: `Story ${i} on a border crossing and a sanctions notice in district ${i % 97}`,
      iso: ["US", "FR", "IN", "UA", "TR"][i % 5]!,
      seenAt: `2026-11-24T${hour}:${String(i % 60).padStart(2, "0")}:00Z`,
    } as unknown as RawItem);
  }
  return out;
}

async function main(): Promise<void> {
  const input = raw(rows);
  const pins: never[] = [];
  const ms: number[] = [];
  for (let i = 0; i < builds; i += 1) {
    const t0 = performance.now();
    const desk = await buildDesk(input, pins, Date.now());
    ms.push(Math.round(performance.now() - t0));
    if (i === 0) console.log(JSON.stringify({ rows, rail: desk.rail.length, desk: desk.deskOf.length, ingested: desk.ledger.ingested }));
  }
  const warm = ms.slice(1).sort((a, b) => a - b);
  const pick = (q: number) => (warm.length ? warm[Math.min(warm.length - 1, Math.ceil(q * warm.length) - 1)] : null);
  console.log(JSON.stringify({ rows, builds, coldMs: ms[0], warmMedianMs: pick(0.5), warmMaxMs: warm[warm.length - 1] ?? null, allMs: ms }));
}

void main();
