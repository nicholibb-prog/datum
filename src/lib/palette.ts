/**
 * Item 117: the same five desk colours were literals in `/` and again in
 * `globals.css`. One token list makes the "one colour per class" rule assertable.
 */
export const PALETTE = {
  /** Ocean / stage ground. */
  ocean: "#1a242b",
  /** Brass: brand, progress, atmosphere. */
  brass: "#c6a15b",
  /** Seal: must-see marks and the destructive badge. */
  seal: "#8f2d32",
  /** Paper: body text and point marks. */
  paper: "#f4efe6",
  /** Ink: page ground. */
  ink: "#14110e",
} as const;

/**
 * `rgba(143, 45, 50, 0.72)` from `#8f2d32`. The globe's materials take an
 * rgba string, so the alpha belongs to the colour's single definition.
 */
export function rgba(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((part) => part + part).join("") : value;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`not a hex colour: ${hex}`);
  const number = Number.parseInt(full, 16);
  const red = (number >> 16) & 0xff;
  const green = (number >> 8) & 0xff;
  const blue = number & 0xff;
  const clamped = Math.min(1, Math.max(0, alpha));
  return `rgba(${red}, ${green}, ${blue}, ${clamped})`;
}
