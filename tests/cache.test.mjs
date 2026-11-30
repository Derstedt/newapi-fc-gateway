import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBody } from '../src/transform.js';
import { convertRequest, convertResponse, convertStreamEvent } from '../src/plugin.js';

const finalName = '__tfa_final_answer';
const tool = name => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } });
const request = extra => ({ model: 'alpha-fc', messages: [{ role: 'user', content: 'hi' }], ...extra });
const control = ttl => ({ type: 'ephemeral', ttl });

for (const position of [0, 1, 2]) {
  test(`a tool cache boundary at position ${position} includes the injected final tool`, () => {
    const tools = ['first', 'middle', 'last'].map(tool);
    tools[position].cache_control = control('1h');
    const original = request({ tools });
    const snapshot = structuredClone(original);
    const output = prepareBody(original).body;
    const end = output.tools.findIndex(item => item.cache_control);
    const prefix = output.tools.slice(0, end + 1);
    assert.ok(prefix.some(item => item.function.name === finalName));
    assert.deepEqual(prefix.filter(item => item.function.name !== finalName), tools.slice(0, position + 1));
    assert.deepEqual(output.tools.filter(item => item.function.name !== finalName), tools);
    assert.deepEqual(original, snapshot);
  });
}

test('four explicit cache markers keep their scopes and TTLs without adding a fifth', () => {
  const original = request({
    tools: [
      { ...tool('long_lived'), cache_control: control('1h') },
      { ...tool('short_lived'), cache_control: control('5m') },
      tool('uncached_tail'),
    ],
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'Stable instructions', cache_control: control('5m') }] },
      { role: 'user', content: [{ type: 'text', text: 'Stable reference', cache_control: control('5m') }] },
    ],
  });
  const output = prepareBody(original).body;
  assert.equal(output.tools[0].function.name, finalName);
  assert.equal(output.tools[0].cache_control, undefined);
  assert.deepEqual(output.tools.slice(1), original.tools);
  assert.deepEqual(output.messages.slice(1), original.messages);
  assert.equal(output.tools.at(-1).cache_control, undefined);
  assert.equal((JSON.stringify(output).match(/"cache_control":/g) || []).length, 4);
});

test('requests without tool cache markers keep the previous tool order and add no cache settings', () => {
  const tools = [tool('first'), tool('second')];
  const output = prepareBody(request({ tools })).body;
  assert.deepEqual(output.tools.slice(0, -1), tools);
  assert.equal(output.tools.at(-1).function.name, finalName);
  for (const key of ['cache_control', 'prompt_cache_key', 'prompt_cache_options', 'prompt_cache_retention']) {
    assert.equal(key in output, false);
  }
  assert.equal(JSON.stringify(output).includes('cache_control'), false);
});

test('cache fields and content markers are preserved without changing the input', () => {
  const original = request({
    prompt_cache_key: 'tenant:stable-context',
    prompt_cache_options: { mode: 'explicit', ttl: '30m' },
    prompt_cache_retention: '24h',
    cache_salt: 'tenant-salt',
    cache_control: control('1h'),
    messages: [{ role: 'user', content: [{
      type: 'text', text: 'Reference', cache_control: control('5m'),
      prompt_cache_breakpoint: { mode: 'explicit' },
    }] }],
  });
  const snapshot = structuredClone(original);
  const output = prepareBody(original).body;
  for (const key of ['prompt_cache_key', 'prompt_cache_options', 'prompt_cache_retention', 'cache_salt', 'cache_control']) {
    assert.deepEqual(output[key], original[key]);
  }
  assert.deepEqual(output.messages.slice(1), original.messages);
  assert.deepEqual(original, snapshot);
});

test('repeated requests and appended conversation turns preserve the reusable FC prefix', () => {
  const original = request({ tools: [{ ...tool('lookup'), cache_control: control('1h') }] });
  const first = prepareBody(original).body;
  assert.equal(JSON.stringify(prepareBody(structuredClone(original)).body), JSON.stringify(first));
  const next = prepareBody({ ...original, messages: [...original.messages,
    { role: 'assistant', content: 'First answer' }, { role: 'user', content: 'Continue' },
  ] }).body;
  assert.deepEqual(next.tools, first.tools);
  assert.deepEqual(next.messages.slice(0, first.messages.length), first.messages);
  assert.equal(next.tool_choice, first.tool_choice);
});

for (const choice of ['none', { type: 'function', function: { name: 'lookup' } }]) {
  test(`bypassed ${typeof choice === 'string' ? choice : 'named tool'} leaves cached tools unchanged`, () => {
    const original = request({ tools: [{ ...tool('lookup'), cache_control: control('1h') }], tool_choice: choice });
    const output = prepareBody(original);
    assert.equal(output.active, false);
    assert.deepEqual(output.body, original);
  });
}

test('native plugin hooks retain supported OpenAI cache fields and cache usage in JSON and SSE', () => {
  // Hook-level contract: host DTO filtering and vendor cache hits are not simulated here.
  const original = request({ prompt_cache_key: 'stable-key', prompt_cache_options: { mode: 'implicit' },
    prompt_cache_retention: '24h', cache_salt: 'tenant', stream: true,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Reference', prompt_cache_breakpoint: { mode: 'explicit' } }] }],
  });
  const ctx = { path: '/v1/chat/completions', config: {} };
  const converted = convertRequest(ctx, { body: original, model: original.model, stream: true });
  for (const key of ['prompt_cache_key', 'prompt_cache_options', 'prompt_cache_retention', 'cache_salt']) {
    assert.deepEqual(converted.body[key], original[key]);
  }
  assert.deepEqual(converted.body.messages.slice(1), original.messages);
  assert.equal(converted.body.model, 'alpha');
  ctx.state = JSON.parse(JSON.stringify(converted.state));
  const usage = { prompt_tokens: 4096, completion_tokens: 12,
    prompt_tokens_details: { cached_tokens: 2048, cache_write_tokens: 1024 },
    cache_read_input_tokens: 2048, cache_creation_input_tokens: 1024,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1024 },
  };
  const body = { model: 'alpha', choices: [{ index: 0, finish_reason: 'tool_calls', message: {
    role: 'assistant', content: null,
    tool_calls: [{ id: 'final', type: 'function', function: { name: finalName, arguments: '{"content":"answer"}' } }],
  } }], usage };
  const json = convertResponse(ctx, { status: 200, body: JSON.stringify(body) }).body;
  assert.equal(json.choices[0].message.content, 'answer');
  assert.deepEqual(json.usage, usage);
  const frame = { choices: [], usage };
  const stream = convertStreamEvent(ctx, { data: JSON.stringify(frame) });
  assert.deepEqual(stream.events[0].data, frame);
});
