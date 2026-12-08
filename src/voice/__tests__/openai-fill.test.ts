import { createOpenAiFormFiller, type FillQuestion } from '../openai-fill';
import { InvalidVoiceKeyError, MissingVoiceKeyError } from '../openai-transcribe';

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

const questions: FillQuestion[] = [
  { type: 'scale', field: 'mood', label: 'Mood', min: -3, max: 3, minLabel: 'low', maxLabel: 'high' },
  { type: 'scale', field: 'energy', label: 'Energy', min: 0, max: 2, stepLabels: ['none', 'some', 'lots'] },
  { type: 'text', field: 'note', label: 'What happened' },
];

function setup(reply: unknown, status = 200, key: string | null = 'sk-test') {
  const sent: Sent[] = [];
  const fill = createOpenAiFormFiller({
    getKey: async () => key,
    model: async () => 'gpt-6.2-sol',
    fetch: async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: status < 300, status, json: async () => reply };
    },
  });
  return { fill, sent };
}

const answered = (answers: Record<string, unknown>) => ({
  status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(answers) }] }],
});

describe('sorting one free answer into a form', () => {
  it('asks OpenAI for an answer per question, null where the text says nothing', async () => {
    const { fill, sent } = setup(answered({ mood: 1, energy: null, note: null }));

    await fill('Felt fine today.', questions);

    expect(sent[0]!.url).toBe('https://api.openai.com/v1/responses');
    expect(sent[0]!.headers).toMatchObject({ Authorization: 'Bearer sk-test' });
    expect(sent[0]!.body).toMatchObject({ model: 'gpt-6.2-sol', store: false, input: 'Felt fine today.' });
    expect(sent[0]!.body.text).toEqual({
      format: {
        type: 'json_schema',
        name: 'answers',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['mood', 'energy', 'note'],
          properties: {
            mood: { type: ['integer', 'null'], description: 'Mood: from -3 (low) to 3 (high)' },
            energy: { type: ['integer', 'null'], description: 'Energy: 0 none, 1 some, 2 lots' },
            note: { type: ['string', 'null'], description: 'What happened' },
          },
        },
      },
    });
  });

  it('asks for little reasoning, as sorting is not hard', async () => {
    const { fill, sent } = setup(answered({}));

    await fill('…', questions);

    expect(sent[0]!.body.reasoning).toEqual({ effort: 'low' });
  });

  it('reads the answers after the reasoning item that comes first', async () => {
    const reply = answered({ mood: 2, energy: null, note: null });
    const { fill } = setup({ ...reply, output: [{ type: 'reasoning', summary: [] }, ...reply.output] });

    expect(await fill('…', questions)).toEqual({ mood: 2 });
  });

  it('returns the answers the text gave', async () => {
    const { fill } = setup(answered({ mood: -2, energy: 2, note: 'argued at work' }));

    expect(await fill('…', questions)).toEqual({ mood: -2, energy: 2, note: 'argued at work' });
  });

  it('drops nulls, empty text, and scale values that are not a step of the scale', async () => {
    const { fill } = setup(answered({ mood: 7, energy: 1.5, note: '  ' }));

    expect(await fill('…', questions)).toEqual({});
  });

  it('asks for a key before calling OpenAI, and again when OpenAI refuses it', async () => {
    const none = setup(answered({}), 200, null);
    await expect(none.fill('…', questions)).rejects.toBeInstanceOf(MissingVoiceKeyError);
    expect(none.sent).toEqual([]);

    await expect(setup({ error: { message: 'Incorrect API key' } }, 401).fill('…', questions)).rejects.toBeInstanceOf(InvalidVoiceKeyError);
  });

  it("reports OpenAI's error, and an answer that is not the asked JSON", async () => {
    await expect(setup({ error: { message: 'Rate limit' } }, 429).fill('…', questions)).rejects.toThrow('OpenAI 429: Rate limit');
    await expect(setup({ status: 'completed', output: [] }).fill('…', questions)).rejects.toThrow('OpenAI gave no answers');
    const refused = { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }] };
    await expect(setup(refused).fill('…', questions)).rejects.toThrow('OpenAI gave no answers');
  });
});
