import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { createGateway } from '../src/gateway.js';

const defaultConfig = { models: ['alpha'], suffix: '-fc' };
const models = ids => ({ object: 'list', data: ids.map(id => ({ id, object: 'model', created: 1, owned_by: 'test' })) });
const finalResponse = (content = 'hello') => ({ model: 'alpha', choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'final', type: 'function', function: { name: '__tfa_final_answer', arguments: JSON.stringify({ content }) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 15, completion_tokens: 20 } });
const json = (res, body, status = 200) => { const bytes = JSON.stringify(body); res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bytes), 'X-Upstream': 'newapi' }); res.end(bytes); };
async function read(stream) { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return Buffer.concat(chunks); }
async function listen(server) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return `http://127.0.0.1:${server.address().port}`; }
async function setup(t, handler, config = defaultConfig, prefix = '') {
  const calls = [];
  const upstream = createServer(async (req, res) => {
    try {
      const body = await read(req);
      calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      await handler(req, res, body, calls);
    } catch (error) { if (!res.destroyed) json(res, { error: error.message }, 500); }
  });
  const upstreamURL = await listen(upstream);
  const directory = await mkdtemp(join(fileURLToPath(new URL('../', import.meta.url)), '.test-'));
  const configPath = join(directory, 'config.json');
  await writeFile(configPath, JSON.stringify(config));
  const gateway = createGateway({ upstream: upstreamURL + prefix, configPath });
  const url = await listen(gateway);
  t.after(async () => {
    for (const server of [gateway, upstream]) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await rm(directory, { recursive: true, force: true });
  });
  return { url, calls, configPath, upstream };
}
const post = (url, body, options = {}) => fetch(url + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer client-key', 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...options });
const chat = model => ({ model, messages: [{ role: 'user', content: 'hi' }] });

test('models list keeps originals and adds aliases using the current client credentials', async t => {
  const env = await setup(t, (req, res) => json(res, models(['alpha', 'beta'])));
  const response = await fetch(env.url + '/v1/models', { headers: { Authorization: 'Bearer alice', 'New-Api-User': '7' } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.map(m => m.id), ['alpha', 'beta', 'alpha-fc']);
  assert.equal(env.calls[0].headers.authorization, 'Bearer alice');
  assert.equal(env.calls[0].headers['new-api-user'], '7');
  assert.equal(env.calls[0].url, '/v1/models');
});

test('different clients never share model catalogs', async t => {
  const env = await setup(t, (req, res) => json(res, models([req.headers.authorization === 'Bearer alice' ? 'a' : 'b'])), { models: ['*'] });
  for (const [who, expected] of [['alice', ['a', 'a-fc']], ['bob', ['b', 'b-fc']]]) {
    const res = await fetch(env.url + '/v1/models', { headers: { Authorization: `Bearer ${who}` } });
    assert.deepEqual((await res.json()).data.map(m => m.id), expected);
  }
  assert.equal(env.calls.length, 2);
});

test('normal chat preserves request bytes and does not fetch the model list', async t => {
  const reply = { model: 'alpha', choices: [{ message: { content: 'native' }, finish_reason: 'stop' }] };
  const env = await setup(t, (req, res) => json(res, reply));
  const bytes = '{ "model": "alpha", "messages": [{"role":"user","content":"hi"}] }';
  const res = await fetch(env.url + '/v1/chat/completions?trace=yes', { method: 'POST', headers: { Authorization: 'Bearer alice', 'Content-Type': 'application/json' }, body: bytes });
  assert.deepEqual(await res.json(), reply);
  assert.equal(res.headers.get('x-upstream'), 'newapi');
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].body.toString(), bytes);
  assert.equal(env.calls[0].url, '/v1/chat/completions?trace=yes');
});

test('an FC alias resolves to the existing model and restores the final answer', async t => {
  const env = await setup(t, (req, res) => json(res, req.url === '/v1/models' ? models(['alpha']) : finalResponse('正文😀')));
  const res = await post(env.url, chat('alpha-fc'));
  const result = await res.json();
  assert.equal(result.model, 'alpha-fc');
  assert.equal(result.choices[0].message.content, '正文😀');
  assert.equal(result.choices[0].finish_reason, 'stop');
  assert.deepEqual(result.usage, { prompt_tokens: 15, completion_tokens: 20 });
  const sent = JSON.parse(env.calls[1].body);
  assert.equal(sent.model, 'alpha');
  assert.equal(sent.tools.at(-1).function.name, '__tfa_final_answer');
  assert.equal(env.calls.filter(c => c.url === '/v1/chat/completions').length, 1);
  assert.ok(env.calls.every(c => c.headers.authorization === 'Bearer client-key'));
});

test('FC HTTP requests preserve cache options, content markers, headers and JSON cache usage', async t => {
  const usage = { prompt_tokens: 2048, completion_tokens: 20, total_tokens: 2068, prompt_tokens_details: { cached_tokens: 1536 }, cache_creation_input_tokens: 128, cache_read_input_tokens: 1536 };
  const env = await setup(t, (req, res) => {
    res.setHeader('X-Cache', 'HIT');
    json(res, req.url === '/v1/models' ? models(['alpha']) : { ...finalResponse('cached answer'), usage });
  });
  const body = {
    ...chat('alpha-fc'), prompt_cache_key: 'tenant:session', prompt_cache_options: { mode: 'explicit', ttl: '30m' },
    prompt_cache_retention: '24h', cache_salt: 'tenant', cache_control: { type: 'ephemeral' },
    messages: [{ role: 'system', content: [{ type: 'text', text: 'stable context', cache_control: { type: 'ephemeral', ttl: '1h' }, prompt_cache_breakpoint: { mode: 'explicit' } }] }, ...chat('alpha-fc').messages],
  };
  const response = await post(env.url, body, { headers: {
    Authorization: 'Bearer cache-client', 'Content-Type': 'application/json',
    'Anthropic-Beta': 'extended-cache-ttl-2025-04-11', 'Cache-Control': 'no-cache',
  } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-cache'), 'HIT');
  const result = await response.json();
  assert.equal(result.choices[0].message.content, 'cached answer');
  assert.deepEqual(result.usage, usage);
  const request = env.calls.find(call => call.url === '/v1/chat/completions');
  const sent = JSON.parse(request.body);
  for (const key of ['prompt_cache_key', 'prompt_cache_options', 'prompt_cache_retention', 'cache_salt', 'cache_control']) assert.deepEqual(sent[key], body[key]);
  assert.deepEqual(sent.messages.slice(1), body.messages);
  assert.equal(request.headers.authorization, 'Bearer cache-client');
  assert.equal(request.headers['anthropic-beta'], 'extended-cache-ttl-2025-04-11');
  assert.equal(request.headers['cache-control'], 'no-cache');
});

test('FC HTTP tool cache prefixes include the final tool without moving caller markers', async t => {
  const env = await setup(t, (req, res) => json(res, req.url === '/v1/models' ? models(['alpha']) : finalResponse()));
  const tool = name => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } });
  const tools = [tool('stable'), { ...tool('hour'), cache_control: { type: 'ephemeral', ttl: '1h' } }, { ...tool('minute'), cache_control: { type: 'ephemeral', ttl: '5m' } }, tool('dynamic')];
  const response = await post(env.url, { ...chat('alpha-fc'), tools });
  assert.equal(response.status, 200);
  await response.json();
  const sent = JSON.parse(env.calls.find(call => call.url === '/v1/chat/completions').body);
  assert.deepEqual(sent.tools.map(tool => tool.function.name), ['stable', '__tfa_final_answer', 'hour', 'minute', 'dynamic']);
  assert.deepEqual(sent.tools.filter(tool => tool.function.name !== '__tfa_final_answer'), tools);
  assert.equal(sent.tools.filter(tool => tool.cache_control).length, 2);
  assert.equal(sent.tools[1].cache_control, undefined);
});

test('FC HTTP streams preserve cached token usage alongside restored final text', async t => {
  const usage = { prompt_tokens: 4096, completion_tokens: 25, total_tokens: 4121, prompt_tokens_details: { cached_tokens: 3072 }, cache_creation_input_tokens: 256, cache_read_input_tokens: 3072, cache_creation: { ephemeral_5m_input_tokens: 128, ephemeral_1h_input_tokens: 128 } };
  const env = await setup(t, (req, res) => {
    if (req.url === '/v1/models') return json(res, models(['alpha']));
    const chunk = { model: 'alpha', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: '__tfa_final_answer', arguments: '{"content":"cached stream"}' } }] }, finish_reason: 'tool_calls' }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ model: 'alpha', choices: [], usage })}\n\ndata: [DONE]\n\n`);
  });
  const response = await post(env.url, { ...chat('alpha-fc'), stream: true, stream_options: { include_usage: true } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  const data = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6));
  assert.equal(data.filter(item => item === '[DONE]').length, 1);
  const chunks = data.filter(item => item !== '[DONE]').map(item => JSON.parse(item));
  assert.equal(chunks[0].choices[0].delta.content, 'cached stream');
  assert.equal(chunks[0].choices[0].finish_reason, 'stop');
  assert.deepEqual(chunks.find(chunk => chunk.usage).usage, usage);
});

test('FC alias honors explicit tool disable and preserves native content', async t => {
  const env = await setup(t, (req, res) => json(res, req.url === '/v1/models' ? models(['alpha']) : { model: 'alpha', choices: [{ message: { content: 'native' }, finish_reason: 'stop' }] }));
  const response = await post(env.url, { ...chat('alpha-fc'), tool_choice: 'none' });
  const body = await response.json();
  assert.equal(body.model, 'alpha-fc');
  assert.equal(body.choices[0].message.content, 'native');
  const sent = JSON.parse(env.calls[1].body);
  assert.equal(sent.model, 'alpha');
  assert.equal(sent.tool_choice, 'none');
  assert.equal('tools' in sent, false);
});

test('a genuine model with the alias name is called unchanged', async t => {
  const env = await setup(t, (req, res, body) => json(res, req.url === '/v1/models' ? models(['alpha', 'alpha-fc']) : { model: JSON.parse(body).model, choices: [] }));
  const res = await post(env.url, chat('alpha-fc'));
  assert.equal((await res.json()).model, 'alpha-fc');
  const sent = JSON.parse(env.calls[1].body);
  assert.equal(sent.model, 'alpha-fc');
  assert.equal('tools' in sent, false);
});

test('configuration updates apply to the next request and support custom prefixes', async t => {
  const env = await setup(t, (req, res) => json(res, models(['alpha', 'beta'])));
  await writeFile(env.configPath, JSON.stringify({ models: ['beta'], prefix: 'fc/', suffix: '' }));
  const res = await fetch(env.url + '/v1/models');
  assert.deepEqual((await res.json()).data.map(m => m.id), ['alpha', 'beta', 'fc/beta']);
});

test('model catalog HTTP errors preserve status and do not start generation', async t => {
  const env = await setup(t, (req, res) => json(res, { error: { message: 'not authorized' } }, 401));
  const res = await post(env.url, chat('alpha-fc'));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.message, 'not authorized');
  assert.equal(env.calls.length, 1);
});

test('generation errors preserve the upstream status and body', async t => {
  const env = await setup(t, (req, res) => req.url === '/v1/models' ? json(res, models(['alpha'])) : json(res, { error: { message: 'quota exceeded' } }, 429));
  const res = await post(env.url, chat('alpha-fc'));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error.message, 'quota exceeded');
});

test('other v1 HTTP endpoints preserve binary bodies, encodings and fixed upstream path prefixes', async t => {
  const compressed = gzipSync('unchanged response');
  const env = await setup(t, (req, res, body) => { res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': compressed.length }); res.end(compressed); }, defaultConfig, '/proxy');
  const response = await new Promise((resolve, reject) => {
    const req = request(env.url + '/v1/embeddings?test=1', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' } }, async res => resolve({ headers: res.headers, body: await read(res) }));
    req.on('error', reject); req.end(Buffer.from([0, 255, 12]));
  });
  assert.deepEqual(response.body, compressed);
  assert.equal(response.headers['content-encoding'], 'gzip');
  assert.equal(env.calls[0].url, '/proxy/v1/embeddings?test=1');
  assert.deepEqual(env.calls[0].body, Buffer.from([0, 255, 12]));
});

test('SSE final text streams immediately with a mixed-case Content-Type', { timeout: 4000 }, async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const env = await setup(t, async (req, res) => {
    if (req.url === '/v1/models') return json(res, models(['alpha']));
    res.writeHead(200, { 'Content-Type': 'Text/Event-Stream; charset=utf-8' });
    res.write('data: ' + JSON.stringify({ model: 'alpha', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: '__tfa_final_answer', arguments: '{"content":"first' } }] }, finish_reason: null }] }) + '\n\n');
    await wait;
    res.end('data: ' + JSON.stringify({ model: 'alpha', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ' last"}' } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
  });
  const res = await post(env.url, { ...chat('alpha-fc'), stream: true }, { signal: AbortSignal.timeout(3000) });
  const reader = res.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /first/);
  assert.match(first, /alpha-fc/);
  assert.doesNotMatch(first, /__tfa_final_answer/);
  release();
  let rest = '';
  for (;;) { const { done, value } = await reader.read(); if (done) break; rest += new TextDecoder().decode(value); }
  assert.match(rest, /last/);
  assert.match(rest, /\[DONE\]/);
});

test('client cancellation closes a streaming upstream', { timeout: 4000 }, async t => {
  let closed;
  const ended = new Promise(resolve => { closed = resolve; });
  const env = await setup(t, (req, res) => {
    if (req.url === '/v1/models') return json(res, models(['alpha']));
    res.once('close', closed);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'started' }, finish_reason: null }] }) + '\n\n');
  });
  const controller = new AbortController();
  const res = await post(env.url, { ...chat('alpha-fc'), stream: true }, { signal: controller.signal });
  await res.body.getReader().read();
  controller.abort();
  await ended;
});

test('health is local and non-v1 routes are not sent to New API', async t => {
  const env = await setup(t, (req, res) => json(res, {}));
  assert.equal((await fetch(env.url + '/healthz')).status, 200);
  assert.equal((await fetch(env.url + '/api/option/')).status, 404);
  assert.equal(env.calls.length, 0);
});

for (const streaming of [false, true]) {
  test(`custom FC contract reaches the optional HTTP gateway (${streaming ? 'SSE' : 'JSON'})`, async t => {
    const config = { ...defaultConfig, fc_tool_name: 'publish', fc_content_key: 'answer',
      fc_prompt: 'Use {{tool_name}} and {{content_key}}.',
      fc_parameters: { type: 'object', properties: { meta: { type: 'array' }, answer: { type: 'string' } }, required: ['answer'] } };
    const env = await setup(t, (req, res, bytes) => {
      if (req.url === '/v1/models') return json(res, models(['alpha']));
      const received = JSON.parse(bytes);
      assert.equal(received.tools.at(-1).function.name, 'publish');
      assert.equal(received.messages[0].content, 'Use publish and answer.');
      const args = JSON.stringify({ meta: [1, { answer: 'ignore' }], answer: '自定义正文😀' });
      const call = { id: 'f', type: 'function', function: { name: 'publish', arguments: args } };
      if (!streaming) return json(res, { model: 'alpha', choices: [{ index: 0, message: { role: 'assistant', tool_calls: [call] }, finish_reason: 'tool_calls' }] });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = delta => 'data: ' + JSON.stringify({ model: 'alpha', choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n';
      res.write(chunk({ tool_calls: [{ ...call, index: 0, function: { name: 'publish', arguments: args.slice(0, 15) } }] }));
      res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(15) } }] }));
      res.end('data: ' + JSON.stringify({ model: 'alpha', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    }, config);
    const response = await post(env.url, { ...chat('alpha-fc'), stream: streaming });
    assert.equal(response.status, 200);
    if (streaming) {
      const wire = await response.text();
      assert.match(wire, /自定义正文😀/);
      assert.doesNotMatch(wire, /publish|ignore|tfa_stream_error/);
    } else {
      const body = await response.json();
      assert.equal(body.choices[0].message.content, '自定义正文😀');
      assert.equal(body.model, 'alpha-fc');
      assert.equal(body.choices[0].finish_reason, 'stop');
    }
  });
}

test('HTTP input tool envelope keeps declarations and the historical prefix stable as messages grow', async t => {
  const env = await setup(t, (req, res) => json(res, req.url === '/v1/models' ? models(['alpha']) : finalResponse('wrapped answer')),
    { ...defaultConfig, fc_input_mode: 'tool_result', cache_layout: 'stable' });
  const first = { model: 'alpha-fc', prompt_cache_key: 'tenant/session', messages: [
    { role: 'system', content: 'Stable context.' }, { role: 'user', content: 'Original user text.' }] };
  const second = { ...first, messages: [...first.messages, { role: 'assistant', content: 'wrapped answer' },
    { role: 'user', content: 'New injected context and request.' }] };
  for (const body of [first, second]) {
    const response = await post(env.url, body);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).choices[0].message.content, 'wrapped answer');
  }
  const [a, b] = env.calls.filter(c => c.url === '/v1/chat/completions').map(c => JSON.parse(c.body));
  assert.deepEqual(a.tools, b.tools);
  assert.deepEqual(a.messages, b.messages.slice(0, a.messages.length));
  assert.equal(a.prompt_cache_key, 'tenant/session');
  assert.equal(b.messages.at(-1).role, 'tool');
  assert.equal(b.messages.at(-1).content, 'New injected context and request.');
  assert.equal(b.messages.at(-2).tool_calls[0].function.arguments, '{}');
  assert.ok(env.calls.every(c => c.headers.authorization === 'Bearer client-key'));
});

test('HTTP input wrapping retains real streamed output decoding and usage', async t => {
  const env = await setup(t, (req, res) => {
    if (req.url === '/v1/models') return json(res, models(['alpha']));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = data => res.write('data: ' + JSON.stringify(data) + '\n\n');
    frame({ model: 'alpha', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'out', type: 'function',
      function: { name: '__tfa_final_answer', arguments: '{"content":"hello' } }] }, finish_reason: null }] });
    frame({ model: 'alpha', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '😀"}' } }] }, finish_reason: 'tool_calls' }] });
    frame({ choices: [], usage: { prompt_tokens: 123, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 88 } } });
    res.end('data: [DONE]\n\n');
  }, { ...defaultConfig, fc_input_mode: 'tool_result', cache_layout: 'stable' });
  const response = await post(env.url, { ...chat('alpha-fc'), stream: true });
  const sse = await response.text();
  const chunks = sse.split('\n\n').filter(x => x.startsWith('data: {')).map(x => JSON.parse(x.slice(6)));
  assert.equal(chunks.flatMap(c => c.choices).map(c => c.delta.content || '').join(''), 'hello😀');
  assert.equal(chunks.at(-1).usage.prompt_tokens_details.cached_tokens, 88);
  assert.doesNotMatch(sse, /__tfa_user_input|__tfa_final_answer/);
  const sent = JSON.parse(env.calls.find(c => c.url === '/v1/chat/completions').body);
  assert.equal(sent.messages.at(-1).role, 'tool');
});
