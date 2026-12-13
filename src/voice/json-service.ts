import { InvalidVoiceKeyError, MissingVoiceKeyError } from './openai-transcribe';

/**
 * One request to a model that must answer with JSON matching a strict schema, and the two services
 * that can take it. Everything app-specific — what is asked, and what the answer means — belongs to
 * the caller; this file only knows how to ask and how to fail.
 */
export type JsonAsk = {
  model: string;
  instructions: string;
  input: string;
  schema: object;
  /** Names the schema in the request; appears in the service's own error messages. */
  schemaName: string;
  /**
   * Whether the service must hold the answer to the schema. Default true, which is right when the
   * service also *forces* the shape. Groq only validates: a key the model left out fails the whole
   * request, so an ask whose schema nests objects sets this false and checks the answer itself.
   */
  strict?: boolean;
};

/** How one service is asked, and where its reply keeps the JSON text. */
export type Service = {
  name: string;
  endpoint: string;
  request: (ask: JsonAsk) => object;
  answerOf: (reply: Record<string, unknown>) => unknown;
};

export type JsonServiceDeps = {
  getKey: () => Promise<string | null>;
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  timeoutMs?: number;
};

type ResponsesReply = { output?: { type?: string; content?: { type?: string; text?: unknown }[] }[] };
type ChatReply = { choices?: { message?: { content?: unknown } }[] };

export const OPENAI: Service = {
  name: 'OpenAI',
  endpoint: 'https://api.openai.com/v1/responses',
  request: ({ model, instructions, input, schema, schemaName, strict = true }) => ({
    model,
    instructions,
    input,
    store: false,
    reasoning: { effort: 'low' },
    text: { format: { type: 'json_schema', name: schemaName, strict, schema } },
  }),
  answerOf: (reply) =>
    (reply as ResponsesReply).output
      ?.flatMap((item) => (item.type === 'message' ? (item.content ?? []) : []))
      .find((part) => part.type === 'output_text')?.text,
};

export const GROQ: Service = {
  name: 'Groq',
  endpoint: 'https://api.groq.com/openai/v1/chat/completions',
  request: ({ model, instructions, input, schema, schemaName, strict = true }) => ({
    model,
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: input },
    ],
    reasoning_effort: 'low',
    response_format: { type: 'json_schema', json_schema: { name: schemaName, strict, schema } },
  }),
  answerOf: (reply) => (reply as ChatReply).choices?.[0]?.message?.content,
};

/** The model Groq's free tier is asked for; the app's own key chooses nothing else. */
export const GROQ_MODEL = 'openai/gpt-oss-120b';

/**
 * Asks one service and returns the object it answered with. Keys fail as transcription's do:
 * `MissingVoiceKeyError` without a call, `InvalidVoiceKeyError` on 401. A request with no answer
 * within `timeoutMs` (two minutes by default) is aborted and says so.
 */
export async function askJson(
  service: Service,
  deps: JsonServiceDeps,
  ask: JsonAsk
): Promise<Record<string, unknown>> {
  const timeoutMs = deps.timeoutMs ?? 120_000;
  const key = await deps.getKey();
  if (!key) throw new MissingVoiceKeyError();
  const body = JSON.stringify(service.request(ask));

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let res: Awaited<ReturnType<JsonServiceDeps['fetch']>>;
  let reply: Record<string, unknown> & { error?: { message?: unknown } };
  try {
    res = await deps.fetch(service.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body,
      signal: abort.signal,
    });
    reply = (await res.json().catch(() => ({}))) as typeof reply;
  } catch (e) {
    if (abort.signal.aborted) {
      throw new Error(`${service.name} did not answer in time (${Math.round(timeoutMs / 1000)} s)`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) {
    throw new InvalidVoiceKeyError(`${service.name} 401: ${String(reply.error?.message ?? 'invalid key')}`);
  }
  if (!res.ok) {
    throw new Error(`${service.name} ${res.status}: ${String(reply.error?.message ?? 'request failed')}`);
  }

  let answer: unknown;
  try {
    answer = JSON.parse(String(service.answerOf(reply)));
  } catch {
    throw new Error(`${service.name} gave no answers`);
  }
  if (typeof answer !== 'object' || answer === null) throw new Error(`${service.name} gave no answers`);
  return answer as Record<string, unknown>;
}
