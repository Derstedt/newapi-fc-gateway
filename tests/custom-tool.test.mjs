import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { compileTool, DEFAULT_OUTPUT } from '../src/tool-config.js';
import { prepareBody, restoreResponse, createStreamState, restoreChunk, finishStream } from '../src/transform.js';
import { convertRequest, convertResponse } from '../src/plugin.js';
import { createContentParser, readContent, finishContent } from '../src/content-json.js';

const plain = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const input = () => ({ model: 'alpha-fc', stream: true, messages: [{ role: 'user', content: 'hello' }] });
const begin = (config = {}, body = input()) => convertRequest({ config }, { body, model: body.model, stream: body.stream });
const parameters = { type: 'object', properties: { tone: { type: 'string', enum: ['warm'] },
  text: { type: 'string', description: '完整中文回答' }, metadata: { type: 'object' } },
  required: ['text', 'tone'], additionalProperties: false };
const config = { fc_tool_name: 'deliver', fc_content_key: 'text', fc_parameters: parameters,
  fc_tool_description: 'Deliver a warm, precise answer.', fc_prompt: '调用 {{tool_name}}，在 {{content_key}} 输出正文。' };
const call = (args, name = 'deliver', index = 0) => ({ index, id: 'tool-' + index, type: 'function', function: { name, arguments: args } });
const completion = (args, reason = 'tool_calls') => ({ id: 'chat-1', model: 'alpha', choices: [{ index: 0,
  message: { role: 'assistant', content: null, tool_calls: [call(args)] }, finish_reason: reason }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
function stream(args, output, chunks = args.split('')) {
  let state = createStreamState(output), text = '';
  chunks.forEach((fragment, index) => {
    const chunk = { choices: [{ index: 0, delta: { tool_calls: [index === 0 ? call(fragment, output.name)
      : { index: 0, function: { arguments: fragment } }] }, finish_reason: null }] };
    restoreChunk(chunk, state);
    text += chunk.choices[0].delta.content || '';
    state = plain(state);
  });
  const end = { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] };
  restoreChunk(end, state);
  finishStream(state);
  return text + (end.choices[0].delta.content || '');
}
function project(json, key = 'text', roundTrip = true) {
  let state = createContentParser(key, true), text = '';
  for (const character of json) {
    text += readContent(state, character);
    if (roundTrip) state = plain(state);
  }
  finishContent(state);
  return text;
}

test('default prepared payload is identical to the 2.2.1 declaration and instruction', () => {
  const body = input();
  const prepared = prepareBody(body);
  assert.deepEqual(prepared.body, { ...body, messages: [{ role: 'system', content:
    'Write your complete user-facing final answer by calling __tfa_final_answer once.\n' +
    'The content argument is the answer itself: preserve the requested depth, language, Markdown, equations and code.\n' +
    'Use the other available tools normally when needed. Finish their work before giving the final answer.\n' +
    'Do not repeat that answer in ordinary text, and do not wait for a result from this final-answer tool.' }, ...body.messages],
    tools: [{ type: 'function', function: { name: '__tfa_final_answer',
      description: 'Deliver the complete final answer to the user. This is an output channel, not an external action.',
      parameters: { type: 'object', properties: { content: { type: 'string', description: 'The complete user-facing answer.' } }, required: ['content'], additionalProperties: false } } }],
    tool_choice: { type: 'function', function: { name: '__tfa_final_answer' } } });
  assert.deepEqual(prepared.output, DEFAULT_OUTPUT);
});

test('generated schema uses the chosen key and description; custom guidance is literal except two placeholders', () => {
  const result = prepareBody(input(), { fc_tool_name: 'deliver', fc_content_key: '正文', fc_content_description: '保留公式与代码',
    fc_prompt: '{{tool_name}} / {{content_key}} / {{unknown}} / ${not_code} / $&' });
  assert.equal(result.body.messages[0].content, 'deliver / 正文 / {{unknown}} / ${not_code} / $&');
  assert.deepEqual(result.body.tools[0].function.parameters.properties, { 正文: { type: 'string', description: '保留公式与代码' } });
  assert.equal(result.output.allowExtra, false);
  assert.equal(stream('{"正文":"中文😀"}', result.output), '中文😀');
});

test('custom schema replaces the generated schema without mutation or hidden description overrides', () => {
  const options = freeze({ ...config, fc_content_description: 'not injected' });
  const body = freeze(input());
  const result = prepareBody(body, options);
  assert.deepEqual(result.body.tools[0].function.parameters, parameters);
  assert.equal(result.body.tools[0].function.description, options.fc_tool_description);
  assert.equal(result.body.messages[0].content, '调用 deliver，在 text 输出正文。');
  assert.deepEqual(result.output, { name: 'deliver', contentKey: 'text', allowExtra: true });
  assert.deepEqual(body, input());
});

test('guidance can be disabled without disabling FC, or appended with a chosen role', () => {
  const off = prepareBody(input(), { ...config, fc_prompt_enabled: false });
  assert.deepEqual(off.body.messages, input().messages);
  assert.equal(off.body.tools[0].function.name, 'deliver');
  const append = prepareBody(input(), { ...config, fc_prompt_role: 'user', fc_prompt_position: 'append' });
  assert.deepEqual(append.body.messages.slice(0, -1), input().messages);
  assert.equal(append.body.messages.at(-1).role, 'user');
  assert.equal(append.body.messages.at(-1).content, '调用 deliver，在 text 输出正文。');
});

test('explicit caller contracts and disabled FC bypass even malformed saved tool configuration', () => {
  for (const extra of [{ tool_choice: 'none' }, { tool_choice: { type: 'function', function: { name: 'search' } } },
    { functions: [] }, { response_format: { type: 'json_object' } }, { modalities: ['audio'] }]) {
    const body = { ...input(), ...extra };
    assert.deepEqual(prepareBody(body, { fc_parameters: { bad: true } }), { body, active: false });
  }
  for (const off of [{ enabled: false }, { fc_enabled: false }]) {
    const result = begin({ ...off, fc_parameters: { bad: true } });
    assert.equal(result.state.active, false);
  }
});

test('custom name collision leaves the business tool unchanged instead of intercepting it', () => {
  const tools = [call('{}')];
  const body = { ...input(), tools };
  assert.deepEqual(prepareBody(body, config), { body, active: false });
});

test('invalid names, field types and extraction contracts fail before upstream', () => {
  for (const [key, value] of [['fc_tool_name', 'two words'], ['fc_tool_name', 'x'.repeat(65)],
    ['fc_content_key', ''], ['fc_content_key', '😀'.repeat(129)], ['fc_prompt_enabled', 'false'],
    ['fc_prompt_role', 'assistant'], ['fc_prompt_position', 'middle'], ['fc_parameters', null], ['fc_parameters', []],
    ['fc_prompt', 'x'.repeat(32769)]]) {
    assert.throws(() => begin({ ...config, [key]: value }), /Invalid fc_/);
  }
  for (const schema of [{ type: 'array' }, { type: 'object' },
    { type: 'object', properties: { text: { type: 'number' } }, required: ['text'] },
    { type: 'object', properties: { text: { type: 'string' } }, required: [] },
    { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
    { type: 'object', properties: { text: { type: 'string' } }, required: ['text', 'missing'] }]) {
    assert.throws(() => begin({ ...config, fc_parameters: schema }), /top-level string/);
  }
});

test('custom settings remain channel-local and stable across equivalent requests', () => {
  assert.deepEqual(begin(config), begin(plain(config)));
  assert.deepEqual(begin().body.tools[0].function.name, '__tfa_final_answer');
  assert.deepEqual(begin({ fc_tool_name: 'other' }).body.tools[0].function.name, 'other');
});

test('custom declaration is placed before the existing cache marker without changing other tools', () => {
  const tool = name => ({ type: 'function', function: { name, parameters: { type: 'object' } } });
  const tools = [tool('first'), { ...tool('cached'), cache_control: { type: 'ephemeral', ttl: '1h' } }];
  const result = prepareBody(freeze({ ...input(), tools }), config);
  assert.deepEqual(result.body.tools.map(t => t.function.name), ['first', 'deliver', 'cached']);
  assert.deepEqual(result.body.tools[2], tools[1]);
});

test('extra parameters before and after the answer are skipped at every possible split', () => {
  const output = compileTool(config).output;
  const json = JSON.stringify({ tone: 'warm', metadata: { text: 'not the answer', a: [1, -1.5e24, true, null, { x: '"\\' }] },
    text: '## 正文\n😀 $\\ \t', after: [false, {}] });
  for (let at = 0; at <= json.length; at++) assert.equal(stream(json, output, [json.slice(0, at), json.slice(at)]), JSON.parse(json).text);
});

test('projection emits answer characters before later metadata or closing JSON arrives', () => {
  const parser = createContentParser('text', true);
  assert.equal(readContent(parser, '{"tone":"warm","text":"开始'), '开始');
  assert.equal(readContent(parser, '\\uD83D'), '');
  assert.equal(readContent(parser, '\\uDE00","meta":['), '😀');
  assert.throws(() => finishContent(parser), /incomplete/);
  assert.equal(readContent(parser, '42,true,null]}'), '');
  finishContent(parser);
});

test('escaped and unusual answer keys are matched by JSON identity, not byte spelling', () => {
  for (const key of ['text', 'a"b', 'a\\b', 'a.b', '__proto__', '正文😀']) {
    const json = JSON.stringify({ [key]: 'answer', nested: { [key]: 'ignore' } });
    assert.equal(project(json, key), 'answer');
  }
  assert.equal(project('{"te\\u0078t":"answer"}'), 'answer');
});

for (const bad of ['{"text":"a","te\\u0078t":"b"}', '{"meta":{"text":"nested only"}}',
  '{"text":null}', '{"text":{}}', '{"text":[]}', '{"text":2}', '{"text":"x","x":[,1]}',
  '{"text":"x","x":[1,]}', '{"text":"x","x":{"a":1,}}', '{"text":"x","x":00}',
  '{"text":"x","x":1.}', '{"text":"x","x":1e}', '{"text":"x","x":1e+}',
  '{"text":"x","x":truex}', '{"text":"x","x":"\\q"}', '{"text":"x"}{}']) {
  test('custom projection rejects malformed or ambiguous arguments: ' + bad, () => {
    assert.throws(() => project(bad), /final-answer JSON/);
  });
}

test('projection has bounded state even for long skipped keys, strings and numbers', () => {
  const parser = createContentParser('text', true);
  readContent(parser, '{"');
  for (let i = 0; i < 100; i++) readContent(parser, 'k'.repeat(1000));
  readContent(parser, '":"');
  for (let i = 0; i < 100; i++) readContent(parser, 'x'.repeat(1000));
  readContent(parser, '","n":1');
  for (let i = 0; i < 100; i++) readContent(parser, '1'.repeat(1000));
  assert.ok(JSON.stringify(parser).length < 600);
  assert.equal(readContent(parser, ',"text":"ok"}'), 'ok');
  finishContent(parser);
});

test('projection depth limit is explicit and shallow nested metadata remains supported', () => {
  assert.equal(project('{"text":"ok","a":' + '['.repeat(100) + '0' + ']'.repeat(100) + '}'), 'ok');
  assert.throws(() => project('{"text":"ok","a":' + '['.repeat(128)), /nesting/);
});

test('seeded generated JSON matches JSON.parse across stringwise serialized states', () => {
  let seed = 731;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const primitive = () => [null, true, false, -234.12e-25, 0, 3.14e12, '中😀\\\n"text', ''][Math.floor(random() * 8)];
  const value = depth => depth === 0 || random() < 0.4 ? primitive() : random() < 0.5
    ? Array.from({ length: Math.floor(random() * 4) }, () => value(depth - 1))
    : { text: value(depth - 1), other: value(depth - 1) };
  for (let i = 0; i < 300; i++) {
    const root = { before: value(3), text: `正文${i}😀\n\\"`, after: value(3) };
    const json = JSON.stringify(root);
    assert.equal(project(json), JSON.parse(json).text);
  }
});

test('JSON response restores only the custom final tool and keeps a legacy-name business tool', () => {
  const body = completion('{"tone":"warm","text":"正文","metadata":{}}');
  body.choices[0].message.tool_calls.push(call('{}', '__tfa_final_answer', 1));
  restoreResponse(body, compileTool(config).output);
  assert.equal(body.choices[0].message.content, '正文');
  assert.equal(body.choices[0].message.tool_calls[0].function.name, '__tfa_final_answer');
  assert.equal(body.choices[0].finish_reason, 'tool_calls');
});

test('stream custom tool names may split and remain prefixes of business names', () => {
  const state = createStreamState(compileTool(config).output);
  const first = { choices: [{ index: 0, delta: { tool_calls: [call('', 'deli', 0), call('', 'deliver', 1)] } }] };
  restoreChunk(first, state);
  const second = { choices: [{ index: 0, delta: { tool_calls: [
    { index: 0, function: { name: 'ver', arguments: '{"text":"yes"}' } },
    { index: 1, function: { name: '_search', arguments: '{"q":"test"}' } },
  ] }, finish_reason: 'tool_calls' }] };
  restoreChunk(second, state);
  assert.equal(second.choices[0].delta.content, 'yes');
  assert.equal(second.choices[0].finish_reason, 'tool_calls');
  assert.equal(second.choices[0].delta.tool_calls.map(p => p.function?.name || '').join(''), 'deliver_search');
  assert.ok(second.choices[0].delta.tool_calls.every(p => p.index === 0));
});

test('simultaneous candidates and final tools have independent selected strings', () => {
  const state = createStreamState(compileTool(config).output);
  const chunk = { choices: [0, 1].map(index => ({ index, delta: { tool_calls: [
    call('{"text":"A' + index, 'deliver', 0), call('{"text":"B' + index + '"}', 'deliver', 1)] }, finish_reason: null })) };
  restoreChunk(chunk, state);
  assert.deepEqual(chunk.choices.map(c => c.delta.content), ['A0', 'A1']);
  const last = { choices: [0, 1].map(index => ({ index,
    delta: { tool_calls: [{ index: 0, function: { arguments: '"}' } }] }, finish_reason: 'tool_calls' })) };
  restoreChunk(last, state);
  assert.deepEqual(last.choices.map(c => c.delta.content), ['B0', 'B1']);
});

test('request state freezes the decoder contract despite later channel configuration changes', () => {
  const prepared = begin(config);
  const result = convertResponse({ state: freeze(plain(prepared.state)), config: { fc_tool_name: 'changed' } },
    { status: 200, body: JSON.stringify(completion('{"text":"correct","tone":"warm"}')) });
  assert.equal(result.body.choices[0].message.content, 'correct');
  assert.equal(result.body.model, 'alpha-fc');
  assert.ok(!JSON.stringify(prepared.state).includes(config.fc_tool_description));
});

test('buffered continuation reuses declaration and uses separately configured continuation guidance', () => {
  const settings = { ...config, transport: 'buffered', continuation: 'truncated', continuation_prompt: '直接续上前文，保持公式格式。' };
  const prepared = begin(settings);
  const next = convertResponse({ state: plain(prepared.state) }, { status: 200,
    body: JSON.stringify(completion('{"text":"证明第一段', 'length')) });
  assert.equal(next.next.body.messages.at(-1).content, settings.continuation_prompt);
  assert.deepEqual(next.next.body.tools, prepared.body.tools);
  assert.equal(next.state.output.name, 'deliver');
  const result = convertResponse({ state: plain(next.state) }, { status: 200,
    body: JSON.stringify(completion('{"text":"第二段","tone":"warm"}')) });
  assert.equal(result.contentType, 'text/event-stream; charset=utf-8');
  assert.match(result.body, /证明第一段第二段/);
  assert.doesNotMatch(result.body, /function|deliver/);
});

test('empty retries do not inject continuation guidance and filters/refusals do not retry', () => {
  const prepared = begin({ ...config, transport: 'buffered', retry_empty: true, continuation: 'short' });
  const empty = convertResponse({ state: plain(prepared.state) }, { status: 200, body: JSON.stringify(completion('{"text":""}')) });
  assert.deepEqual(empty.next.body, prepared.body);
  for (const [reason, refusal] of [['content_filter', null], ['stop', 'declined']]) {
    const body = { model: 'alpha', choices: [{ index: 0, message: { content: '', refusal }, finish_reason: reason }] };
    const result = convertResponse({ state: plain(prepared.state) }, { status: 200, body: JSON.stringify(body) });
    assert.equal(result.next, undefined);
  }
});

test('normal final calls require a complete selected value while length/filtered truncation preserve partial text', () => {
  for (const reason of ['length', 'content_filter']) {
    const body = completion('{"meta":[],"text":"部分\\uD8', reason);
    restoreResponse(body, compileTool(config).output);
    assert.equal(body.choices[0].message.content, '部分');
    assert.equal(body.choices[0].finish_reason, reason);
  }
  assert.throws(() => restoreResponse(completion('{"text":"部分'), compileTool(config).output), /incomplete/);
});

test('built plugin supports custom schema in an isolated VM and serialized stream hooks', () => {
  const source = readFileSync(new URL('../dist/newapi-fc.plugin.js', import.meta.url), 'utf8');
  const plugin = vm.runInNewContext(source.replace(/^export /gm, '') + '\n({convertRequest,convertStreamEvent})');
  let state = plain(plugin.convertRequest({ config }, { body: input(), model: 'alpha-fc', stream: true }).state);
  const args = '{"metadata":[true,42],"text":"正文😀","tone":"warm"}';
  let text = '';
  for (let i = 0; i < args.length; i++) {
    const chunk = { choices: [{ index: 0, delta: { tool_calls: [i === 0 ? call(args[i]) : { index: 0, function: { arguments: args[i] } }] }, finish_reason: null }] };
    const result = plugin.convertStreamEvent({ state, config: {} }, { data: JSON.stringify(chunk) });
    assert.equal(result.error, undefined);
    text += result.events[0].data.choices[0].delta.content || '';
    state = plain(result.state);
  }
  assert.equal(text, '正文😀');
  const end = plugin.convertStreamEvent({ state }, { data: JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) });
  assert.equal(end.events[0].data.choices[0].finish_reason, 'stop');
});

test('request experiments preserve the custom guidance message verbatim', () => {
  for (const role of ['system', 'user']) {
    const prompt = 'Use a precise style.\nPreserve every formula.';
    const result = begin({ ...config, fc_prompt: prompt, fc_prompt_role: role, fc_prompt_position: 'append',
      system_whitespace: true, nonce: 'last_user' });
    assert.deepEqual(result.body.messages.at(-1), { role, content: prompt });
    assert.match(result.body.messages[0].content, /fc-gateway:nonce=/);
  }
});


test('ordinary stream state keeps the extraction contract, not long prompts or schemas', () => {
  const result = begin({ ...config, fc_prompt: 'guide'.repeat(6000), fc_tool_description: 'd'.repeat(16000),
    continuation_prompt: 'c'.repeat(16000),
    fc_parameters: { ...parameters, description: 'schema'.repeat(10000) } });
  assert.ok(JSON.stringify(result.state).length < 2000);
  assert.equal(result.state.controls.continuation_prompt, undefined);
  assert.deepEqual(result.state.output, { name: 'deliver', contentKey: 'text', allowExtra: true });
});
