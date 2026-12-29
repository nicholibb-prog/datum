/**
 * W04: the two decisions a globe click makes before it opens a shell.
 *
 * `pickPinId` is the same policy `stackPick` (globe-points) documents for a
 * collapsed cluster — the must-see member first, then the first pin — expressed
 * for the id list the render buffer already carries, so a click and the keyboard
 * chip open the same record.
 *
 * `isTap` keeps a rotation from being read as a click: globe.gl emits
 * `onPolygonClick`/`onPointClick` on the pointerup that ends a drag, so a
 * drag-to-turn that happens to stop over a country used to open that shell.
 */
export function pickPinId(ids: string[], mustSee: Record<string, boolean>): string | undefined {
  if (ids.length === 0) return undefined;
  return ids.find((id) => mustSee[id]) ?? ids[0];
}

/** Pointer travel, in CSS pixels, below which a press counts as a tap. */
export const TAP_SLOP = 6;

export function isTap(
  start: { x: number; y: number } | null | undefined,
  end: { x: number; y: number } | null | undefined,
  slop = TAP_SLOP,
): boolean {
  if (!start || !end) return true;
  return Math.hypot(end.x - start.x, end.y - start.y) <= slop;
}
