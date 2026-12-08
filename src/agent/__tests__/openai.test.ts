import { createOpenAiProvider } from '../openai';
import type { CompletionRequest } from '../provider';

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function setup(reply: unknown, status = 200) {
  const sent: Sent[] = [];
  const provider = createOpenAiProvider({
    apiKey: 'sk-test',
    model: 'gpt-6.2-sol',
    fetch: async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: status < 300, status, json: async () => reply };
    },
  });
  return { provider, sent };
}

const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_layer', arguments: '{"path":"screens"}' };
const said = (text: string) => ({ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] });

const request: CompletionRequest = {
  system: 'You edit layers.',
  tools: [{ name: 'read_layer', description: 'read', inputSchema: { type: 'object', properties: {} } }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'add a field' }] },
    { role: 'assistant', content: [{ type: 'tool_call', id: 'call_1', name: 'read_layer', input: {} }], raw: [reasoning, call] },
    { role: 'user', content: [{ type: 'tool_result', callId: 'call_1', content: 'bad path', isError: true }] },
  ],
};

describe('OpenAI provider', () => {
  it('asks the Responses API with the key, the model, the system prompt and the tools, keeping nothing on OpenAI', async () => {
    const { provider, sent } = setup({ status: 'completed', output: [said('ok')] });

    await provider.complete(request);

    expect(sent[0]!.url).toBe('https://api.openai.com/v1/responses');
    expect(sent[0]!.headers).toMatchObject({ Authorization: 'Bearer sk-test', 'Content-Type': 'application/json' });
    expect(sent[0]!.body).toMatchObject({
      model: 'gpt-6.2-sol',
      instructions: 'You edit layers.',
      store: false,
      include: ['reasoning.encrypted_content'],
      tools: [{ type: 'function', name: 'read_layer', description: 'read', parameters: { type: 'object', properties: {} }, strict: false }],
    });
  });

  it('leaves room for reasoning and a whole layer written as tool input', async () => {
    const { provider, sent } = setup({ status: 'completed', output: [said('ok')] });

    await provider.complete(request);

    expect(sent[0]!.body.max_output_tokens).toBe(64000);
  });

  it('gives a tool empty input for empty arguments, and text that is not JSON as it is', async () => {
    const { provider } = setup({
      status: 'completed',
      output: [
        { ...call, call_id: 'a', arguments: '' },
        { ...call, call_id: 'b', arguments: '{"path":' },
      ],
    });

    const { message } = await provider.complete(request);

    expect(message.content.map((b) => (b.type === 'tool_call' ? b.input : null))).toEqual([{}, '{"path":']);
  });

  it("resends the model's own items of a past turn, and tool results as function call outputs", async () => {
    const { provider, sent } = setup({ status: 'completed', output: [said('ok')] });

    await provider.complete(request);

    expect(sent[0]!.body.input).toEqual([
      { role: 'user', content: [{ type: 'input_text', text: 'add a field' }] },
      reasoning,
      call,
      { type: 'function_call_output', call_id: 'call_1', output: 'Error: bad path' },
    ]);
  });

  it('writes a past turn it did not produce in the API shape', async () => {
    const { provider, sent } = setup({ status: 'completed', output: [said('ok')] });

    await provider.complete({
      ...request,
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'hi' }, { type: 'tool_call', id: 'c', name: 'n', input: { a: 1 } }] }],
    });

    expect(sent[0]!.body.input).toEqual([
      { role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] },
      { type: 'function_call', call_id: 'c', name: 'n', arguments: '{"a":1}' },
    ]);
  });

  it('returns text and tool calls with their parsed input, keeping the output to resend', async () => {
    const output = [reasoning, said('Reading.'), call];
    const { provider } = setup({ status: 'completed', output });

    const { message, stop } = await provider.complete(request);

    expect(stop).toBe('tool_calls');
    expect(message.content).toEqual([
      { type: 'text', text: 'Reading.' },
      { type: 'tool_call', id: 'call_1', name: 'read_layer', input: { path: 'screens' } },
    ]);
    expect(message.raw).toEqual(output);
  });

  it('ends a turn without tool calls', async () => {
    const { provider } = setup({ status: 'completed', output: [said('Done.')] });

    expect((await provider.complete(request)).stop).toBe('end');
  });

  it('reports a cut-off answer and a filtered or refused one', async () => {
    const cut = await setup({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }).provider.complete(request);
    const filtered = await setup({ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] }).provider.complete(request);
    const refused = await setup({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] }],
    }).provider.complete(request);

    expect(cut.stop).toBe('max_tokens');
    expect(filtered.stop).toBe('refusal');
    expect(refused).toMatchObject({ stop: 'refusal', message: { content: [{ type: 'text', text: 'I cannot help with that.' }] } });
  });

  it("reports OpenAI's own error message with the status", async () => {
    const { provider } = setup({ error: { message: 'Incorrect API key provided' } }, 401);

    await expect(provider.complete(request)).rejects.toThrow('OpenAI 401: Incorrect API key provided');
  });
});
