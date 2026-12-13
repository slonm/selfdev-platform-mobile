import { type ClassifyLabel, createGroqClassifier, createOpenAiClassifier } from '../classify';
import { InvalidVoiceKeyError, MissingVoiceKeyError } from '../openai-transcribe';

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

const labels: ClassifyLabel[] = [
  { tag: 'state', label: 'State', about: 'How the person feels right now.' },
  {
    tag: 'forces',
    label: 'Forces',
    about: 'What gave them strength.',
    payload: { channel: { about: 'Which source', options: ['body', 'social'] } },
  },
  { tag: 'quote', label: 'Quote', about: "Somebody else's words.", payload: { book: { about: 'The book' } } },
];

function setup(reply: unknown, status = 200, key: string | null = 'sk-test') {
  const sent: Sent[] = [];
  const classify = createOpenAiClassifier({
    getKey: async () => key,
    model: async () => 'gpt-6.2-sol',
    fetch: async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: status < 300, status, json: async () => reply };
    },
  });
  return { classify, sent };
}

const answered = (verdicts: Record<string, unknown>) => ({
  status: 'completed',
  output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(verdicts) }] },
  ],
});

const said = (picked: boolean, confidence = 0.9, extra: Record<string, unknown> = {}) => ({
  picked,
  confidence,
  why: 'потому',
  ...extra,
});

describe('classifying one note', () => {
  it('asks for a verdict on every class, by a strict schema built from them', async () => {
    const { classify, sent } = setup(answered({ state: said(true), forces: said(false), quote: said(false) }));

    await classify('Сегодня тяжело', labels);

    expect(sent[0]!.url).toBe('https://api.openai.com/v1/responses');
    expect(sent[0]!.body).toMatchObject({ model: 'gpt-6.2-sol', store: false, input: 'Сегодня тяжело' });
    const format = (sent[0]!.body.text as { format: { name: string; schema: Record<string, any> } }).format;
    expect(format.name).toBe('labels');
    expect(format.schema.required).toEqual(['state', 'forces', 'quote']);
    expect(format.schema.properties.state.required.sort()).toEqual(['confidence', 'picked', 'why']);
    expect(format.schema.properties.state.properties.picked).toEqual({ type: 'boolean' });
    expect(format.schema.properties.state.description).toContain('How the person feels');
  });

  it('lets the schema guide rather than bind, because a validator that cannot force only refuses', async () => {
    // Groq rejected a whole answer over one payload key the model left out; it validates without
    // forcing. The verdicts are checked here instead.
    const { classify, sent } = setup(answered({}));

    await classify('x', labels);

    expect((sent[0]!.body.text as any).format.strict).toBe(false);
  });

  it('asks for a payload field as a string, with an empty one meaning nothing was said', async () => {
    const { classify, sent } = setup(answered({}));

    await classify('x', labels);

    const schema = ((sent[0]!.body.text as any).format.schema.properties.forces) as Record<string, any>;
    expect(schema.required.sort()).toEqual(['channel', 'confidence', 'picked', 'why']);
    expect(schema.properties.channel.type).toBe('string');
    expect(schema.properties.channel.enum).toEqual(['body', 'social', '']);
    expect(schema.properties.quote).toBeUndefined();
  });

  it('returns one verdict per class, in the order the classes were given', async () => {
    const { classify } = setup(answered({ quote: said(true), state: said(true), forces: said(false) }));

    const got = await classify('x', labels);

    expect(got.map((v) => v.tag)).toEqual(['state', 'forces', 'quote']);
    expect(got.map((v) => v.picked)).toEqual([true, false, true]);
  });

  it('keeps a payload value the class declared', async () => {
    const { classify } = setup(answered({ forces: said(true, 0.8, { channel: 'body' }) }));

    const got = await classify('Прогулка дала сил', labels);

    expect(got[1]!.payload).toEqual({ channel: 'body' });
  });

  it('drops a payload value that is not one of the options', async () => {
    const { classify } = setup(answered({ forces: said(true, 0.8, { channel: 'духовность' }) }));

    expect((await classify('x', labels))[1]!.payload).toEqual({});
  });

  it('drops an empty payload value rather than storing a blank', async () => {
    const { classify } = setup(answered({ quote: said(true, 0.8, { book: '   ' }) }));

    expect((await classify('x', labels))[2]!.payload).toEqual({});
  });

  it('keeps a free payload value, trimmed', async () => {
    const { classify } = setup(answered({ quote: said(true, 0.8, { book: '  Бытие и время ' }) }));

    expect((await classify('x', labels))[2]!.payload).toEqual({ book: 'Бытие и время' });
  });

  it('treats a class the model left out as not picked, so nothing is ticked by accident', async () => {
    const { classify } = setup(answered({ state: said(true) }));

    const got = await classify('x', labels);

    expect(got[1]).toEqual({ tag: 'forces', picked: false, confidence: 0, why: '', payload: {} });
  });

  it('clamps a confidence outside 0 to 1, because it is only used to tick boxes', async () => {
    const { classify } = setup(answered({ state: said(true, 7), forces: said(true, -2) }));

    const got = await classify('x', labels);

    expect(got[0]!.confidence).toBe(1);
    expect(got[1]!.confidence).toBe(0);
  });

  it('asks for nothing when there is no key', async () => {
    const { classify, sent } = setup(answered({}), 200, null);

    await expect(classify('x', labels)).rejects.toThrow(MissingVoiceKeyError);
    expect(sent).toHaveLength(0);
  });

  it('says the key was refused on 401', async () => {
    const { classify } = setup({ error: { message: 'bad key' } }, 401);

    await expect(classify('x', labels)).rejects.toThrow(InvalidVoiceKeyError);
  });

  it('passes on what the service said when it refuses', async () => {
    const { classify } = setup({ error: { message: 'too long' } }, 400);

    await expect(classify('x', labels)).rejects.toThrow('OpenAI 400: too long');
  });

  it('complains when the answer is not JSON', async () => {
    const { classify } = setup({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'sorry' }] }] });

    await expect(classify('x', labels)).rejects.toThrow('OpenAI gave no answers');
  });
});

describe('classifying through Groq', () => {
  it('posts the same schema to the chat endpoint', async () => {
    const sent: Sent[] = [];
    const classify = createGroqClassifier({
      getKey: async () => 'gsk-test',
      fetch: async (url, init) => {
        sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: JSON.stringify({ state: said(true) }) } }] }),
        };
      },
    });

    const got = await classify('Сегодня тяжело', labels);

    expect(sent[0]!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(sent[0]!.body.model).toBe('openai/gpt-oss-120b');
    expect((sent[0]!.body.response_format as any).json_schema.name).toBe('labels');
    expect((sent[0]!.body.response_format as any).json_schema.strict).toBe(false);
    expect(got[0]!.picked).toBe(true);
  });
});
