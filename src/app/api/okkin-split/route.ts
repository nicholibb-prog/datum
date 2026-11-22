import { splitBag } from "@/lib/split-calls";
import { splitWindow } from "@/lib/split-store";

/**
 * t2411 split counts (loopback-only app): share of items by classifier and the
 * reasons, for the last 1 h and 24 h, plus queue depth and DeepSeek spend.
 * Read-only; it never starts a pass and never touches Okkin.
 */
export async function GET() {
  return Response.json(
    { generatedAt: Date.now(), ...splitWindow(splitBag(), Date.now()) },
    { headers: { "cache-control": "no-store" } },
  );
}
