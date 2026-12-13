import { createGroqTranscriber, createOpenAiTranscriber, noSpeech, InvalidVoiceKeyError, MissingVoiceKeyError } from '../openai-transcribe';

type Sent = { url: string; method: string; headers: Record<string, string>; parts: [string, unknown][] };

function setup(opts: { key?: string | null; status?: number; reply?: unknown; languages?: string[]; hint?: string } = {}) {
  const sent: Sent[] = [];
  const transcribe = createOpenAiTranscriber({
    getKey: async () => (opts.key === undefined ? 'sk-test' : opts.key),
    languages: opts.languages,
    hint: opts.hint,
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

  it('passes the style hint on as the prompt, which is how punctuation is asked for', async () => {
    const { sent, transcribe } = setup({ hint: 'Сегодня гулял. Было хорошо.' });

    await transcribe('file:///a.m4a');

    expect(sent[0]!.parts).toContainEqual(['prompt', 'Сегодня гулял. Было хорошо.']);
  });

  it('sends no prompt when the app gives no hint, rather than an empty one', async () => {
    const { sent, transcribe } = setup();

    await transcribe('file:///a.m4a');

    expect(sent[0]!.parts.map(([name]) => name)).not.toContain('prompt');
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

describe('createGroqTranscriber', () => {
  function groq(opts: { status?: number; reply?: unknown; languages?: string[]; hint?: string } = {}) {
    const sent: Sent[] = [];
    const transcribe = createGroqTranscriber({
      getKey: async () => 'gsk-test',
      languages: opts.languages,
      hint: opts.hint,
      form: () => {
        const parts: [string, unknown][] = [];
        return { parts, append: (name: string, value: unknown) => void parts.push([name, value]) };
      },
      fetch: async (url, init) => {
        sent.push({ url, method: init.method, headers: init.headers, parts: (init.body as unknown as { parts: [string, unknown][] }).parts });
        const status = opts.status ?? 200;
        return { ok: status < 300, status, json: async () => opts.reply ?? { text: ' Гулял. ' } };
      },
    });
    return { sent, transcribe };
  }

  it("sends the recording to Groq's Whisper with the key, naming the first spoken language", async () => {
    const { sent, transcribe } = groq({ languages: ['ru', 'uk'] });

    expect(await transcribe('file:///data/audio/1.m4a')).toBe('Гулял.');
    expect(sent[0]).toMatchObject({ url: 'https://api.groq.com/openai/v1/audio/transcriptions', headers: { Authorization: 'Bearer gsk-test' } });
    expect(sent[0]!.parts).toEqual([
      ['file', { uri: 'file:///data/audio/1.m4a', name: '1.m4a', type: 'audio/m4a' }],
      ['model', 'whisper-large-v3'],
      ['language', 'ru'],
      // Asked for so the segments say whether there was speech at all; Whisper writes words over silence.
      ['response_format', 'verbose_json'],
    ]);
  });

  it('names Groq in its errors, and asks for a new key when Groq refuses it', async () => {
    await expect(groq({ status: 401, reply: { error: { message: 'Invalid API Key' } } }).transcribe('file:///a.m4a')).rejects.toEqual(
      new InvalidVoiceKeyError('Groq 401: Invalid API Key')
    );
    await expect(groq({ status: 429, reply: { error: { message: 'Rate limit reached' } } }).transcribe('file:///a.m4a')).rejects.toThrow(
      'Groq 429: Rate limit reached'
    );
  });
});

describe('the uploaded file', () => {
  it("sends the app's own file object for the recording when the app gives one", async () => {
    const parts: [string, unknown][] = [];
    const file = { uri: 'file:///a/1.m4a', bytes: async () => new Uint8Array([1]) };
    const transcribe = createGroqTranscriber({
      getKey: async () => 'gsk',
      fileOf: (uri) => (uri === file.uri ? file : null),
      form: () => ({ append: (name: string, value: unknown) => void parts.push([name, value]) }),
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ text: 'ok' }) }),
    });

    await transcribe('file:///a/1.m4a');

    expect(parts[0]).toEqual(['file', file]);
  });
});

describe('the style hint through Groq', () => {
  it('reaches Whisper as the prompt', async () => {
    const sent: Sent[] = [];
    const transcribe = createGroqTranscriber({
      getKey: async () => 'gsk-test',
      hint: 'Сегодня гулял. Было хорошо.',
      form: () => {
        const parts: [string, unknown][] = [];
        return { parts, append: (name: string, value: unknown) => void parts.push([name, value]) };
      },
      fetch: async (url, init) => {
        sent.push({ url, method: init.method, headers: init.headers, parts: (init.body as unknown as { parts: [string, unknown][] }).parts });
        return { ok: true, status: 200, json: async () => ({ text: 'Гулял.' }) };
      },
    });

    await transcribe('file:///a.m4a');

    expect(sent[0]!.parts).toContainEqual(['prompt', 'Сегодня гулял. Было хорошо.']);
  });
});

describe('silence, which Whisper writes words over', () => {
  it('is nothing said when every segment says there was no speech', () => {
    expect(noSpeech({ segments: [{ no_speech_prob: 0.98 }, { no_speech_prob: 0.91 }] })).toBe(true);
  });

  it('is not silence when one segment heard something', () => {
    expect(noSpeech({ segments: [{ no_speech_prob: 0.98 }, { no_speech_prob: 0.02 }] })).toBe(false);
  });

  it('is not silence when the service said nothing about it', () => {
    expect(noSpeech({})).toBe(false);
  });

  it('comes back empty rather than as the line Whisper invented', async () => {
    const sent: Sent[] = [];
    const transcribe = createGroqTranscriber({
      getKey: async () => 'gsk-test',
      form: () => {
        const parts: [string, unknown][] = [];
        return { parts, append: (name: string, value: unknown) => void parts.push([name, value]) };
      },
      fetch: async (url, init) => {
        sent.push({ url, method: init.method, headers: init.headers, parts: (init.body as unknown as { parts: [string, unknown][] }).parts });
        return {
          ok: true,
          status: 200,
          json: async () => ({ text: 'Продолжение следует...', segments: [{ no_speech_prob: 0.97 }] }),
        };
      },
    });

    expect(await transcribe('file:///a.m4a')).toBe('');
    expect(sent[0]!.parts).toContainEqual(['response_format', 'verbose_json']);
  });

  it('keeps the words when the segments heard speech', async () => {
    const transcribe = createGroqTranscriber({
      getKey: async () => 'gsk-test',
      form: () => {
        const parts: [string, unknown][] = [];
        return { parts, append: (name: string, value: unknown) => void parts.push([name, value]) };
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ text: 'Гулял в парке.', segments: [{ no_speech_prob: 0.01 }] }),
      }),
    });

    expect(await transcribe('file:///a.m4a')).toBe('Гулял в парке.');
  });
});
