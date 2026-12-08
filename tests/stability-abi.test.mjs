import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
execFileSync(process.execPath, [fileURLToPath(new URL('scripts/build-plugin.mjs', root))]);
const source = readFileSync(new URL('dist/newapi-fc.plugin.js', root), 'utf8');
const plugin = vm.runInNewContext(source.replace(/^export /gm, '') + '\n({convertRequest,convertResponse,convertStreamEvent});');
const copy = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const final = (content, reason = 'tool_calls') => ({ id: 'round', created: 123, model: 'gemini-pro',
  choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'final', type: 'function',
    function: { name: '__tfa_final_answer', arguments: reason === 'length' ? '{"content":' + JSON.stringify(content).slice(0, -1)
      : JSON.stringify({ content }) } }] }, finish_reason: reason }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });

async function supplier(t, handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(body) });
    const reply = handler(requests.length, requests.at(-1));
    res.writeHead(reply.status || 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

// Model the documented readStep/runChain boundary, including re-authentication on every next.
async function chain(upstream, config, stream = false) {
  const ctx = { path: '/v1/chat/completions', baseUrl: upstream.url, config };
  const body = { model: 'gemini-pro-fc', stream, messages: [{ role: 'user', content: 'Write a story.' }] };
  let next = copy(plugin.convertRequest(freeze(ctx), freeze({ body, model: body.model, stream })));
  let state = next.state;
  for (let count = 0; count < 32; count++) {
    assert.equal(next.stream, false);
    const response = await fetch(upstream.url + (next.path || ctx.path), { method: 'POST', headers: {
      'content-type': 'application/json', authorization: 'Bearer host-only-key' }, body: JSON.stringify(next.body) });
    const result = copy(plugin.convertResponse(freeze({ ...ctx, state }), freeze({
      status: response.status, headers: {}, body: await response.text() })));
    if (!result.next) return { status: response.status, result };
    assert.equal(JSON.stringify(result.state).includes('host-only-key'), false);
    next = result.next;
    state = result.state;
  }
  throw new Error('Exceeded host request-chain limit');
}

test('built plugin: HTTP FC truncation chains once without duplicating tools, salt or alias routing', async t => {
  const upstream = await supplier(t, round => ({ body: round === 1 ? final('start😀', 'length') : final(' ending。') }));
  const { result } = await chain(upstream, { transport: 'buffered', continuation: 'truncated', nonce: 'prefix', diagnostics: true });
  assert.equal(upstream.requests.length, 2);
  for (const request of upstream.requests) {
    assert.equal(request.path, '/v1/chat/completions');
    assert.equal(request.authorization, 'Bearer host-only-key');
    assert.equal(request.body.model, 'gemini-pro');
    assert.equal(request.body.stream, false);
    assert.equal(request.body.tools.filter(t => t.function.name === '__tfa_final_answer').length, 1);
    assert.equal((JSON.stringify(request.body.messages).match(/fc-gateway:nonce=/g) || []).length, 1);
  }
  assert.equal(result.body.choices[0].message.content, 'start😀 ending。');
  assert.equal(result.body.model, 'gemini-pro-fc');
  assert.equal(result.body.usage.total_tokens, 60);
});

test('built plugin: original streaming client receives one complete SSE response after recovery', async t => {
  const upstream = await supplier(t, round => ({ body: round === 1 ? final('part', 'length') : final(' done.') }));
  const { result } = await chain(upstream, { transport: 'buffered', continuation: 'truncated' }, true);
  assert.match(result.contentType, /event-stream/);
  assert.equal((result.body.match(/data: \[DONE\]/g) || []).length, 1);
  const events = result.body.split('\n\n').filter(s => s && !s.includes('[DONE]')).map(s => JSON.parse(s.slice(6)));
  assert.equal(events.flatMap(e => e.choices).map(c => c.delta.content || '').join(''), 'part done.');
  assert.equal(events.at(-1).usage.total_tokens, 60);
});

test('built plugin: a later quota error is not recovered or changed into a 200 completion', async t => {
  const upstream = await supplier(t, round => round === 1 ? { body: final('part', 'length') }
    : { status: 429, body: { error: { message: 'quota exceeded' } } });
  const { status, result } = await chain(upstream, { transport: 'buffered', continuation: 'truncated', max_continuations: 4 });
  assert.equal(status, 429);
  assert.equal(upstream.requests.length, 2);
  assert.equal(JSON.parse(result.body).error.message, 'quota exceeded');
});

test('built plugin: empty retry, FC off and hard attempt budget remain independent', async t => {
  const upstream = await supplier(t, () => ({ body: { model: 'gemini-pro', choices: [{ index: 0,
    message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] } }));
  const { result } = await chain(upstream, { transport: 'buffered', fc_enabled: false, retry_empty: true, max_continuations: 1 });
  assert.equal(upstream.requests.length, 2);
  assert.deepEqual(upstream.requests[0].body, upstream.requests[1].body);
  assert.equal(upstream.requests[0].body.tools, undefined);
  assert.equal(result.body.fc_gateway.usage_complete, false);
});

test('built plugin: HTTP recovery reuses input tools, IDs and cached prefix instead of rewrapping the full conversation', async t => {
  const upstream = await supplier(t, round => ({ body: round === 1 ? final('part😀', 'length') : final(' done.') }));
  const { result } = await chain(upstream, { transport: 'buffered', continuation: 'truncated', fc_input_mode: 'tool_result',
    cache_layout: 'stable', nonce: 'prefix', system_whitespace: true, diagnostics: true });
  assert.equal(upstream.requests.length, 2);
  const [a, b] = upstream.requests.map(r => r.body);
  assert.deepEqual(a.tools, b.tools);
  assert.equal(a.tools.length, 2);
  assert.deepEqual(a.messages, b.messages.slice(0, a.messages.length));
  assert.equal(a.messages.at(-1).content, 'Write a story.');
  assert.equal(b.messages.at(-1).role, 'tool');
  assert.equal(b.messages.at(-1).tool_call_id, 'call_fc_input_1');
  assert.equal((JSON.stringify(b.messages).match(/fc-gateway:nonce/g) || []).length, 0);
  assert.equal(result.body.choices[0].message.content, 'part😀 done.');
  assert.equal(result.body.fc_gateway.input.wrapped, 1);
  assert.equal(result.body.fc_gateway.attempts, 2);
  assert.ok(upstream.requests.every(r => r.authorization === 'Bearer host-only-key'));
});
