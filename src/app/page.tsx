import { connection } from "next/server";

import { Dashboard } from "@/components/dashboard";
import { readPageSnapshot } from "@/lib/cache";
import { pagePayload } from "@/lib/wire-payload";

export default async function Page() {
  await connection();
  // Items 65/68: drop deskOf and the ledger records before they reach the RSC
  // payload; no component reads either, and they were 53% of a 7.4 MB page.
  const initial = pagePayload(await readPageSnapshot());
  return <Dashboard initial={initial} />;
}
