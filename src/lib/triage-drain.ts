/**
 * geo-t2560: the balance knob. A pass that answers everything it offered has
 * waited for the honest one (budget or a down lane), and the next pass is due
 * at the fixed cadence anyway; a pass that left offered rows behind should not
 * make them wait a whole interval, because those rows were already in hand
 * when the pass was slow (808 rows took 9.9 min on 2026-11-24). So the next
 * pass is moved earlier, in proportion to the share left behind, but never
 * sooner than GEO_DRAIN_MIN_MS and never later than the interval.
 */
export const GEO_DRAIN_MIN_MS = 60_000;

/**
 * Full batches in the last/first run, recorded by the lane when a batch ran
 * out of its time budget (see geoBatchTimeoutMs). A pass that had to restart
 * the 24-row batches is the slow one that made the p95 23.6 min on
 * 2026-11-24 (808 rows, but 34 Okkin calls for the first 808 and then more).
 */
export function passFullShare(batches: { full?: number; calls?: number }): number {
  const calls = Math.max(0, batches.calls ?? 0);
  if (calls <= 0) return 0;
  return Math.min(1, Math.max(0, (batches.full ?? 0) / calls));
}/** Next pass: `intervalMs`, earlier while some batches were wasted. */
export function drainDelayMs(intervalMs: number, fullShare: number): number {
  const interval = Math.max(GEO_DRAIN_MIN_MS, Math.floor(intervalMs));
  const share = Math.min(1, Math.max(0, fullShare));
  if (share <= 0) return interval;
  return Math.max(GEO_DRAIN_MIN_MS, Math.min(interval, Math.round(interval * (1 - share))));
}
