import { connection } from "next/server";

/**
 * Item 172: a prerendered 404 ships its bootstrap script without a nonce, and
 * a strict CSP blocks it -- the page renders but never hydrates. This is the
 * same dynamic-render marker `/` and `/unlock` use, so every document the desk
 * serves is rendered per request and carries the nonce from `proxy.ts`.
 */
export default async function NotFound() {
  await connection();
  return (
    <main className="datum" style={{ padding: "4rem 1.25rem" }}>
      <h1 className="word">Datum</h1>
      <p className="sub">There is nothing at this address. The desk is at /.</p>
    </main>
  );
}
