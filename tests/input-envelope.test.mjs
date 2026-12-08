import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { compileInput, inputExchange, wrapInputMessages } from '../src/input-envelope.js';
import { prepareBody } from '../src/transform.js';
import { stabilityConfig, requestExperiments } from '../src/stability.js';
import { convertRequest, convertResponse, convertStreamEvent } from '../src/plugin.js';
import { channelConfig } from '../src/channel-config.js';

const config = { fc_input_mode: 'tool_result', cache_layout: 'stable' };
const source = text => ({ model: 'alpha', messages: [{ role: 'system', content: 'Stable policy.' }, { role: 'user', content: text }] });
const begin = (body = source('Question'), settings = config) => convertRequest({ config: settings },
  { model: 'alpha-fc', body: { ...body, model: 'alpha-fc' }, stream: body.stream === true });
const plain = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function reply(content, reason = 'tool_calls', extra = {}) {
  return { id: 'first', model: 'alpha', choices: [{ index: 0, message: { role: 'assistant', content: null,
    tool_calls: [{ id: 'out', type: 'function', function: { name: '__tfa_final_answer', arguments: JSON.stringify({ content }) } }] },
    finish_reason: reason }], usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 70 } }, ...extra };
}
const receive = (start, body) => convertResponse({ state: plain(start.state) }, { status: 200, body: JSON.stringify(body) });
const fields = channelConfig.properties;
const visible = (key, settings = {}) => Object.entries(fields[key].visibleWhen || {}).every(([parent, allowed]) =>
  allowed.includes(settings[parent] ?? fields[parent].default));

for (const text of ['中文😀\n```js\n1+1\n```', '{{tool_name}} ${not_code}', '</tool>\\"\u0000', 'Leading\n\ntrailing\n']) {
  test(`input payload remains literal: ${JSON.stringify(text)}`, () => {
    const body = freeze(source(text));
    const prepared = prepareBody(body, config);
    assert.equal(prepared.body.messages.at(-1).role, 'tool');
    assert.equal(prepared.body.messages.at(-1).content, text);
    assert.equal(prepared.body.tool_choice.function.name, '__tfa_final_answer');
    const call = prepared.body.messages.at(-2).tool_calls[0];
    assert.equal(call.function.arguments, '{}');
    assert.equal(call.id, prepared.body.messages.at(-1).tool_call_id);
    assert.deepEqual(body, source(text));
  });
}

test('off keeps the old output-only wire request, including tools and guidance order', () => {
  const body = freeze(source('hello'));
  assert.deepEqual(prepareBody(body).body, prepareBody(body, { fc_input_mode: 'off', cache_layout: 'inherit' }).body);
  assert.equal(prepareBody(body).body.tools.length, 1);
  assert.deepEqual(prepareBody(body).body.messages.slice(1), body.messages);
});

test('all original system/developer/assistant messages and assistant prefill keep identity and position', () => {
  const original = freeze([{ role: 'system', content: 'policy' }, { role: 'developer', content: 'rules' },
    { role: 'user', content: 'one' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'two' },
    { role: 'assistant', content: '<think>' }]);
  const result = prepareBody({ messages: original }, config).body.messages;
  for (const m of original.filter(m => m.role !== 'user')) assert.ok(result.includes(m));
  assert.equal(result.at(-1), original.at(-1));
  assert.deepEqual(result.filter(m => m.role === 'tool').map(m => m.content), ['one', 'two']);
});

test('append-only multi-turn inputs have an identical transformed prefix and identical declarations', () => {
  let messages = source('first').messages;
  for (let i = 0; i < 30; i++) {
    const before = prepareBody({ messages }, config).body;
    messages = [...messages, { role: 'assistant', content: `answer ${i}` }, { role: 'user', content: `input ${i}` }];
    const after = prepareBody({ messages }, config).body;
    assert.deepEqual(after.tools, before.tools);
    assert.equal(JSON.stringify(after.messages.slice(0, before.messages.length)), JSON.stringify(before.messages));
    assert.equal(after.messages.at(-1).tool_call_id, `call_fc_input_${i + 1}`);
  }
});

test('changing a current payload changes no tool declaration or prior message prefix', () => {
  const earlier = [{ role: 'system', content: 'fixed' }, { role: 'user', content: 'history' }, { role: 'assistant', content: 'answer' }];
  const a = prepareBody({ messages: [...earlier, { role: 'user', content: 'injection A' }] }, config).body;
  const b = prepareBody({ messages: [...earlier, { role: 'user', content: 'injection B' }] }, config).body;
  assert.deepEqual(a.tools, b.tools);
  assert.deepEqual(a.messages.slice(0, -1), b.messages.slice(0, -1));
  assert.doesNotMatch(JSON.stringify(a.tools), /injection A|history/);
  // Editing an old payload does change that old prefix; wrapping must not pretend otherwise.
  const changed = prepareBody({ messages: [{ ...earlier[0], content: 'changed' }, ...earlier.slice(1)] }, config).body;
  assert.notEqual(changed.messages[1].content, a.messages[1].content);
});

test('body preparation uses no time, random value or conversation digest in stable mode', () => {
  const body = freeze(source('same'));
  const saved = { ...config, nonce: 'prefix', system_whitespace: true, sampling_jitter: 0.02,
    fc_prompt_role: 'user', fc_prompt_position: 'append', fc_prompt: 'fixed output cue' };
  const a = begin(body, saved), b = begin(body, saved);
  assert.deepEqual(a.body, b.body);
  assert.equal(a.body.messages[0].content, 'fixed output cue');
  assert.equal(a.body.messages[0].role, 'user');
  assert.equal(a.body.messages.filter(m => m.role === 'tool').length, 1);
  assert.equal(a.state.controls.nonce, 'off');
  assert.equal(a.state.controls.system_whitespace, false);
  assert.equal(a.state.controls.sampling_jitter, 0);
  assert.equal(saved.fc_prompt_position, 'append');
});

test('request experiments finish before wrapping and do not land outside the input payload', () => {
  const start = begin(source('task'), { fc_input_mode: 'tool_result', nonce: 'last_user', fc_prompt_role: 'user',
    fc_prompt_position: 'append', fc_prompt: 'fixed output cue' });
  assert.equal(start.body.messages.at(-1).content, 'fixed output cue');
  const input = start.body.messages.find(m => m.role === 'tool');
  assert.match(input.content, /^task\n<!-- fc-gateway:nonce=/);
  assert.doesNotMatch(JSON.stringify(start.body.tools), /fc-gateway:nonce/);
  assert.doesNotMatch(start.body.messages.find(m => m.role === 'user').content, /fc-gateway:nonce/);
});

test('same envelope is idempotent after JSON serialization without changing IDs or payloads', () => {
  const spec = compileInput(config);
  const messages = [{ role: 'user', name: 'Alice', content: 'one' }, { role: 'assistant', content: 'answer' },
    { role: 'user', content: 'two' }];
  const once = wrapInputMessages(freeze(messages), spec);
  const twice = wrapInputMessages(freeze(plain(once.messages)), spec);
  assert.deepEqual(twice, once);
  assert.equal(once.messages[0].name, 'Alice');
});

test('preserve all existing content blocks, cache markers, TTLs and top-level cache fields', () => {
  const content = [{ type: 'text', text: 'stable prefix', cache_control: { type: 'ephemeral', ttl: '1h' } },
    { type: 'text', text: 'dynamic tail', prompt_cache_breakpoint: { mode: 'explicit' } }];
  const body = freeze({ messages: [{ role: 'user', content, cache_control: { type: 'ephemeral' } }],
    prompt_cache_key: 'session', cache_salt: 'tenant', cache_control: { type: 'ephemeral' },
    prompt_cache_retention: '24h', prompt_cache_options: { mode: 'explicit' } });
  const out = prepareBody(body, config).body;
  const result = out.messages.at(-1), stub = out.messages.at(-3);
  assert.equal(result.content, content);
  assert.equal(result.cache_control, body.messages[0].cache_control);
  assert.equal(stub.cache_control, undefined);
  for (const key of Object.keys(body).filter(k => k !== 'messages')) assert.equal(out[key], body[key]);
  assert.equal((JSON.stringify(out).match(/"ttl":"1h"/g) || []).length, 1);
});

test('cache priority fixes static tool position without relocating the caller cache breakpoint', () => {
  const tool = name => ({ type: 'function', function: { name, parameters: { type: 'object' } } });
  const tools = freeze([tool('volatile_first'), { ...tool('fixed_marker'), cache_control: { type: 'ephemeral', ttl: '1h' } }, tool('tail')]);
  const out = prepareBody({ ...source('q'), tools }, config);
  assert.equal(out.body.tools[0].function.name, '__tfa_final_answer');
  assert.deepEqual(out.body.tools.slice(1), tools);
  assert.equal(out.body.tools[2], tools[1]);
  assert.equal(out.input.status, 'business_tools');
});

for (const [patch, reason] of [
  [{ tools: [{ type: 'function', function: { name: 'search' } }] }, 'business_tools'],
  [{ messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'real', function: { name: 'lookup', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'real', content: 'result' }, { role: 'user', content: 'next' }] }, 'tool_history'],
  [{ cachedContent: 'cachedContents/a' }, 'cached_content'],
  [{ cached_content: 'cachedContents/b' }, 'cached_content'],
  [{ messages: [{ role: 'assistant', content: 'old', extra_content: { google: { thought_signature: 'signature' } } }, { role: 'user', content: 'next' }] }, 'signed_history'],
]) {
  test(`incompatible input contract remains unchanged: ${reason} ${JSON.stringify(patch).slice(0, 24)}`, () => {
    const body = freeze({ ...source('q'), ...patch });
    const out = prepareBody(body, config);
    assert.equal(out.active, true);
    assert.equal(out.input.status, reason);
    assert.equal(out.inputContract, undefined);
    assert.deepEqual(out.body.messages.slice(1), body.messages);
    assert.equal(out.body.tools.some(t => t.function.name === '__tfa_user_input'), false);
  });
}

for (const patch of [{ tool_choice: 'none' }, { tool_choice: { type: 'function', function: { name: 'lookup' } } },
  { response_format: { type: 'json_object' } }, { functions: [] }, { modalities: ['audio'] }]) {
  test(`caller constraints still bypass both FC directions: ${JSON.stringify(patch)}`, () => {
    const body = freeze({ ...source('q'), ...patch });
    assert.deepEqual(prepareBody(body, config), { body, active: false });
  });
}

test('non-text messages and unknown metadata are left intact, not stringified or silently dropped', () => {
  const image = { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] };
  const unknown = { role: 'user', content: 'x', custom_flag: true };
  const messages = freeze([image, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'wrap me' }, unknown,
    { role: 'user', content: '  ' }, { role: 'user', content: null }]);
  const out = prepareBody({ messages }, config);
  assert.equal(out.input.wrapped, 1);
  assert.equal(out.input.skipped, 4);
  assert.ok(out.body.messages.includes(image));
  assert.ok(out.body.messages.includes(unknown));
  assert.equal(out.body.messages.find(m => m.role === 'tool').tool_call_id, 'call_fc_input_1');
});

test('static input definition is present even before the first eligible text, preventing eligibility-based prefix changes', () => {
  const a = prepareBody({ messages: [{ role: 'user', content: '' }] }, config);
  const b = prepareBody({ messages: [{ role: 'user', content: '' }, { role: 'user', content: 'now' }] }, config);
  assert.equal(a.input.status, 'no_text');
  assert.deepEqual(a.body.tools, b.body.tools);
  assert.deepEqual(a.body.messages, b.body.messages.slice(0, a.body.messages.length));
});

for (const [key, value] of [['fc_input_name', 'bad name'], ['fc_input_name', '__tfa_final_answer'],
  ['fc_input_description', 'x'.repeat(8193)], ['fc_input_prompt', false], ['fc_input_mode', 'unknown'], ['cache_layout', 'unknown']]) {
  test(`invalid active setting is explicit: ${key}`, () => assert.throws(() => begin(source('q'), { ...config, [key]: value })));
}

test('input name collision with a business tool is explicit and never takes ownership of it', () => {
  assert.throws(() => prepareBody({ ...source('q'), tools: [{ type: 'function', function: { name: '__tfa_user_input' } }] }, config), /conflicts/);
});

test('only one literal input-tool placeholder is expanded, payload is never treated as a template', () => {
  const input = compileInput({ ...config, fc_input_name: 'inbox', fc_input_prompt: '{{input_tool_name}} {{unknown}} ${x}' });
  assert.equal(input.prompt, 'inbox {{unknown}} ${x}');
  assert.equal(inputExchange({ role: 'user', content: '{{input_tool_name}}' }, 0, input)[2].content, '{{input_tool_name}}');
});

test('inactive input fields are hidden and ignored; stable cache masks retained random options and position', () => {
  for (const parent of [{ fc_input_mode: 'off' }, { fc_enabled: false }, { enabled: false }]) {
    const values = { ...config, ...parent, fc_input_name: 'bad name', fc_input_description: false, fc_input_prompt: false };
    for (const key of ['fc_input_name', 'fc_input_description', 'fc_input_prompt']) assert.equal(visible(key, values), false);
    assert.doesNotThrow(() => begin(source('q'), values));
  }
  const saved = { ...config, nonce: 'bad', system_whitespace: 'bad', sampling_jitter: 'bad', fc_prompt_position: 'bad' };
  for (const key of ['nonce', 'system_whitespace', 'sampling_jitter', 'fc_prompt_position']) assert.equal(visible(key, saved), false);
  assert.doesNotThrow(() => begin(source('q'), saved));
  assert.equal(stabilityConfig(saved).cache_layout, 'stable');
});

test('FC output restoration and original usage do not depend on input wrapping', () => {
  const start = begin(source('q'), { ...config, diagnostics: true });
  const body = reply('answer😀');
  const out = receive(start, body).body;
  assert.equal(out.choices[0].message.content, 'answer😀');
  assert.deepEqual(out.usage, body.usage);
  assert.deepEqual(out.fc_gateway.input, { mode: 'tool_result', status: 'wrapped', wrapped: 1, skipped: 0 });
  assert.equal(out.fc_gateway.cache_layout, 'stable');
  assert.doesNotMatch(JSON.stringify(start.state), /Carries the original|Read the original/);
});

test('buffered continuation preserves every prepared prefix and wraps only the new continuation', () => {
  const start = begin(source('q'), { ...config, transport: 'buffered', continuation: 'truncated', max_continuations: 2, continuation_prompt: 'Continue.' });
  const response = receive(start, reply('part', 'length'));
  assert.ok(response.next);
  assert.deepEqual(response.next.body.tools, start.body.tools);
  assert.deepEqual(response.next.body.messages.slice(0, start.body.messages.length), start.body.messages);
  assert.equal(response.next.body.messages.at(-1).content, 'Continue.');
  assert.equal(response.next.body.messages.at(-1).role, 'tool');
  assert.equal(response.next.body.messages.at(-1).tool_call_id, 'call_fc_input_1');
  const final = receive({ state: response.state }, reply(' done')).body;
  assert.equal(final.choices[0].message.content, 'part done');
  assert.equal(final.usage.prompt_tokens_details.cached_tokens, 140);
  assert.equal(final.usage.prompt_tokens, 200);
});

test('empty retry reuses the exact prepared input without adding messages', () => {
  const start = begin(source('q'), { ...config, transport: 'buffered', retry_empty: true });
  assert.deepEqual(receive(start, reply('', 'stop')).next.body, start.body);
});

test('refusal, filtering and upstream errors do not become input-adapter executions or retries', () => {
  const start = begin(source('q'), { ...config, transport: 'buffered', retry_empty: true, continuation: 'short' });
  for (const response of [reply('no', 'content_filter'), { ...reply(''), choices: [{ index: 0, message: { content: '', refusal: 'No.' }, finish_reason: 'stop' }] }]) {
    assert.equal(receive(start, response).next, undefined);
  }
  assert.deepEqual(convertResponse({ state: start.state }, { status: 429, body: 'quota' }), { body: 'quota' });
});

test('real streaming still emits text before tool JSON closure and keeps input metadata through JSON state', () => {
  const start = begin({ ...source('q'), stream: true }, { ...config, diagnostics: true });
  let state = plain(start.state);
  const frame = (argumentsText, finish_reason = null, name = undefined) => ({ data: JSON.stringify({ model: 'alpha', choices: [{ index: 0,
    delta: { tool_calls: [{ index: 0, function: { ...(name ? { name } : {}), arguments: argumentsText } }] }, finish_reason }] }) });
  const first = convertStreamEvent({ state }, frame('{"content":"live', null, '__tfa_final_answer'));
  assert.equal(first.events[0].data.choices[0].delta.content, 'live');
  state = plain(first.state);
  const last = convertStreamEvent({ state }, frame('"}', 'tool_calls'));
  assert.equal(last.events[0].data.choices[0].finish_reason, 'stop');
  assert.equal(last.events[0].data.fc_gateway.input.wrapped, 1);
});

test('built no-Node sandbox supports both input and output including serialized recovery', () => {
  const code = readFileSync(new URL('../dist/newapi-fc.plugin.js', import.meta.url), 'utf8').replace(/^export /gm, '');
  const api = vm.runInNewContext(code + '\n({convertRequest, convertResponse});');
  const body = source('VM question');
  const start = api.convertRequest({ config: { ...config, transport: 'buffered', continuation: 'truncated' } }, { model: 'alpha-fc', body, stream: false });
  assert.equal(start.body.messages.at(-1).role, 'tool');
  const res = api.convertResponse({ state: plain(start.state) }, { status: 200, body: JSON.stringify(reply('part', 'length')) });
  assert.equal(res.next.body.messages.at(-1).content, start.state.controls.continuation_prompt);
});

test('an upstream ignoring tool_choice cannot leak the input-only adapter to the client as a business action', () => {
  const start = begin(source('q'));
  const response = reply('');
  response.choices[0].message.tool_calls[0].function = { name: '__tfa_user_input', arguments: '{}' };
  assert.match(receive(start, response).error.message, /pre-delivered input adapter/);
  let state = plain(start.state);
  for (const name of ['__tfa_', 'user_', 'input']) {
    const chunk = convertStreamEvent({ state }, { data: JSON.stringify({ choices: [{ index: 0, delta: {
      tool_calls: [{ index: 0, function: { name } }] }, finish_reason: null }] }) });
    assert.equal(chunk.error, undefined);
    assert.equal(chunk.events[0].data.choices[0].delta.tool_calls, undefined);
    state = plain(chunk.state);
  }
  const ended = convertStreamEvent({ state }, { data: JSON.stringify({ choices: [{ index: 0, delta: {
    tool_calls: [{ index: 0, function: { arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }) });
  assert.match(ended.error.message, /pre-delivered input adapter/);
});

test('a real business tool whose name extends the input-name prefix is not mistaken for the reserved adapter', () => {
  // Malformed upstreams are still handled deterministically; only the exact reserved name is blocked.
  const start = begin(source('q'));
  const chunk = convertStreamEvent({ state: plain(start.state) }, { data: JSON.stringify({ choices: [{ index: 0,
    delta: { tool_calls: [{ index: 0, id: 'r', type: 'function', function: { name: '__tfa_user_input_extra', arguments: '{}' } }] },
    finish_reason: 'tool_calls' }] }) });
  assert.equal(chunk.error, undefined);
  assert.equal(chunk.events[0].data.choices[0].delta.tool_calls[0].function.name, '__tfa_user_input_extra');
});

for (const nonce of ['off', 'prefix', 'last_user']) {
  test(`output-only keeps the legacy experiment ordering and sampling exactly: ${nonce}`, t => {
    t.mock.method(Math, 'random', () => 0.25);
    const settings = { nonce, system_whitespace: true, sampling_jitter: 0.002 };
    const original = { ...source('user'), messages: [{ role: 'system', content: 'plain system\nsecond line' },
      { role: 'user', content: 'user' }], temperature: 1, top_p: 0.9 };
    const prepared = prepareBody(original);
    const oldPipeline = requestExperiments(prepared.body, stabilityConfig(settings), Math.random, prepared.instruction);
    assert.deepEqual(begin(original, settings).body, oldPipeline);
  });
}
