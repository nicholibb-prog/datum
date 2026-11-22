import { readSnapshot } from "@/lib/cache";

export async function GET() {
  const snap = await readSnapshot();
  return Response.json(snap, { headers: { "cache-control": "no-store" } });
}
