import { askJson, GROQ, GROQ_MODEL, type JsonServiceDeps, OPENAI, type Service } from './json-service';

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
  'Whatever the text says that answers no question goes, in its own words, into a comment or notes',
  'question if the form has one.',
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
      questions.map((q) => [
        q.field,
        { anyOf: [{ type: q.type === 'scale' ? 'integer' : 'string' }, { type: 'null' }], description: describe(q) },
      ])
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
export function createOpenAiFormFiller(
  deps: JsonServiceDeps & { model: () => Promise<string> }
): (text: string, questions: FillQuestion[]) => Promise<FillAnswers> {
  return filler(OPENAI, deps.model, deps);
}

/** As `createOpenAiFormFiller`, through Groq's chat completions with `openai/gpt-oss-120b`. */
export function createGroqFormFiller(deps: JsonServiceDeps): (text: string, questions: FillQuestion[]) => Promise<FillAnswers> {
  return filler(GROQ, async () => GROQ_MODEL, deps);
}

function filler(service: Service, model: () => Promise<string>, deps: JsonServiceDeps) {
  return async (text: string, questions: FillQuestion[]): Promise<FillAnswers> => {
    const answers = await askJson(service, deps, {
      model: await model(),
      instructions: INSTRUCTIONS,
      input: text,
      schema: schemaOf(questions),
      schemaName: 'answers',
    });
    const out: FillAnswers = {};
    for (const q of questions) {
      const v = answers[q.field];
      if (keep(q, v)) out[q.field] = typeof v === 'string' ? v.trim() : v;
    }
    return out;
  };
}
