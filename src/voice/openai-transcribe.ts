const ENDPOINT = 'https://api.openai.com/v1/audio/transcriptions';
const MODEL = 'gpt-transcribe';

/** No OpenAI key is saved yet: the person has to enter one before a recording can be transcribed. */
export class MissingVoiceKeyError extends Error {
  constructor() {
    super('No OpenAI API key');
  }
}

/** OpenAI refused the saved key (401): the person has to enter another one. */
export class InvalidVoiceKeyError extends MissingVoiceKeyError {
  constructor(message: string) {
    super();
    this.message = message;
  }
}

type Form = { append(name: string, value: unknown): void };

/**
 * Speech to text through OpenAI's transcription endpoint. The recording is uploaded by its file
 * URI, the way React Native's fetch sends a file; `languages` (ISO 639-1) are the languages spoken.
 * Throws `MissingVoiceKeyError` without calling OpenAI when `getKey` has no key,
 * `InvalidVoiceKeyError` when OpenAI refuses it (401), and OpenAI's own error message with the HTTP
 * status when the request fails otherwise. A request with no answer within `timeoutMs` (two minutes
 * by default) is aborted.
 */
export function createOpenAiTranscriber(deps: {
  getKey: () => Promise<string | null>;
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: unknown; signal?: AbortSignal }
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  /** Builds the multipart body; React Native's FormData by default. */
  form?: () => Form;
  languages?: string[];
  timeoutMs?: number;
}): (uri: string) => Promise<string> {
  const form = deps.form ?? (() => new FormData() as unknown as Form);
  const timeoutMs = deps.timeoutMs ?? 120_000;
  return async (uri) => {
    const key = await deps.getKey();
    if (!key) throw new MissingVoiceKeyError();
    const body = form();
    body.append('file', { uri, name: uri.slice(uri.lastIndexOf('/') + 1), type: 'audio/m4a' });
    body.append('model', MODEL);
    for (const language of deps.languages ?? []) body.append('languages[]', language);

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let res: Awaited<ReturnType<typeof deps.fetch>>;
    let reply: { text?: unknown; error?: { message?: unknown } };
    try {
      res = await deps.fetch(ENDPOINT, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body, signal: abort.signal });
      reply = (await res.json().catch(() => ({}))) as typeof reply;
    } catch (e) {
      if (abort.signal.aborted) throw new Error(`OpenAI did not answer in time (${Math.round(timeoutMs / 1000)} s)`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) throw new InvalidVoiceKeyError(`OpenAI 401: ${String(reply.error?.message ?? 'invalid key')}`);
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${String(reply.error?.message ?? 'request failed')}`);
    return typeof reply.text === 'string' ? reply.text.trim() : '';
  };
}
