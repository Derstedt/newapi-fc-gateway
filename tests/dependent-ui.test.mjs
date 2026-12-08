import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveSettings } from '../src/config-fields.js';
import { channelConfig, channelSettings } from '../src/channel-config.js';
import { compileTool } from '../src/tool-config.js';
import { stabilityConfig } from '../src/stability.js';
import { prepareBody } from '../src/transform.js';
import { convertRequest, convertResponse } from '../src/plugin.js';

const fields = channelConfig.properties;
const defaults = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.default]));
const visible = (key, config = {}) => Object.entries(fields[key].visibleWhen || {}).every(([parent, values]) =>
  values.includes(config[parent] === undefined ? defaults[parent] : config[parent]));
const body = { model: 'alpha-fc', stream: true, messages: [{ role: 'user', content: 'Explain.' }] };
const begin = config => convertRequest({ config }, { model: body.model, body, stream: true });
const schema = { type: 'object', properties: { text: { type: 'string', description: 'JSON description' },
  tone: { type: 'string' } }, required: ['text'], additionalProperties: false };
const bufferedSaved = { transport: 'buffered', continuation: 'short', retry_empty: true,
  short_response_chars: 80, overlap_chars: 10, thought_repair_marker: '<answer>', continuation_prompt: 'Continue precisely.' };
const toolSaved = { fc_parameters_mode: 'json', fc_content_key: 'text', fc_content_description: 'Field description',
  fc_parameters: schema, fc_prompt: 'Use {{tool_name}} / {{content_key}}.', fc_prompt_role: 'user', fc_prompt_position: 'append' };

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

test('each dependent field repeats all ancestor predicates; host visibility is not recursive', () => {
  for (const [key, field] of Object.entries(fields)) {
    for (const parent of Object.keys(field.visibleWhen || {})) {
      assert.notEqual(key, parent);
      for (const [ancestor, allowed] of Object.entries(fields[parent].visibleWhen || {})) {
        assert.ok(field.visibleWhen[ancestor]?.every(value => allowed.includes(value)), `${key} omits ${ancestor}`);
      }
    }
  }
});

test('processing off hides every processing descendant but keeps independent alias controls', () => {
  for (const key of Object.keys(fields)) {
    if (['enabled', 'publish_aliases', 'models', 'exclude', 'prefix', 'suffix_enabled', 'suffix'].includes(key)) {
      assert.equal(visible(key, { enabled: false }), true, key);
    } else assert.equal(visible(key, { enabled: false, ...toolSaved, ...bufferedSaved }), false, key);
  }
  const request = begin(freeze({ enabled: false, ...toolSaved, ...bufferedSaved, sampling_jitter: 'old invalid value' }));
  assert.deepEqual(request.body, { ...body, model: 'alpha' });
  assert.equal(request.stream, true);
});

test('FC off hides all tool editors, instruction fields and business-tool strategy', () => {
  const config = { ...toolSaved, fc_enabled: false };
  for (const key of Object.keys(fields).filter(key => key.startsWith('fc_') && key !== 'fc_enabled').concat('with_tools')) {
    assert.equal(visible(key, config), false, key);
  }
  assert.equal(visible('transport', config), true);
  assert.equal(begin({ ...config, with_tools: 'invalid hidden choice', fc_parameters: { bad: true } }).state.active, false);
});

test('guidance off hides and ignores invalid retained text/role/position without disabling FC', () => {
  const config = freeze({ ...toolSaved, fc_prompt_enabled: false, fc_prompt: false, fc_prompt_role: 'assistant', fc_prompt_position: 'bad' });
  for (const key of ['fc_prompt', 'fc_prompt_role', 'fc_prompt_position']) assert.equal(visible(key, config), false);
  const request = begin(config);
  assert.equal(request.state.active, true);
  assert.deepEqual(request.body.messages, body.messages);
  assert.equal(config.fc_prompt_role, 'assistant');
});

test('screenshot regression: preserve ignores all saved recovery options and keeps real-time transport', () => {
  const config = freeze({ ...bufferedSaved, transport: 'preserve' });
  const request = begin(config);
  assert.equal(request.stream, true);
  assert.equal(request.body.stream, true);
  assert.equal(request.state.recovery, undefined);
  assert.equal(request.state.controls.continuation, 'off');
  assert.equal(request.state.controls.retry_empty, false);
  assert.equal(request.state.controls.thought_repair_marker, '');
  for (const key of ['max_continuations', 'continuation', 'retry_empty', 'short_response_chars', 'overlap_chars', 'continuation_prompt', 'thought_repair_marker']) {
    assert.equal(visible(key, config), false, key);
  }
  const result = convertResponse({ state: request.state }, { status: 200, body: JSON.stringify({ model: 'alpha',
    choices: [{ index: 0, message: { role: 'assistant', content: '<think>unfinished\n<answer>body' }, finish_reason: 'length' }] }) });
  assert.equal(result.next, undefined);
  assert.equal(result.body.choices[0].message.content, '<think>unfinished\n<answer>body');
  const restored = begin({ ...config, transport: 'buffered' });
  assert.equal(restored.stream, false);
  assert.ok(restored.state.recovery);
  assert.equal(restored.state.controls.continuation, 'short');
  assert.equal(restored.state.controls.thought_repair_marker, '<answer>');
});

test('inactive malformed controls do not block preserve; activating their branch still validates', () => {
  for (const key of ['max_continuations', 'continuation', 'retry_empty', 'thought_repair_marker']) {
    assert.doesNotThrow(() => begin({ [key]: [] }));
    assert.throws(() => begin({ transport: 'buffered', [key]: [] }), new RegExp(key));
  }
});

test('budget, policy and threshold matrix matches runtime activation', () => {
  for (const enabled of [false, true]) for (const transport of ['preserve', 'buffered'])
    for (const max_continuations of [0, 1, 8]) for (const continuation of ['off', 'truncated', 'short']) {
      const config = { ...bufferedSaved, enabled, transport, max_continuations, continuation };
      const controls = stabilityConfig(config);
      const budget = enabled && transport === 'buffered' && max_continuations > 0;
      assert.equal(visible('continuation', config), budget);
      assert.equal(visible('retry_empty', config), budget);
      assert.equal(visible('overlap_chars', config), budget && continuation !== 'off');
      assert.equal(visible('continuation_prompt', config), budget && continuation !== 'off');
      assert.equal(visible('short_response_chars', config), budget && continuation === 'short');
      assert.equal(controls.continuation, budget ? continuation : 'off');
      assert.equal(controls.overlap_chars, budget && continuation !== 'off' ? 10 : 0);
      assert.equal(controls.short_response_chars, budget && continuation === 'short' ? 80 : 300);
      assert.equal(visible('thought_repair_marker', config), enabled && transport === 'buffered');
    }
});

test('budget zero disables retries but leaves independent explicit marker repair available', () => {
  const request = begin({ ...bufferedSaved, max_continuations: 0 });
  assert.equal(request.state.recovery, undefined);
  assert.equal(request.state.controls.continuation, 'off');
  assert.equal(request.state.controls.retry_empty, false);
  assert.equal(request.state.controls.thought_repair_marker, '<answer>');
});

test('ordinary fields and complete JSON editors never appear together', () => {
  for (const fc_parameters_mode of ['legacy', 'fields', 'json']) {
    const config = { ...toolSaved, fc_parameters_mode };
    assert.equal(visible('fc_content_description', config), fc_parameters_mode === 'fields');
    assert.equal(visible('fc_parameters', config), fc_parameters_mode === 'json');
    for (const key of ['fc_tool_name', 'fc_tool_description', 'fc_content_key']) assert.equal(visible(key, config), true);
  }
});

test('fields mode ignores even an invalid saved JSON schema before validation', () => {
  for (const fc_parameters of [schema, { bad: true }, null, 'bad']) {
    const config = freeze({ ...toolSaved, fc_parameters_mode: 'fields', fc_parameters });
    const compiled = compileTool(config);
    assert.deepEqual(compiled.tool.function.parameters, { type: 'object', properties: { text: { type: 'string', description: 'Field description' } },
      required: ['text'], additionalProperties: false });
    assert.equal(config.fc_parameters, fc_parameters);
  }
});

test('JSON mode ignores ordinary description and never merges it into the selected schema', () => {
  const config = freeze({ ...toolSaved, fc_content_description: false });
  const request = begin(config);
  assert.deepEqual(request.body.tools[0].function.parameters, schema);
  const output = convertResponse({ state: JSON.parse(JSON.stringify(request.state)) }, { status: 200, body: JSON.stringify({ model: 'alpha', choices: [{
    index: 0, message: { role: 'assistant', tool_calls: [{ type: 'function', function: { name: '__tfa_final_answer', arguments: '{"tone":"warm","text":"正文😀"}' } }] },
    finish_reason: 'tool_calls' }] }) });
  assert.equal(output.body.choices[0].message.content, '正文😀');
});

test('explicit JSON mode requires a complete schema instead of reverting to hidden ordinary fields', () => {
  for (const fc_parameters of [undefined, {}, { type: 'object' }]) {
    assert.throws(() => begin({ ...toolSaved, fc_parameters }), /top-level string/);
  }
  for (const fc_parameters_mode of [null, '', 'other', false]) {
    assert.throws(() => begin({ fc_parameters_mode }), /fc_parameters_mode/);
  }
});

test('legacy/default channels retain either stored custom parameters or generated descriptions', () => {
  for (const config of [{}, { fc_content_key: 'text', fc_content_description: 'old text' },
    { fc_content_key: 'text', fc_parameters: schema }]) {
    assert.deepEqual(prepareBody(body, config), prepareBody(body, { ...config, fc_parameters_mode: 'legacy' }));
    const mode = config.fc_parameters ? 'json' : 'fields';
    assert.deepEqual(prepareBody(body, config), prepareBody(body, { ...config, fc_parameters_mode: mode }));
  }
  assert.deepEqual(begin(defaults), begin({}));
});

test('switching parameter editors retains both sources and restores each when selected again', () => {
  const saved = freeze(toolSaved);
  const json = compileTool(saved).tool.function.parameters;
  assert.equal(compileTool({ ...saved, fc_parameters_mode: 'fields' }).tool.function.parameters.properties.text.description, 'Field description');
  assert.deepEqual(compileTool({ ...saved, fc_parameters_mode: 'json' }).tool.function.parameters, json);
  assert.equal(saved.fc_parameters, schema);
});

test('alias switches ignore hidden values but processing master never hides active alias mapping', () => {
  const saved = freeze({ publish_aliases: false, models: null, exclude: null, prefix: null, suffix: null, suffix_enabled: false });
  assert.deepEqual(channelSettings(saved).models, []);
  for (const key of ['models', 'exclude', 'prefix', 'suffix_enabled', 'suffix']) assert.equal(visible(key, saved), false);
  assert.equal(channelSettings({ prefix: 'fc/', suffix_enabled: false, suffix: null }).suffix, '');
  assert.throws(() => channelSettings({ prefix: 'fc/', suffix_enabled: true, suffix: null }), /suffix/);
});

test('effective settings do not mutate caller input or evaluate strings as expressions', () => {
  const config = freeze({ ...bufferedSaved, transport: 'preserve' });
  assert.equal(effectiveSettings(config, fields).continuation, 'off');
  assert.equal(config.continuation, 'short');
  assert.equal(effectiveSettings({ enabled: false, with_tools: 'bad' }, { with_tools: fields.with_tools }, { enabled: true, fc_enabled: true }).with_tools, 'required');
});
