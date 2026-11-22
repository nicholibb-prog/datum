import { connection } from "next/server";

import { Dashboard } from "@/components/dashboard";
import { readPageSnapshot } from "@/lib/cache";

export default async function Page() {
  await connection();
  const initial = await readPageSnapshot();
  return <Dashboard initial={initial} />;
}
