import type { AgentMessage, AssistantMessage, ModelProvider, StopReason } from './provider';

const ENDPOINT = 'https://api.openai.com/v1/responses';
/** Reasoning counts against it, and `propose_layer` writes a whole layer as tool input. */
const DEFAULT_MAX_OUTPUT_TOKENS = 64000;

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

type Part = { type: string; text?: string; refusal?: string };
type Item = { type: string; content?: Part[]; call_id?: string; name?: string; arguments?: string };
type Response = { output?: Item[]; status?: string; incomplete_details?: { reason?: string } | null; error?: { message?: unknown } };

/**
 * `ModelProvider` over OpenAI's Responses API, by plain fetch (no SDK, no streaming). Nothing is
 * kept on OpenAI (`store: false`): a turn this adapter produced keeps the response's output items,
 * encrypted reasoning included, in `raw`, and they are resent verbatim with the next request.
 */
export function createOpenAiProvider(opts: { apiKey: string; model: string; fetch: Fetch; maxOutputTokens?: number }): ModelProvider {
  return {
    async complete(req) {
      const res = await opts.fetch(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: opts.model,
          instructions: req.system,
          input: req.messages.flatMap(toInput),
          tools: req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema, strict: false })),
          max_output_tokens: opts.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
          store: false,
          include: ['reasoning.encrypted_content'],
        }),
      });
      const reply = (await res.json().catch(() => ({}))) as Response;
      if (!res.ok) throw new Error(`OpenAI ${res.status}: ${String(reply.error?.message ?? 'request failed')}`);

      const output = reply.output ?? [];
      let refused = false;
      const content = output.flatMap((item): AssistantMessage['content'] => {
        if (item.type === 'function_call') {
          return [{ type: 'tool_call', id: item.call_id ?? '', name: item.name ?? '', input: parseArguments(item.arguments) }];
        }
        if (item.type !== 'message') return [];
        return (item.content ?? []).flatMap((p): AssistantMessage['content'] => {
          if (p.type === 'output_text') return [{ type: 'text', text: p.text ?? '' }];
          if (p.type === 'refusal') {
            refused = true;
            return [{ type: 'text', text: p.refusal ?? '' }];
          }
          return [];
        });
      });
      return { message: { role: 'assistant', content, raw: output }, stop: stopOf(reply, refused, content) };
    },
  };
}

function stopOf(reply: Response, refused: boolean, content: AssistantMessage['content']): StopReason {
  const reason = reply.status === 'incomplete' ? reply.incomplete_details?.reason : undefined;
  if (reason === 'max_output_tokens') return 'max_tokens';
  if (reason === 'content_filter' || refused) return 'refusal';
  return content.some((b) => b.type === 'tool_call') ? 'tool_calls' : 'end';
}

/** Tool input as the model wrote it; text that is not JSON goes to the tool as is, to be refused there. */
function parseArguments(args: string | undefined): unknown {
  if (!args) return {};
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}

function toInput(m: AgentMessage): unknown[] {
  if (m.role === 'assistant') {
    if (Array.isArray(m.raw)) return m.raw;
    const text = m.content.flatMap((b) => (b.type === 'text' ? [{ type: 'output_text', text: b.text }] : []));
    return [
      ...(text.length ? [{ role: 'assistant', content: text }] : []),
      ...m.content.flatMap((b) =>
        b.type === 'tool_call' ? [{ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input) }] : []
      ),
    ];
  }
  const text = m.content.flatMap((b) => (b.type === 'text' ? [{ type: 'input_text', text: b.text }] : []));
  return [
    ...(text.length ? [{ role: 'user', content: text }] : []),
    ...m.content.flatMap((b) =>
      b.type === 'tool_result'
        ? [{ type: 'function_call_output', call_id: b.callId, output: b.isError ? `Error: ${b.content}` : b.content }]
        : []
    ),
  ];
}
