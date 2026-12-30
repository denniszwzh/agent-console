// A small local server that plays the model for the real `codex` and `claude` programs: OpenAI Responses and Anthropic
// Messages, as far as the two programs need them. No request leaves this computer, so no quota is used.
import http from 'node:http';

export const CANNED_REPLY = 'This is a canned reply from the fake model.';

/** "wait" on a line of its own is held, so that someone can press Esc; everything else gets the canned reply. */
export const defaultAnswer = ({ prompt }) => (/^\s*wait\s*$/m.test(prompt) ? { hold: true } : { text: CANNED_REPLY });

/**
 * `answer({ agent, prompt, tools, toolResult })` decides every reply. `prompt` also holds what the program adds to it
 * (reminders, git status), so look for a whole line or sentence. It returns one of
 *   { text }                    a finished reply
 *   { tool: { name, input } }   the model asks for a tool; the next call has the tool's outcome in `toolResult` (and for
 *                               Claude Code an empty `prompt`, so keep a state of your own for a second tool)
 *   { hold: true }              the reply starts and never ends, until the program goes away (Esc, or it was stopped)
 * `log` holds every request with its answer, and in `body` all the program sent, such as what a hook added; `left` turns true when the program left a held one.
 */
export async function startFakeModel({ answer = defaultAnswer } = {}) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    const body = await readJsonBody(req);
    const api = req.url.includes('/responses') ? openai : /\/messages(\?|$)/.test(req.url) ? anthropic : null;
    // Model lists, token counts and the like: any well-formed answer will do.
    if (!api) return sendJson(res, { data: [], models: [], input_tokens: 1 });
    const request = { agent: api.agent, tools: (body.tools ?? []).map((t) => t.name), ...api.read(body) };
    const reply = answer(request);
    const entry = { ...request, body, reply, left: false };
    log.push(entry);
    if (api === anthropic && !body.stream) return sendJson(res, anthropic.message(body, reply));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (events) => events.forEach((e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
    send(api.start(body));
    if (reply.hold) {
      send(api.hold());
      return void res.on('close', () => (entry.left = true));
    }
    send(api.finish(reply, log.length));
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

function sendJson(res, value) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((c) => c.text ?? '').join('\n'));

const openai = {
  agent: 'codex',
  read({ input = [] }) {
    const user = input.findLastIndex((i) => i.role === 'user');
    const result = input.slice(user + 1).findLast((i) => i.type?.endsWith('_call_output'));
    return { prompt: textOf(input[user]?.content), toolResult: result && JSON.stringify(result.output) };
  },
  hold: () => [],
  start: () => [{ type: 'response.created', response: { id: 'response' } }],
  finish({ text, tool }, n) {
    const item = tool
      ? { type: 'function_call', id: `call-item-${n}`, call_id: `call-${n}`, name: tool.name, arguments: JSON.stringify(tool.input) }
      : { type: 'message', role: 'assistant', id: `message-${n}`, content: [{ type: 'output_text', text }] };
    const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
    return [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'response', output: [item], usage } },
    ];
  },
};

const anthropic = {
  agent: 'claude',
  read({ messages = [] }) {
    const last = messages.filter((m) => m.role === 'user').at(-1)?.content;
    const result = Array.isArray(last) && last.find((c) => c.type === 'tool_result');
    return { prompt: textOf(last), toolResult: result ? JSON.stringify(result.content) : undefined };
  },
  message: ({ model }, reply) => ({
    id: 'msg_trial', type: 'message', role: 'assistant', model, stop_sequence: null,
    content: reply ? [{ type: 'text', text: reply.text ?? 'ok' }] : [],
    stop_reason: reply ? 'end_turn' : null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }),
  start: (body) => [{ type: 'message_start', message: anthropic.message(body) }],
  // A finished paragraph first. Without one, Claude Code takes the prompt back into the input box on Esc and writes no
  // record of the interrupt, so the panel goes on showing the turn as responding.
  hold: () => anthropic.finish({ text: 'Waiting for Esc.' }).slice(0, 3),
  finish({ text, tool }, n) {
    const block = tool ? { type: 'tool_use', id: `toolu_${n}`, name: tool.name, input: {} } : { type: 'text', text: '' };
    const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } : { type: 'text_delta', text };
    return [
      { type: 'content_block_start', index: 0, content_block: block },
      { type: 'content_block_delta', index: 0, delta },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ];
  },
};
