import { bootWarm, shouldBootWarm } from "@/lib/boot";

// Next.js calls register() from the server prepare() path, before a request
// is required. warmDesk() starts the poll and returns. Feed fetches are not
// awaited. The minute timer stays unref'd so process exit is not held open.
export async function register() {
  // The desk needs Node. Next also compiles this file for its edge runtime, and
  // the literal test below is what keeps the poller out of that copy.
  if (process.env.NEXT_RUNTIME !== "edge") {
    if (!shouldBootWarm(process.env)) return;
    try {
      const { warmDesk } = await import("@/lib/cache");
      bootWarm(process.env, () => {
        warmDesk("boot");
      });
    } catch (error) {
      console.error("[instrumentation] failed to load the poller:", error);
    }
    try {
      const { loadSessionSecret } = await import("@/lib/session-cookie");
      loadSessionSecret();
    } catch (error) {
      console.error("[instrumentation] session key was not prepared at boot:", error);
    }
  }
}
