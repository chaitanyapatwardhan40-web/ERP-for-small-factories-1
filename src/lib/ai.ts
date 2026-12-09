/**
 * The language model, when the site has a key (ANTHROPIC_API_KEY). Plain
 * HTTP to the Messages API, no SDK; ANTHROPIC_BASE_URL points it at a
 * stand-in for tests. Every caller has a way to work without it: the model
 * only reads documents and rephrases requests, and its answers become
 * proposals a person confirms.
 */
export type Fetch = typeof fetch;

export class AiError extends Error {
  constructor(
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

/** A current model that reads PDFs and pictures well and fast; ANTHROPIC_MODEL picks another. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

export function aiConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

export function aiModel(): string {
  return process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
}

const base = () => (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");

export type AiBlock =
  | { type: "text"; text: string }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } }
  | { type: "image"; source: { type: "base64"; media_type: "image/jpeg" | "image/png" | "image/gif" | "image/webp"; data: string } };

type Reply = { text: string; model: string };

/** Under the 60 seconds a page's work may take on Vercel, with room to fall back when the model is slow. */
export const AI_TIMEOUT_MS = 50_000;

async function call(body: Record<string, unknown>, fetchFn: Fetch, timeoutMs = AI_TIMEOUT_MS): Promise<Reply> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new AiError("No AI key on this site.");
  let res: Response;
  try {
    res = await fetchFn(`${base()}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new AiError(`The AI service did not answer (${e instanceof Error ? e.message : "no connection"}).`);
  }
  const data = (await res.json().catch(() => ({}))) as { model?: string; content?: { type: string; text?: string }[]; error?: { message?: string } };
  if (!res.ok) throw new AiError(data.error?.message ?? `The AI service answered ${res.status}.`, res.status);
  const text = (data.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("");
  return { text, model: data.model ?? String(body.model) };
}

/** A short text answer. */
export async function aiText(input: { system: string; content: AiBlock[] | string; maxTokens?: number; timeoutMs?: number }, fetchFn: Fetch = fetch): Promise<Reply> {
  return call({ model: aiModel(), max_tokens: input.maxTokens ?? 400, system: input.system, messages: [{ role: "user", content: input.content }] }, fetchFn, input.timeoutMs);
}

/** The first JSON object in a reply, with or without a code fence around it. */
export function jsonIn(text: string): unknown {
  const t = text.replace(/```(?:json)?/g, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) throw new AiError("The AI answer held no JSON.");
  return JSON.parse(t.slice(start, end + 1));
}

/**
 * An answer shaped by a JSON schema (structured outputs). Should the service
 * turn the schema down, the same request goes again asking for the JSON in
 * words, and the reply is parsed.
 */
export async function aiJson<T>(input: { system: string; content: AiBlock[]; schema: Record<string, unknown>; maxTokens?: number; timeoutMs?: number }, fetchFn: Fetch = fetch): Promise<{ data: T; model: string }> {
  const body = {
    model: aiModel(),
    max_tokens: input.maxTokens ?? 4000,
    system: input.system,
    messages: [{ role: "user", content: input.content }],
    output_config: { format: { type: "json_schema", schema: input.schema } },
  };
  let reply: Reply;
  try {
    reply = await call(body, fetchFn, input.timeoutMs);
  } catch (e) {
    if (!(e instanceof AiError && e.status === 400 && /output_config|format|schema/i.test(e.message))) throw e;
    const { output_config: _skip, ...plain } = body;
    void _skip;
    reply = await call({ ...plain, system: `${input.system}\n\nReply with one JSON object only, matching this JSON schema:\n${JSON.stringify(input.schema)}` }, fetchFn, input.timeoutMs);
  }
  return { data: jsonIn(reply.text) as T, model: reply.model };
}

/** Optional text with no value: a JSON schema for "string or null". */
export const nullable = (type: "string" | "number") => ({ anyOf: [{ type }, { type: "null" }] });
