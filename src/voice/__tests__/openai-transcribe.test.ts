import { createOpenAiTranscriber, InvalidVoiceKeyError, MissingVoiceKeyError } from '../openai-transcribe';

type Sent = { url: string; method: string; headers: Record<string, string>; parts: [string, unknown][] };

function setup(opts: { key?: string | null; status?: number; reply?: unknown; languages?: string[] } = {}) {
  const sent: Sent[] = [];
  const transcribe = createOpenAiTranscriber({
    getKey: async () => (opts.key === undefined ? 'sk-test' : opts.key),
    languages: opts.languages,
    form: () => {
      const parts: [string, unknown][] = [];
      return { parts, append: (name: string, value: unknown) => void parts.push([name, value]) };
    },
    fetch: async (url, init) => {
      sent.push({ url, method: init.method, headers: init.headers, parts: (init.body as unknown as { parts: [string, unknown][] }).parts });
      const status = opts.status ?? 200;
      const reply = opts.reply ?? { text: '  Сегодня гулял в парке.  ' };
      return { ok: status < 300, status, json: async () => reply };
    },
  });
  return { sent, transcribe };
}

describe('createOpenAiTranscriber', () => {
  it('sends the recording to the OpenAI transcription endpoint with the key and returns the trimmed text', async () => {
    const { sent, transcribe } = setup();

    const text = await transcribe('file:///data/audio/1.m4a');

    expect(text).toBe('Сегодня гулял в парке.');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: 'https://api.openai.com/v1/audio/transcriptions',
      method: 'POST',
      headers: { Authorization: 'Bearer sk-test' },
    });
  });

  it('uploads the file by its URI, as React Native sends a file, with the recommended model', () => {
    const { sent, transcribe } = setup();

    return transcribe('file:///data/audio/1.m4a').then(() => {
      expect(sent[0]!.parts).toEqual(
        expect.arrayContaining([
          ['file', { uri: 'file:///data/audio/1.m4a', name: '1.m4a', type: 'audio/m4a' }],
          ['model', 'gpt-transcribe'],
        ])
      );
    });
  });

  it('names the spoken languages when the app gives them, one part per language', async () => {
    const { sent, transcribe } = setup({ languages: ['ru', 'uk'] });

    await transcribe('file:///a.m4a');

    expect(sent[0]!.parts.filter(([name]) => name === 'languages[]')).toEqual([
      ['languages[]', 'ru'],
      ['languages[]', 'uk'],
    ]);
  });

  it('asks for a key instead of calling OpenAI when none is saved', async () => {
    const { sent, transcribe } = setup({ key: null });

    await expect(transcribe('file:///a.m4a')).rejects.toBeInstanceOf(MissingVoiceKeyError);
    expect(sent).toEqual([]);
  });

  it("reports OpenAI's own error message with the status", async () => {
    const { transcribe } = setup({ status: 401, reply: { error: { message: 'Incorrect API key provided' } } });

    await expect(transcribe('file:///a.m4a')).rejects.toThrow('OpenAI 401: Incorrect API key provided');
  });

  it('asks for the key again when OpenAI refuses the saved one', async () => {
    const { transcribe } = setup({ status: 401, reply: { error: { message: 'Incorrect API key provided' } } });

    const failure = transcribe('file:///a.m4a');

    await expect(failure).rejects.toBeInstanceOf(InvalidVoiceKeyError);
    await expect(failure).rejects.toBeInstanceOf(MissingVoiceKeyError);
  });

  it('gives up on a request that gets no answer in time, so the form is not stuck transcribing', async () => {
    let signal: AbortSignal | undefined;
    const transcribe = createOpenAiTranscriber({
      getKey: async () => 'sk-test',
      form: () => ({ append: () => {} }),
      timeoutMs: 20,
      fetch: (_url, init) => {
        signal = init.signal;
        return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('Aborted'))));
      },
    });

    await expect(transcribe('file:///a.m4a')).rejects.toThrow('OpenAI did not answer in time');
    expect(signal?.aborted).toBe(true);
  });
});
