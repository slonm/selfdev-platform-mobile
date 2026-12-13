/** Where a service transcribes, with which model, and how it is told the spoken languages. */
const SERVICES = {
  openai: { name: 'OpenAI', endpoint: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-transcribe', languages: 'all' },
  groq: { name: 'Groq', endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3', languages: 'first' },
} as const;

/** No key for the voice service is saved yet: the person has to enter one before it is called. */
export class MissingVoiceKeyError extends Error {
  constructor() {
    super('No API key for the voice service');
  }
}

/** The voice service refused the saved key (401): the person has to enter another one. */
export class InvalidVoiceKeyError extends MissingVoiceKeyError {
  constructor(message: string) {
    super();
    this.message = message;
  }
}

type Form = { append(name: string, value: unknown): void };

type TranscriberDeps = {
  getKey: () => Promise<string | null>;
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: unknown; signal?: AbortSignal }
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  /** Builds the multipart body; React Native's FormData by default. */
  form?: () => Form;
  /**
   * The file part for a recording's URI. Expo's fetch sends only strings, Blobs and objects with
   * `bytes()` (an expo-file-system `File`); without it the part is React Native's `{ uri, name, type }`.
   */
  fileOf?: (uri: string) => unknown;
  languages?: string[];
  /** Style hint for the transcript; see `VoiceRecording.transcriptionHint`. */
  hint?: string;
  timeoutMs?: number;
};

/**
 * Speech to text through OpenAI's transcription endpoint. The recording is uploaded by its file
 * URI, the way React Native's fetch sends a file; `languages` (ISO 639-1) are the languages spoken.
 * Throws `MissingVoiceKeyError` without calling OpenAI when `getKey` has no key,
 * `InvalidVoiceKeyError` when OpenAI refuses it (401), and OpenAI's own error message with the HTTP
 * status when the request fails otherwise. A request with no answer within `timeoutMs` (two minutes
 * by default) is aborted.
 */
export function createOpenAiTranscriber(deps: TranscriberDeps): (uri: string) => Promise<string> {
  return transcriber(SERVICES.openai, deps);
}

/** As `createOpenAiTranscriber`, through Groq's Whisper (`whisper-large-v3`), told the first spoken language. */
export function createGroqTranscriber(deps: TranscriberDeps): (uri: string) => Promise<string> {
  return transcriber(SERVICES.groq, deps);
}

function transcriber(service: (typeof SERVICES)[keyof typeof SERVICES], deps: TranscriberDeps): (uri: string) => Promise<string> {
  const form = deps.form ?? (() => new FormData() as unknown as Form);
  const timeoutMs = deps.timeoutMs ?? 120_000;
  return async (uri) => {
    const key = await deps.getKey();
    if (!key) throw new MissingVoiceKeyError();
    const body = form();
    body.append('file', deps.fileOf ? deps.fileOf(uri) : { uri, name: uri.slice(uri.lastIndexOf('/') + 1), type: 'audio/m4a' });
    body.append('model', service.model);
    const languages = deps.languages ?? [];
    if (service.languages === 'all') for (const language of languages) body.append('languages[]', language);
    else if (languages[0] !== undefined) body.append('language', languages[0]);
    if (deps.hint) body.append('prompt', deps.hint);

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let res: Awaited<ReturnType<typeof deps.fetch>>;
    let reply: { text?: unknown; error?: { message?: unknown } };
    try {
      res = await deps.fetch(service.endpoint, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body, signal: abort.signal });
      reply = (await res.json().catch(() => ({}))) as typeof reply;
    } catch (e) {
      if (abort.signal.aborted) throw new Error(`${service.name} did not answer in time (${Math.round(timeoutMs / 1000)} s)`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) throw new InvalidVoiceKeyError(`${service.name} 401: ${String(reply.error?.message ?? 'invalid key')}`);
    if (!res.ok) throw new Error(`${service.name} ${res.status}: ${String(reply.error?.message ?? 'request failed')}`);
    return typeof reply.text === 'string' ? reply.text.trim() : '';
  };
}
