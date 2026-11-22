import { summarizeLocal } from "@/lib/okkin";
import { sameOriginRequest } from "@/lib/same-origin";

export async function POST(request: Request) {
  const port = new URL(request.url).port || "80";
  if (!sameOriginRequest(request.headers, port)) {
    return Response.json({ error: "The summarizer is loopback same-origin only." }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as { title?: string } | null;
  const title = (body?.title ?? "").trim().slice(0, 400);
  if (!title) return Response.json({ error: "A headline is required." }, { status: 400 });
  const result = await summarizeLocal(
    `Summarize only this headline in two sentences. Do not add facts that are not in it.\n\n${title}`,
  );
  if (!result.ok) return Response.json({ error: result.error }, { status: 503 });
  return Response.json({ text: result.text });
}
