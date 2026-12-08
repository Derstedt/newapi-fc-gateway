import test from 'node:test';
import assert from 'node:assert/strict';
import { stabilityConfig, requestExperiments, repairThought, completionSse } from '../src/stability.js';
import { recoveryAllowed, continuationReason, joinText, createRecovery, recoverCompletion, stateFits } from '../src/recovery.js';
import { convertRequest, convertResponse, convertStreamEvent } from '../src/plugin.js';

const clone = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const cfg = extra => stabilityConfig(extra);
const input = extra => ({ model: 'gemini-pro-fc', messages: [{ role: 'system', content: 'First rule\nSecond rule' },
  { role: 'user', content: 'Write a story.' }], ...extra });
const usage = (prompt, completion) => ({ prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion,
  prompt_tokens_details: { cached_tokens: prompt / 2 }, completion_tokens_details: { reasoning_tokens: completion / 2 } });
const reply = (text, reason = 'stop', extra = {}) => ({ id: 'first', created: 12, model: 'gemini-pro',
  choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: reason }], usage: usage(10, 20), ...extra });
function start(config = {}, extra = {}, stream = false) {
  const body = input({ stream, ...extra });
  const ctx = { path: '/v1/chat/completions', config };
  const request = convertRequest(freeze(ctx), freeze({ model: body.model, body, stream }));
  return { request, ctx: { ...ctx, state: clone(request.state) } };
}
function receive(ctx, body, status = 200) {
  const output = convertResponse(freeze(clone(ctx)), freeze({ status, headers: {}, body: JSON.stringify(body) }));
  if (output.next) ctx.state = clone(output.state);
  return output;
}
const recoverConfig = { transport: 'buffered', fc_enabled: false, continuation: 'truncated' };

for (const [key, value] of [['enabled', 'false'], ['fc_enabled', null], ['nonce', 'all'], ['transport', 'auto'],
  ['max_continuations', -1], ['max_continuations', 1.5], ['max_continuations', 9], ['overlap_chars', 257],
  ['sampling_jitter', NaN], ['sampling_jitter', 0.06], ['short_response_chars', 0], ['thought_repair_marker', 'x'.repeat(257)]]) {
  test(`rejects invalid option ${key}=${value}`, () => assert.throws(() => cfg({ transport: 'buffered', continuation: 'short', [key]: value }), new RegExp(key)));
}
for (const option of [{ continuation: 'truncated' }, { retry_empty: true }, { thought_repair_marker: 'BODY' }]) {
  test(`ignores preserve/whole-response combination ${JSON.stringify(option)} without changing saved config`, () => {
    const saved = freeze(clone(option));
    const controls = cfg(saved);
    assert.equal(controls.transport, 'preserve');
    assert.equal(controls.continuation, 'off');
    assert.equal(controls.retry_empty, false);
    assert.equal(controls.thought_repair_marker, '');
    assert.deepEqual(saved, option);
  });
}
test('master off leaves messages, tools, sampling and client transport untouched', () => {
  const original = input({ stream: true, temperature: 0, top_p: 0 });
  const { request } = start({ enabled: false, transport: 'buffered', continuation: 'short', nonce: 'prefix',
    sampling_jitter: 0.05, system_whitespace: true, disable_provider_fallbacks: true }, original, true);
  assert.deepEqual(request.body, { ...original, model: 'gemini-pro' });
  assert.equal(request.stream, true);
  assert.equal(request.state.active, false);
  assert.equal(request.state.recovery, undefined);
});
test('FC off is an independent non-streaming control group', () => {
  const { request } = start({ fc_enabled: false, transport: 'buffered' }, { stream_options: { include_usage: true } }, true);
  assert.equal(request.body.tools, undefined);
  assert.equal(request.body.stream, false);
  assert.equal(request.stream, false);
  assert.equal(request.body.stream_options, undefined);
  assert.equal(request.state.clientStream, true);
});
test('nonce is one marker across serialization and never edits original history', () => {
  const original = freeze(input({ messages: [...input().messages, { role: 'assistant', content: '<think>' }] }));
  for (const nonce of ['prefix', 'last_user']) {
    const config = cfg({ nonce });
    const first = requestExperiments(original, config, () => 0.25);
    const twice = requestExperiments(clone(first), config, () => 0.75);
    assert.deepEqual(twice, first);
    assert.equal((JSON.stringify(first).match(/fc-gateway:nonce=/g) || []).length, 1);
    assert.deepEqual(first.messages.at(-1), original.messages.at(-1));
  }
});
test('multimodal last-user nonce appends a text part and preserves media/signature fields', () => {
  const parts = [{ type: 'text', text: 'Question', cache_control: { type: 'ephemeral' } },
    { type: 'image_url', image_url: { url: 'https://example.invalid/image' } }];
  const original = freeze(input({ messages: [{ role: 'user', content: parts }] }));
  const result = requestExperiments(original, cfg({ nonce: 'last_user' }));
  assert.deepEqual(result.messages[0].content.slice(0, 2), parts);
  assert.equal(result.messages[0].content.length, 3);
});
test('explicit cachedContent skips nonce and system whitespace is idempotent for plain text only', () => {
  const original = freeze(input({ cachedContent: 'cached/1' }));
  assert.equal(requestExperiments(original, cfg({ nonce: 'prefix' })), original);
  const config = cfg({ system_whitespace: true });
  const once = requestExperiments(original, config, () => 0.25);
  assert.equal(once.messages[0].content, 'First rule \nSecond rule');
  assert.deepEqual(requestExperiments(clone(once), config), once);
  for (const text of ['```js\na()', '<system>\nX', '{"x":1}\ntext', '__tfa_final_answer\ntext']) {
    const body = input({ messages: [{ role: 'system', content: text }] });
    assert.equal(requestExperiments(body, config), body);
  }
});
test('sampling preserves exact boundaries and does not introduce absent parameters', () => {
  const config = cfg({ sampling_jitter: 0.002 });
  assert.deepEqual(requestExperiments({ temperature: 0, top_p: 0 }, config, () => 1), { temperature: 0, top_p: 0 });
  assert.deepEqual(requestExperiments({ temperature: 2, top_p: 1 }, config, () => 0), { temperature: 2, top_p: 1 });
  assert.deepEqual(requestExperiments({}, config), {});
  assert.deepEqual(requestExperiments({ temperature: 0.5, top_p: 0.5 }, config, () => 0.75), { temperature: 0.501, top_p: 0.501 });
});
test('provider control changes only the supported nested setting', () => {
  const result = requestExperiments(freeze({ allow_fallbacks: true, provider: { order: ['x'], allow_fallbacks: true } }),
    cfg({ disable_provider_fallbacks: true }));
  assert.deepEqual(result, { allow_fallbacks: true, provider: { order: ['x'], allow_fallbacks: false } });
});
test('thought repair requires an unambiguous explicit marker, not an empty line', () => {
  assert.equal(repairThought('<think>analysis\n\nStill analysis\nBODY:answer', 'BODY:'), '<think>analysis\n\nStill analysis\n</think>\nBODY:answer');
  for (const text of ['<think>analysis\n\nanswer', '<think>x</think>BODY:y', 'Example: <think>x BODY:y',
    '<think>x BODY:y BODY:z', '<think><thinking>x BODY:y', '<think>```\nBODY:y']) {
    assert.equal(repairThought(text, 'BODY:'), text);
  }
  assert.equal(repairThought('', 'BODY:'), '');
});
for (const extra of [{ n: 2 }, { tools: [{ type: 'function', function: { name: 'run' } }] },
  { tool_choice: { type: 'function', function: { name: 'run' } } }, { functions: [{}] }, { logprobs: true },
  { response_format: { type: 'json_object' } }, { stop: 'END' }, { modalities: ['audio'] },
  { messages: [{ role: 'tool', content: 'done' }] }]) {
  test(`recovery bypasses caller contract ${JSON.stringify(extra)}`, () => {
    assert.equal(recoveryAllowed(input(extra)), false);
    const { request } = start(recoverConfig, extra);
    assert.equal(request.state.recovery, undefined);
    assert.equal(request.state.recoverySkipped, 'request_contract');
  });
}
test('length recovery does not use the short-stop punctuation or character threshold', () => {
  const config = cfg(recoverConfig);
  assert.equal(continuationReason(reply('x'.repeat(1000) + '.', 'length'), config), 'length');
  assert.equal(continuationReason(reply('Paris'), config), null);
  assert.equal(continuationReason(reply('Paris'), cfg({ transport: 'buffered', continuation: 'short' })), 'short_stop');
  assert.equal(continuationReason(reply('Paris.'), cfg({ transport: 'buffered', continuation: 'short' })), null);
});
for (const [label, body] of [
  ['filter', reply('partial', 'content_filter')],
  ['refusal', { ...reply('partial'), choices: [{ index: 0, message: { content: null, refusal: 'refused' }, finish_reason: 'stop' }] }],
  ['business tool', { ...reply('partial'), choices: [{ index: 0, message: { content: 'partial', tool_calls: [{}] }, finish_reason: 'tool_calls' }] }],
  ['VCP block', reply('<<<[TOOL_REQUEST]>>>\nrun', 'length')],
  ['unknown reason', reply('partial', 'error')],
]) {
  test(`does not retry ${label}`, () => {
    const { ctx } = start({ ...recoverConfig, retry_empty: true, continuation: 'short' });
    const out = receive(ctx, body);
    assert.equal(out.next, undefined);
    assert.deepEqual(out.body.choices, body.choices);
  });
}
test('bounded continuation preserves alias/identity and adds all reported usage details', () => {
  const { ctx, request } = start({ ...recoverConfig, overlap_chars: 3, nonce: 'prefix', diagnostics: true });
  const first = receive(ctx, reply('中文😀', 'length'));
  assert.equal(first.next.stream, false);
  assert.equal(first.next.body.model, 'gemini-pro');
  assert.deepEqual(first.next.body.messages.slice(0, -2), request.body.messages);
  assert.equal(first.next.body.messages.at(-2).content, '中文😀');
  const second = receive(ctx, reply('😀完成。', 'stop', { id: 'second', created: 99, usage: usage(30, 40) }));
  assert.equal(second.body.id, 'first');
  assert.equal(second.body.created, 12);
  assert.equal(second.body.model, 'gemini-pro-fc');
  assert.equal(second.body.choices[0].message.content, '中文😀完成。');
  assert.deepEqual(second.body.usage, usage(40, 60));
  assert.equal(second.body.fc_gateway.attempts, 2);
  assert.equal(second.body.fc_gateway.usage_complete, true);
});
test('no-progress continuation stops and does not turn a length truncation into success', () => {
  const { ctx } = start({ ...recoverConfig, max_continuations: 4, overlap_chars: 20 });
  receive(ctx, reply('incomplete', 'length'));
  const out = receive(ctx, reply('incomplete', 'stop'));
  assert.equal(out.next, undefined);
  assert.equal(out.body.choices[0].finish_reason, 'length');
});
test('empty retry reuses exact prepared request and respects the shared limit', () => {
  const { ctx, request } = start({ ...recoverConfig, fc_enabled: true, retry_empty: true, max_continuations: 1, nonce: 'last_user' });
  const first = receive(ctx, reply(''));
  assert.deepEqual(first.next.body, request.body);
  const second = receive(ctx, reply('part', 'length'));
  assert.equal(second.next, undefined);
  assert.equal(second.body.choices[0].finish_reason, 'length');
});
test('missing usage is explicitly marked rather than silently filled with zero', () => {
  const { ctx } = start(recoverConfig);
  receive(ctx, reply('part', 'length', { usage: undefined }));
  const out = receive(ctx, reply(' done.'));
  assert.deepEqual(out.body.usage, usage(10, 20));
  assert.equal(out.body.fc_gateway.usage_complete, false);
});
test('late refusal/filter is terminal and keeps already generated text', () => {
  const { ctx } = start({ ...recoverConfig, max_continuations: 4 });
  receive(ctx, reply('partial', 'length'));
  const out = receive(ctx, { ...reply(null, 'content_filter'), choices: [{ index: 0,
    message: { role: 'assistant', content: null, refusal: 'refused' }, finish_reason: 'content_filter' }] });
  assert.equal(out.next, undefined);
  assert.equal(out.body.choices[0].message.content, 'partial');
  assert.equal(out.body.choices[0].message.refusal, 'refused');
  assert.equal(out.body.choices[0].finish_reason, 'content_filter');
});
test('late HTTP errors retain their original payload instead of successful partial output', () => {
  const { ctx } = start(recoverConfig);
  receive(ctx, reply('partial', 'length'));
  const error = { error: { message: 'quota' } };
  assert.deepEqual(receive(ctx, error, 429), { body: JSON.stringify(error) });
});
test('unexpected multiple candidates or business tools on continuation fail closed', () => {
  for (const bad of [reply('x', 'stop', { choices: [reply('x').choices[0], reply('y').choices[0]] }),
    reply('x', 'stop', { choices: [{ message: { tool_calls: [{}] }, finish_reason: 'tool_calls' }] })]) {
    const { ctx } = start(recoverConfig);
    receive(ctx, reply('part', 'length'));
    assert.equal(receive(ctx, bad).error.status, 502);
  }
});
test('malformed non-stream JSON is never retried or converted into fake success', () => {
  const { ctx } = start(recoverConfig);
  for (const body of [{ choices: [] }, { error: { message: 'bad' } }, { choices: [{ message: { content: 'x' } }] }]) {
    const out = receive(ctx, body);
    assert.equal(out.error.status, 502);
    assert.equal(out.next, undefined);
  }
});
test('terminal stream frame keeps content and finish reason and frozen inputs are not mutated', () => {
  const { ctx } = start({}, {}, true);
  const frame = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, type: 'function', function: {
    name: '__tfa_final_answer', arguments: '{"content":"完整😀"}' } }] }, finish_reason: 'tool_calls' }] };
  const before = clone(ctx);
  const out = convertStreamEvent(freeze(ctx), freeze({ data: JSON.stringify(frame) }));
  assert.deepEqual(ctx, before);
  assert.equal(out.events[0].data.choices[0].delta.content, '完整😀');
  assert.equal(out.events[0].data.choices[0].finish_reason, 'stop');
});
test('buffered SSE restores stream protocol, refusal, tool indices and usage', () => {
  const { ctx } = start({ transport: 'buffered', fc_enabled: false }, { stream_options: { include_usage: true } }, true);
  const body = reply('中文😀');
  body.choices[0].message.refusal = null;
  body.choices[0].message.tool_calls = [{ id: 'call', type: 'function', function: { name: 'lookup', arguments: '{}' } }];
  body.choices[0].finish_reason = 'tool_calls';
  const out = receive(ctx, body);
  assert.match(out.contentType, /event-stream/);
  const frames = out.body.split('\n\n').filter(Boolean).map(s => s.slice(6));
  assert.equal(frames.pop(), '[DONE]');
  const decoded = frames.map(JSON.parse);
  assert.equal(decoded[0].choices[0].delta.tool_calls[0].index, 0);
  assert.equal(decoded.at(-1).usage.total_tokens, 30);
  assert.equal(decoded.at(-2).choices[0].finish_reason, 'tool_calls');
});
test('response thought repair occurs only with explicit marker and successful plain text', () => {
  const { ctx } = start({ transport: 'buffered', thought_repair_marker: 'BODY:' });
  const out = receive(ctx, reply('<think>x\nBODY:answer'));
  assert.equal(out.body.choices[0].message.content, '<think>x\n</think>\nBODY:answer');
  const filtered = receive(ctx, reply('<think>x\nBODY:answer', 'content_filter'));
  assert.equal(filtered.body.choices[0].message.content, '<think>x\nBODY:answer');
});
test('overlap is Unicode-aware and off means no guessing', () => {
  assert.equal(joinText('😀a', '😀abc', 2), '😀abc');
  assert.equal(joinText('哈', '哈哈。', 0), '哈哈哈。');
});
test('state cap measures UTF-8 and protects host state before upstream', () => {
  assert.equal(stateFits({ text: '中'.repeat(333300) }), true);
  assert.equal(stateFits({ text: '中'.repeat(333334) }), false);
  assert.throws(() => start(recoverConfig, { messages: [{ role: 'user', content: 'x'.repeat(1000000) }] }), /1 MiB/);
  assert.doesNotThrow(() => start({ transport: 'buffered' }, { messages: [{ role: 'user', content: 'x'.repeat(1000000) }] }));
});
test('budget zero never starts another request', () => {
  const { ctx } = start({ ...recoverConfig, max_continuations: 0, retry_empty: true });
  assert.equal(receive(ctx, reply('partial', 'length')).next, undefined);
});
test('pure recovery state survives JSON serialization between chained requests', () => {
  const config = cfg(recoverConfig);
  let state = createRecovery(input({ stream: false }));
  assert.ok(recoverCompletion(reply('part', 'length'), state, config).next);
  state = clone(state);
  assert.equal(recoverCompletion(reply(' finished.'), state, config).body.choices[0].message.content, 'part finished.');
});

test('replayed whitespace experiment does not advance to the next system message', () => {
  const body = input({ messages: [{ role: 'system', content: 'First\nSecond' }, { role: 'system', content: 'Third\nFourth' }] });
  const config = cfg({ system_whitespace: true });
  const first = requestExperiments(body, config, () => 0.3);
  assert.deepEqual(requestExperiments(clone(first), config, () => 0.7), first);
});
test('buffered long Unicode text is framed in bounded chunks without added delay or data loss', () => {
  const content = '中文😀\n'.repeat(10000);
  const frames = completionSse(reply(content), false).split('\n\n').filter(s => s && !s.includes('[DONE]')).map(s => JSON.parse(s.slice(6)));
  assert.equal(frames.map(f => f.choices[0]?.delta.content || '').join(''), content);
  assert.ok(frames.every(f => JSON.stringify(f).length < 12000));
});
test('buffered SSE carries usage for host accounting even without include_usage', () => {
  const { ctx } = start(recoverConfig, {}, true);
  receive(ctx, reply('partial', 'length'));
  const out = receive(ctx, reply(' done.'));
  const frames = out.body.split('\n\n').filter(s => s && !s.includes('[DONE]')).map(s => JSON.parse(s.slice(6)));
  assert.equal(frames.at(-1).usage.total_tokens, 60);
});
test('continuation retains reasoning text, but never feeds it into the next request', () => {
  const { ctx } = start(recoverConfig);
  const first = reply('partial', 'length');
  first.choices[0].message.reasoning_content = 'reason1';
  const next = receive(ctx, first);
  assert.equal(JSON.stringify(next.next.body).includes('reason1'), false);
  const second = reply(' done.'); second.choices[0].message.reasoning_content = 'reason2';
  const out = receive(ctx, second);
  assert.equal(out.body.choices[0].message.reasoning_content, 'reason1\n\nreason2');
});
test('continuation does not silently discard array content or annotation offsets', () => {
  for (const extra of [{ content: [{ type: 'text', text: 'x' }] }, { annotations: [{ start_index: 0, end_index: 1 }] }]) {
    const { ctx } = start(recoverConfig);
    receive(ctx, reply('partial', 'length'));
    const bad = reply('next'); Object.assign(bad.choices[0].message, extra);
    assert.equal(receive(ctx, bad).error.status, 502);
  }
});
test('partial usage objects do not claim complete accounting', () => {
  const { ctx } = start(recoverConfig);
  receive(ctx, reply('partial', 'length', { usage: { completion_tokens: 20 } }));
  const out = receive(ctx, reply(' done.'));
  assert.equal(out.body.fc_gateway.usage_complete, false);
  assert.equal(out.body.usage.prompt_tokens, 10);
});

// Whole-response framing still follows the conventional reasoning-before-answer order.
test('buffered SSE emits reasoning before visible content', () => {
  const body = reply('answer');
  body.choices[0].message.reasoning_content = 'summary';
  const frames = completionSse(body).split('\n\n').filter(s => s && !s.includes('[DONE]')).map(s => JSON.parse(s.slice(6)));
  const deltas = frames.flatMap(f => f.choices).map(c => c.delta);
  assert.ok(deltas.findIndex(d => d.reasoning_content) < deltas.findIndex(d => d.content));
});
