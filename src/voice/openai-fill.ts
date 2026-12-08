import { InvalidVoiceKeyError, MissingVoiceKeyError } from './openai-transcribe';

const ENDPOINT = 'https://api.openai.com/v1/responses';

/** One question of a form, as the model is told it: a scale of whole steps, or free text. */
export type FillQuestion =
  | { type: 'scale'; field: string; label: string; min: number; max: number; minLabel?: string; maxLabel?: string; stepLabels?: string[] }
  | { type: 'text'; field: string; label: string };

/** Field → answer, only for the questions the text answered. */
export type FillAnswers = Record<string, number | string>;

const INSTRUCTIONS = [
  'The person answered a questionnaire in one free text. Sort it into the questions.',
  'Answer a question only from what the text says or clearly implies; otherwise null. Never guess.',
  'A scale answer is one of its whole steps. A text answer keeps the words and language of the text,',
  'only the part about that question.',
].join(' ');

function describe(q: FillQuestion): string {
  if (q.type === 'text') return q.label;
  if (q.stepLabels) return `${q.label}: ${q.stepLabels.map((w, i) => `${q.min + i} ${w}`).join(', ')}`;
  const end = (v: number, word?: string) => (word ? `${v} (${word})` : `${v}`);
  return `${q.label}: from ${end(q.min, q.minLabel)} to ${end(q.max, q.maxLabel)}`;
}

function schemaOf(questions: FillQuestion[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: questions.map((q) => q.field),
    properties: Object.fromEntries(
      questions.map((q) => [q.field, { type: [q.type === 'scale' ? 'integer' : 'string', 'null'], description: describe(q) }])
    ),
  };
}

function keep(q: FillQuestion, v: unknown): v is number | string {
  if (q.type === 'text') return typeof v === 'string' && v.trim() !== '';
  return Number.isInteger(v) && (v as number) >= q.min && (v as number) <= q.max;
}

/**
 * Sorts one free answer into a form's questions with OpenAI's Responses API and a strict JSON
 * schema, keeping nothing on OpenAI. Keys fail as transcription's do: `MissingVoiceKeyError`
 * without a call, `InvalidVoiceKeyError` on 401. An answer that is not a step of its scale, or empty
 * text, is dropped; a request with no answer within `timeoutMs` (two minutes by default) is aborted.
 */
export function createOpenAiFormFiller(deps: {
  getKey: () => Promise<string | null>;
  model: () => Promise<string>;
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  timeoutMs?: number;
}): (text: string, questions: FillQuestion[]) => Promise<FillAnswers> {
  const timeoutMs = deps.timeoutMs ?? 120_000;
  return async (text, questions) => {
    const key = await deps.getKey();
    if (!key) throw new MissingVoiceKeyError();
    const body = JSON.stringify({
      model: await deps.model(),
      instructions: INSTRUCTIONS,
      input: text,
      store: false,
      reasoning: { effort: 'low' },
      text: { format: { type: 'json_schema', name: 'answers', strict: true, schema: schemaOf(questions) } },
    });

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let res: Awaited<ReturnType<typeof deps.fetch>>;
    let reply: { output?: { type?: string; content?: { type?: string; text?: unknown }[] }[]; error?: { message?: unknown } };
    try {
      res = await deps.fetch(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body,
        signal: abort.signal,
      });
      reply = (await res.json().catch(() => ({}))) as typeof reply;
    } catch (e) {
      if (abort.signal.aborted) throw new Error(`OpenAI did not answer in time (${Math.round(timeoutMs / 1000)} s)`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) throw new InvalidVoiceKeyError(`OpenAI 401: ${String(reply.error?.message ?? 'invalid key')}`);
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${String(reply.error?.message ?? 'request failed')}`);

    const json = reply.output
      ?.flatMap((item) => (item.type === 'message' ? (item.content ?? []) : []))
      .find((part) => part.type === 'output_text')?.text;
    let answers: unknown;
    try {
      answers = JSON.parse(String(json));
    } catch {
      throw new Error('OpenAI gave no answers');
    }
    if (typeof answers !== 'object' || answers === null) throw new Error('OpenAI gave no answers');
    const out: FillAnswers = {};
    for (const q of questions) {
      const v = (answers as Record<string, unknown>)[q.field];
      if (keep(q, v)) out[q.field] = typeof v === 'string' ? v.trim() : v;
    }
    return out;
  };
}
