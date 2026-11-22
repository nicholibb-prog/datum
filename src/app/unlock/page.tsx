import { connection } from "next/server";

import { UnlockForm } from "./unlock-form";

/**
 * Item 172: this route must render per request, not at build time. Next only
 * stamps a nonce on a page it renders while serving a request that carries the
 * nonce-bearing CSP header (`proxy.ts`), so a prerendered `/unlock` would ship
 * scripts with no nonce -- and a strict CSP would block them, leaving the
 * operator with a form that cannot submit. `connection()` is the same
 * dynamic-render marker `src/app/page.tsx` already uses.
 */
export default async function UnlockPage() {
  await connection();
  return <UnlockForm />;
}
