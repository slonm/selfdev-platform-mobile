import { askJson, GROQ, GROQ_MODEL, type JsonServiceDeps, OPENAI, type Service } from './json-service';

/** One class a note can be given, as the model is told it. */
export type ClassifyLabel = {
  tag: string;
  label: string;
  about: string;
  /** Extra values this class needs when it applies, e.g. which channel, which book. */
  payload?: Record<string, { about: string; options?: string[] }>;
};

/** What the model decided about one class, for the person to correct. */
export type LabelVerdict = {
  tag: string;
  picked: boolean;
  /** 0 to 1. Used to decide which boxes start ticked; never trusted as a measurement. */
  confidence: number;
  why: string;
  payload: Record<string, string>;
};

const INSTRUCTIONS = [
  'The person wrote a short note to themselves. Decide, independently for every class, whether the',
  'note belongs to it. A note often belongs to several classes, and a note may belong to none — say',
  'so rather than reaching for the nearest one. Judge only by what the note says, never by what it',
  'might imply about the person. `why` is one short phrase in the language of the note. `confidence`',
  'is 0 to 1 and should be low whenever the note is ambiguous, too short to tell, or could as easily',
  'be another class. Answer with every field of every class, always: a payload field the note does',
  'not mention is an empty string, never a missing key.',
].join(' ');

/**
 * One class as the model is asked for it. Payload fields are plain strings with an empty one
 * meaning "not said": a union with null is rejected often enough by strict validators to lose a
 * whole answer, and "" carries the same meaning.
 */
function labelSchema(label: ClassifyLabel) {
  const properties: Record<string, object> = {
    picked: { type: 'boolean' },
    confidence: { type: 'number' },
    why: { type: 'string' },
  };
  for (const [name, spec] of Object.entries(label.payload ?? {})) {
    properties[name] = {
      type: 'string',
      description: `${spec.about}. Empty string if the note does not say.`,
      ...(spec.options ? { enum: [...spec.options, ''] } : {}),
    };
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
    description: label.about,
  };
}

function schemaOf(labels: ClassifyLabel[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: labels.map((l) => l.tag),
    properties: Object.fromEntries(labels.map((l) => [l.tag, labelSchema(l)])),
  };
}

function payloadOf(label: ClassifyLabel, said: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, spec] of Object.entries(label.payload ?? {})) {
    const value = said[name];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (spec.options && !spec.options.includes(trimmed)) continue;
    out[name] = trimmed;
  }
  return out;
}

function verdictOf(label: ClassifyLabel, answer: unknown): LabelVerdict {
  const said = (typeof answer === 'object' && answer !== null ? answer : {}) as Record<string, unknown>;
  const confidence = typeof said.confidence === 'number' && Number.isFinite(said.confidence)
    ? Math.min(1, Math.max(0, said.confidence))
    : 0;
  return {
    tag: label.tag,
    picked: said.picked === true,
    confidence,
    why: typeof said.why === 'string' ? said.why.trim() : '',
    payload: payloadOf(label, said),
  };
}

/**
 * Labels one note against a list of classes, with a strict JSON schema, keeping nothing on the
 * service. Every class comes back with a verdict whether the model mentioned it or not, so a class
 * it forgot reads as "not picked" instead of disappearing. Keys fail as transcription's do.
 */
export function createOpenAiClassifier(
  deps: JsonServiceDeps & { model: () => Promise<string> }
): (text: string, labels: ClassifyLabel[]) => Promise<LabelVerdict[]> {
  return classifier(OPENAI, deps.model, deps);
}

/** As `createOpenAiClassifier`, through Groq's chat completions with `openai/gpt-oss-120b`. */
export function createGroqClassifier(
  deps: JsonServiceDeps
): (text: string, labels: ClassifyLabel[]) => Promise<LabelVerdict[]> {
  return classifier(GROQ, async () => GROQ_MODEL, deps);
}

function classifier(service: Service, model: () => Promise<string>, deps: JsonServiceDeps) {
  return async (text: string, labels: ClassifyLabel[]): Promise<LabelVerdict[]> => {
    const answers = await askJson(service, deps, {
      model: await model(),
      instructions: INSTRUCTIONS,
      input: text,
      schema: schemaOf(labels),
      schemaName: 'labels',
      // Not strict: a service that validates without forcing (Groq) throws the whole answer away
      // over one payload key the model left out. `verdictOf` reads a partial answer safely, so the
      // schema guides and this file checks.
      strict: false,
    });
    return labels.map((label) => verdictOf(label, answers[label.tag]));
  };
}
