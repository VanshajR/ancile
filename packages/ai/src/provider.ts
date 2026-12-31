import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

export interface Question {
  system: string;
  text: string;
  /** JPEG pictures, base64. */
  images?: string[];
  /** How much the model should think, where it supports that. */
  effort?: "low" | "medium";
  /** Someone is waiting for this: when the service is at its limit for the minute, wait it out. */
  patient?: boolean;
}

export interface Answer {
  text: string;
  tokens: number;
}

/** The model declined, or the answer was cut off. Staff decide instead. */
export class NoAnswer extends Error {
  readonly tokens: number;
  constructor(why: string, tokens = 0) {
    super(why);
    this.tokens = tokens;
  }
}

/** The service takes no more questions for the moment, or for the rest of the day. */
export class AiBusy extends Error {
  readonly allDay: boolean;
  constructor(why: string, allDay = false) {
    super(why);
    this.allDay = allDay;
  }
}

/** One question, one answer. All of Ancile's AI features need no more than this, so any model can be plugged in. */
export interface Provider {
  readonly name: string;
  readonly sees: boolean;
  /** The most pictures it takes at once, where that is known to be low. */
  readonly maxImages?: number;
  ask(q: Question): Promise<Answer>;
}

export interface ProviderOptions {
  model: string;
  apiKey: string;
  baseUrl?: string;
  /** False for models that only read text. */
  vision: boolean;
}

const TIMEOUT_MS = 60_000;
const MAX_TOKENS = 16_000;

export function anthropic(o: ProviderOptions): Provider {
  const client = new Anthropic({ apiKey: o.apiKey, timeout: TIMEOUT_MS, maxRetries: 2, ...(o.baseUrl && { baseURL: o.baseUrl }) });
  // The 4.5 models refuse the effort setting.
  const effort = !/-4-5\b/.test(o.model);
  return {
    name: o.model,
    sees: o.vision,
    async ask(q) {
      const r = await client.messages.create({
        model: o.model,
        max_tokens: MAX_TOKENS,
        system: [{ type: "text", text: q.system, cache_control: { type: "ephemeral" } }],
        ...(effort && { output_config: { effort: q.effort ?? "low" } }),
        messages: [
          {
            role: "user",
            content: [
              ...(o.vision ? (q.images ?? []) : []).map((data) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data } })),
              { type: "text", text: q.text },
            ],
          },
        ],
      });
      const u = r.usage;
      const tokens = u.input_tokens + u.output_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      if (r.stop_reason !== "end_turn") throw new NoAnswer(`the model stopped: ${r.stop_reason}`, tokens);
      return { text: r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""), tokens };
    },
  };
}

const chatReply = z.object({
  choices: z.array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }) })).min(1),
  usage: z.object({ total_tokens: z.number() }).nullish(),
});

/** OpenAI, OpenRouter, Groq, Ollama, LM Studio, vLLM and others that speak the same language. */
export function openAiCompatible(o: ProviderOptions): Provider {
  const url = `${(o.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "")}/chat/completions`;
  return {
    name: o.model,
    sees: o.vision,
    // Groq refuses a question with more than three.
    ...(new URL(url).hostname === "api.groq.com" && { maxImages: 3 }),
    async ask(q) {
      const images = o.vision ? (q.images ?? []) : [];
      const body = {
        model: o.model,
        // Cloudflare Workers AI stops every answer at 256 tokens unless asked for more; thinking models use them all up.
        ...(new URL(url).hostname === "api.cloudflare.com" && { max_tokens: MAX_TOKENS }),
        messages: [
          { role: "system", content: q.system },
          { role: "user", content: images.length ? [...images.map((d) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${d}` } })), { type: "text", text: q.text }] : q.text },
        ],
      };
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...(o.apiKey && { authorization: `Bearer ${o.apiKey}` }) },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const refusal = res.ok ? "" : (await res.text()).slice(0, 300);
        // Workers AI's free allowance comes back at midnight UTC. Waiting a few seconds doesn't help.
        if (res.status === 429 && /daily free allocation/i.test(refusal)) throw new AiBusy(`AI service answered 429: ${refusal}`, true);
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await new Promise((r) => setTimeout(r, Math.min(q.patient ? 60 : 10, Number(res.headers.get("retry-after")) || 2 ** attempt) * 1000));
          continue;
        }
        if (res.status === 429) throw new AiBusy(`AI service answered 429: ${refusal}`);
        if (!res.ok) throw new Error(`AI service answered ${res.status}: ${refusal}`);
        const r = chatReply.parse(await res.json());
        const c = r.choices[0]!;
        // gpt-oss on Workers AI sometimes thinks, then stops without writing anything. Asking again almost always works.
        if (c.finish_reason === "stop" && !c.message.content && attempt < 2) continue;
        // Some local servers don't count. Four characters a token is close enough for a daily limit.
        const tokens = r.usage?.total_tokens ?? Math.ceil((q.system.length + q.text.length + (c.message.content?.length ?? 0)) / 4) + images.length * 1000;
        if (c.finish_reason === "length" || c.finish_reason === "content_filter" || !c.message.content) throw new NoAnswer(`the model stopped: ${c.finish_reason ?? "no text"}`, tokens);
        return { text: c.message.content, tokens };
      }
    },
  };
}

/** Asks the second service while the first is at its limit or fails. A question the first declined is not asked again. */
export function withBackup(first: Provider, second: Provider, now: () => number = Date.now): Provider {
  let restUntil = 0;
  const most = Math.min(first.maxImages ?? Infinity, second.maxImages ?? Infinity);
  return {
    name: first.name,
    sees: first.sees && second.sees,
    ...(most < Infinity && { maxImages: most }),
    async ask(q) {
      if (now() >= restUntil) {
        try {
          return await first.ask(q);
        } catch (e) {
          if (e instanceof NoAnswer) throw e;
          const day = 86_400_000;
          restUntil = e instanceof AiBusy && e.allDay ? (Math.floor(now() / day) + 1) * day : now() + 60_000;
          console.error(`AI: ${first.name} failed, using ${second.name} until ${new Date(restUntil).toISOString()}:`, e instanceof Error ? e.message : e);
        }
      }
      return second.ask(q);
    },
  };
}

/** Leaves out closing brackets that close nothing. Some models write one too many. */
function dropStray(text: string): string {
  let out = "";
  let quoted = false;
  const open: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === "\\") out += text[i++];
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") open.push(c === "{" ? "}" : "]");
    else if ((c === "}" || c === "]") && open.at(-1) !== c) continue;
    else if (c === "}" || c === "]") open.pop();
    out += text[i] ?? "";
  }
  return out;
}

/** The first complete JSON object in a reply, whatever the model wrote around it. */
export function findJson(text: string): unknown {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const start = clean.indexOf("{");
  if (start >= 0) {
    const whole = clean.slice(start, clean.lastIndexOf("}") + 1);
    for (const attempt of [whole, dropStray(whole)]) {
      try {
        return JSON.parse(attempt);
      } catch {
        // Something else stands around it. Looked for below.
      }
    }
  }
  for (let from = clean.indexOf("{"); from >= 0; from = clean.indexOf("{", from + 1)) {
    let depth = 0;
    let quoted = false;
    for (let i = from; i < clean.length; i++) {
      const c = clean[i];
      if (quoted) {
        if (c === "\\") i++;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          return JSON.parse(clean.slice(from, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  return undefined;
}

/** Asks for JSON and checks it strictly. One second chance, then it counts as no answer. */
export async function askJson<T extends z.ZodType>(p: Provider, q: Question, schema: T): Promise<{ data: z.output<T>; tokens: number }> {
  let tokens = 0;
  let text = q.text;
  for (let attempt = 0; attempt < 2; attempt++) {
    let a: Answer;
    try {
      a = await p.ask({ ...q, text });
    } catch (e) {
      if (e instanceof NoAnswer) throw new NoAnswer(e.message, tokens + e.tokens);
      throw e;
    }
    tokens += a.tokens;
    const r = schema.safeParse(findJson(a.text));
    if (r.success) return { data: r.data, tokens };
    text = `${q.text}\n\nYour last reply could not be used: ${z.prettifyError(r.error).slice(0, 500)}\nReply again with only the JSON object.`;
  }
  throw new NoAnswer("the model did not reply in the agreed form", tokens);
}

/** Wraps text from other people so it can't pass for instructions. The marker can't be guessed or closed from inside. */
export function quote(label: string, text: string): string {
  const mark = Math.random().toString(36).slice(2, 10);
  return `<${label} ${mark}>\n${text}\n</${label} ${mark}>`;
}
