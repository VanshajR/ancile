import { z } from "zod";

const reply = z.object({ results: z.array(z.object({ flagged: z.boolean(), categories: z.record(z.string(), z.boolean()) })).min(1) });

/** OpenAI's free moderation check. Returns the names of the categories it flags. A hint for the judge, never a verdict. */
export async function moderationFlags(apiKey: string, text: string, images: string[] = []): Promise<string[]> {
  // One picture per request is all the endpoint takes.
  const inputs = [...(text ? [[{ type: "text", text: text.slice(0, 4000) }]] : []), ...images.slice(0, 4).map((d) => [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${d}` } }])];
  const found = await Promise.all(
    inputs.map(async (input) => {
      const res = await fetch("https://api.openai.com/v1/moderations", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: "omni-moderation-latest", input }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`moderation check answered ${res.status}`);
      return reply.parse(await res.json()).results.flatMap((r) => (r.flagged ? Object.entries(r.categories).filter(([, on]) => on).map(([k]) => k) : []));
    }),
  );
  return [...new Set(found.flat())];
}
