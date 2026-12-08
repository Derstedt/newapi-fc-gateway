import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { channelConfig, channelSettings } from '../src/channel-config.js';
import { stabilityProperties, stabilityConfig } from '../src/stability.js';
import { meta, convertRequest, convertResponse } from '../src/plugin.js';

const fields = channelConfig.properties;
const defaults = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.default]));
const names = ['enabled', 'publish_aliases', 'models', 'exclude', 'prefix', 'suffix_enabled', 'suffix',
  'fc_enabled', 'with_tools', 'cache_layout', 'fc_parameters_mode', 'fc_tool_name', 'fc_tool_description', 'fc_content_key',
  'fc_content_description', 'fc_parameters', 'fc_prompt_enabled', 'fc_prompt', 'fc_prompt_role', 'fc_prompt_position',
  'fc_input_mode', 'fc_input_name', 'fc_input_description', 'fc_input_prompt',
  'transport', 'max_continuations', 'continuation', 'retry_empty', 'short_response_chars', 'overlap_chars',
  'continuation_prompt', 'thought_repair_marker', 'nonce', 'system_whitespace', 'sampling_jitter',
  'disable_provider_fallbacks', 'diagnostics'];
const request = model => ({ model, stream: true,
  body: { model, stream: true, messages: [{ role: 'user', content: 'hello' }], temperature: 0, top_p: 0 } });
const catalog = config => convertResponse({ path: '/v1/models', config, state: null }, {
  status: 200, body: JSON.stringify({ data: [{ id: 'gemini-a' }, { id: 'gemini-bad' }, { id: 'other' }] }),
});

test('the channel manifest exposes every runtime setting as a native field, in a stable order', () => {
  assert.equal(meta.channelConfig, channelConfig);
  assert.deepEqual(Object.keys(fields), names);
  for (const [key, field] of Object.entries(stabilityProperties)) assert.equal(fields[key], field);
  assert.equal(meta.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
});

for (const key of names) {
  test(`panel field ${key} has bilingual help, a typed default and supported native metadata`, () => {
    const field = fields[key];
    for (const locale of ['zh', 'en']) {
      assert.ok(field.title[locale].trim());
      assert.ok(field.description[locale].trim());
    }
    assert.equal(typeof field.default, ['array', 'object'].includes(field.type) ? 'object'
      : field.type === 'integer' ? 'number' : field.type);
    if (field.enum) {
      assert.ok(field.enum.includes(field.default));
      assert.equal(field.enumTitles.length, field.enum.length);
      for (const label of field.enumTitles) assert.ok(label.en && label.zh);
    }
    if (['integer', 'number'].includes(field.type)) {
      assert.ok(field.minimum <= field.default && field.default <= field.maximum);
      assert.ok(field.examples.length);
    }
    // Only supported native display predicates; every reference names a real scalar field.
    for (const [parent, allowed] of Object.entries(field.visibleWhen || {})) {
      assert.ok(fields[parent]);
      assert.ok(Array.isArray(allowed) && allowed.length > 0);
      assert.ok(allowed.every(value => ['string', 'number', 'boolean'].includes(typeof value)));
    }
    for (const name of Object.keys(field)) {
      assert.ok(['type', 'title', 'description', 'default', 'enum', 'enumTitles', 'minimum', 'maximum',
        'minLength', 'maxLength', 'pattern', 'format', 'examples', 'unit', 'items', 'visibleWhen'].includes(name), `${key}.${name}`);
    }
  });
}

test('schema defaults and unset legacy channel settings produce the same request', () => {
  assert.deepEqual(convertRequest({ config: defaults }, request('gemini-a-fc')),
    convertRequest({ config: {} }, request('gemini-a-fc')));
});

test('prefix-only aliases use the explicit suffix switch without discarding the saved suffix', () => {
  const config = Object.freeze({ prefix: 'fc/', suffix: '-saved', suffix_enabled: false, models: ['gemini-*'], exclude: ['*-bad'] });
  assert.deepEqual(catalog(config).body.data.map(m => m.id), ['fc/gemini-a']);
  assert.equal(convertRequest({ config }, request('fc/gemini-a')).body.model, 'gemini-a');
  assert.equal(config.suffix, '-saved');
  assert.deepEqual(catalog({ ...config, suffix_enabled: true }).body.data.map(m => m.id), ['fc/gemini-a-saved']);
});

test('publication can be disabled without changing stored model rules or processing controls', () => {
  const config = Object.freeze({ publish_aliases: false, models: ['gemini-*'], enabled: false });
  assert.deepEqual(catalog(config).body.data, []);
  assert.throws(() => convertRequest({ config }, request('gemini-a-fc')), /alias/);
  assert.deepEqual(catalog({ ...config, publish_aliases: true }).body.data.map(m => m.id), ['gemini-a-fc', 'gemini-bad-fc']);
});

test('existing explicit empty suffixes and model lists still work without new switches', () => {
  assert.deepEqual(catalog({ models: [] }).body.data, []);
  assert.equal(convertRequest({ config: { prefix: 'fc/', suffix: '' } }, request('fc/gemini-a')).body.model, 'gemini-a');
});

test('panel false, zero and decimal values are not replaced by truthy defaults', () => {
  const config = { enabled: true, fc_enabled: false, transport: 'buffered', continuation: 'truncated',
    max_continuations: 0, overlap_chars: 0, sampling_jitter: 0.002, retry_empty: false };
  const result = convertRequest({ config }, request('gemini-a-fc'));
  assert.equal(result.state.active, false);
  assert.equal(result.state.recovery, undefined);
  assert.equal(result.state.controls.max_continuations, 0);
  assert.equal(result.state.controls.overlap_chars, 0);
  assert.equal(result.state.controls.retry_empty, false);
  assert.equal(result.state.controls.sampling_jitter, 0.002);
  assert.equal(result.body.temperature, 0);
  assert.equal(result.body.top_p, 0);
});

test('disabling processing bypasses saved buffered settings without clearing them', () => {
  const config = { enabled: false, fc_enabled: true, transport: 'buffered', continuation: 'short',
    retry_empty: true, nonce: 'prefix', thought_repair_marker: '<answer>' };
  const req = request('gemini-a-fc');
  const result = convertRequest({ config }, req);
  assert.deepEqual(result.body, { ...req.body, model: 'gemini-a' });
  assert.equal(result.stream, true);
});

test('new switches reject invalid types and empty affixes still have a clear error', () => {
  for (const key of ['publish_aliases', 'suffix_enabled']) {
    for (const value of [null, 'false', 0, []]) assert.throws(() => channelSettings({ [key]: value }), /boolean/);
  }
  assert.throws(() => channelSettings({ suffix_enabled: false }), /both be empty/);
});

test('marker length matches the host Unicode-character limit instead of UTF-16 length', () => {
  assert.equal(stabilityConfig({ transport: 'buffered', thought_repair_marker: '😀'.repeat(256) }).thought_repair_marker.length, 512);
  assert.throws(() => stabilityConfig({ transport: 'buffered', thought_repair_marker: '😀'.repeat(257) }), /thought_repair_marker/);
});
