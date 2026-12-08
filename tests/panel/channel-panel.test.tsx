// Runs inside the pinned New API checkout, using its real form and serializer.
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FormProvider, useForm } from 'react-hook-form'
import { afterEach, expect, test, vi } from 'vitest'
import { fromRequestPluginConfigDraft } from '@/features/task-plugins/lib/request-plugins'
import type { RequestPluginConfigSchema } from '@/features/task-plugins/types'
import { CHANNEL_FORM_DEFAULT_VALUES, type ChannelFormValues } from '../../lib/channel-form'
import { ChannelPluginConfigFields } from '../drawers/channel-plugin-config-fields'
// CI copies the rebuilt plugin alongside this test; no replacement UI is used.
import { meta, convertRequest, convertResponse } from './fc-gateway.plugin.js'

vi.mock('@/lib/lobe-icon', () => ({ getLobeIcon: () => <span /> }))

const schema = meta.channelConfig as RequestPluginConfigSchema
const fields = schema.properties
const title = (key: string) => (fields[key].title as { en: string }).en
const full = {
  enabled: true, publish_aliases: true, models: ['gemini-*', 'claude-*'], exclude: ['gemini-bad'],
  fc_prompt_enabled: true, prefix: 'panel/', suffix_enabled: true, suffix: '-ui', fc_enabled: true, with_tools: 'auto',
  transport: 'buffered', continuation: 'short', retry_empty: true, max_continuations: 2,
  short_response_chars: 128, overlap_chars: 12, nonce: 'last_user', system_whitespace: true,
  sampling_jitter: 0.002, disable_provider_fallbacks: true, thought_repair_marker: '<answer>', diagnostics: true,
}
let form: ReturnType<typeof useForm<ChannelFormValues>>
function Harness({ config = {} }: { config?: Record<string, unknown> }) {
  form = useForm<ChannelFormValues>({ defaultValues: { ...CHANNEL_FORM_DEFAULT_VALUES, plugin_config: config } })
  return <FormProvider {...form}><ChannelPluginConfigFields pluginKey={meta.key}
    schema={schema} models={['gemini-a', 'gemini-bad', 'claude-a']} /></FormProvider>
}
function submitted() {
  const draft = form.getValues('plugin_config_draft')
  return draft ? fromRequestPluginConfigDraft(schema, draft) : { config: form.getValues('plugin_config'), errors: {} }
}
function saved() {
  const result = submitted()
  expect(result.errors).toEqual({})
  return JSON.parse(JSON.stringify(result.config))
}
function control(key: string) {
  const field = fields[key]
  const role = field.type === 'boolean' ? 'switch' : field.enum ? 'combobox'
    : ['number', 'integer'].includes(field.type) ? 'spinbutton' : 'textbox'
  return screen.getByRole(role, { name: title(key), exact: true })
}
async function edit(user: ReturnType<typeof userEvent.setup>, key: string, value: unknown) {
  const field = fields[key]
  const input = control(key)
  if (field.type === 'boolean') {
    if ((input.getAttribute('aria-checked') === 'true') !== value) await user.click(input)
  } else if (field.enum) {
    const index = field.enum.indexOf(value as string)
    const label = (field.enumTitles![index] as { en: string }).en
    await user.click(input)
    await user.click(await screen.findByRole('option', { name: label, exact: true }))
  } else {
    await user.clear(input)
    const text = Array.isArray(value) ? value.join('\n') : String(value)
    if (text) await user.type(input, text)
  }
}
function begin(config: Record<string, unknown>, extra = {}, model = 'panel/gemini-a-ui') {
  const body = { model, stream: true, messages: [{ role: 'user', content: 'hello' }], temperature: 0, top_p: 0, ...extra }
  return convertRequest({ config }, { body, model, stream: true })
}
function models(config: Record<string, unknown>) {
  const result = convertResponse({ path: '/v1/models', config, state: null }, { status: 200,
    body: JSON.stringify({ data: [{ id: 'gemini-a' }, { id: 'gemini-bad' }, { id: 'claude-a' }] }) })
  expect(result.error).toBeUndefined()
  return result.body.data.map((item: { id: string }) => item.id)
}
afterEach(cleanup)

for (const key of Object.keys(full)) {
  test(`native panel renders an editable ${key} control with its persisted value`, () => {
    render(<Harness config={full} />)
    const input = control(key)
    expect(input).not.toBeDisabled()
    const field = fields[key]
    const value = full[key as keyof typeof full]
    if (field.type === 'boolean') expect(input).toHaveAttribute('aria-checked', String(value))
    else if (field.enum) {
      const caption = field.enumTitles![field.enum.indexOf(value as string)] as { en: string }
      expect(input).toHaveTextContent(caption.en)
    } else expect(input).toHaveValue(Array.isArray(value) ? value.join('\n') : value)
  })
}

test('fill all controls, save, reopen, and use the saved settings in the built plugin', async () => {
  const user = userEvent.setup()
  render(<Harness />)
  expect(saved()).toEqual({})
  for (const [key, value] of Object.entries(full)) await edit(user, key, value)
  const config = saved()
  expect(config).toEqual(full)
  cleanup()
  render(<Harness config={config} />)
  expect(saved()).toEqual(full)
  expect(models(config)).toEqual(['panel/gemini-a-ui', 'panel/claude-a-ui'])
  const result = begin(config)
  expect(result.stream).toBe(false)
  expect(result.body.stream).toBe(false)
  expect(result.body.model).toBe('gemini-a')
  expect(result.state.active).toBe(true)
  expect(result.body.tools.at(-1).function.name).toBe('__tfa_final_answer')
  expect(result.body.messages.at(-1).content).toContain('fc-gateway:nonce=')
  expect(result.body.provider.allow_fallbacks).toBe(false)
  expect(result.state.recovery).toBeDefined()
  for (const key of ['max_continuations', 'retry_empty', 'short_response_chars', 'overlap_chars', 'sampling_jitter', 'thought_repair_marker', 'diagnostics']) {
    expect(result.state.controls[key]).toEqual(full[key as keyof typeof full])
  }
  const withTools = begin(config, { tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] })
  expect(withTools.body.tool_choice).toBe('auto')
})

test('explicit false and zero survive editing and another save', async () => {
  const user = userEvent.setup()
  render(<Harness config={full} />)
  for (const key of ['fc_enabled', 'retry_empty', 'system_whitespace', 'disable_provider_fallbacks', 'diagnostics']) await edit(user, key, false)
  await edit(user, 'short_response_chars', 600)
  await edit(user, 'overlap_chars', 0)
  await edit(user, 'max_continuations', 0)
  await edit(user, 'sampling_jitter', 0)
  let config = saved()
  cleanup()
  render(<Harness config={config} />)
  await edit(user, 'nonce', 'prefix')
  config = saved()
  expect(config.max_continuations).toBe(0)
  expect(config.fc_enabled).toBe(false)
  expect(config.retry_empty).toBe(false)
  const result = begin(config)
  expect(result.state.active).toBe(false)
  expect(result.state.recovery).toBeUndefined()
  expect(result.state.controls.sampling_jitter).toBe(0)
})

test('fractional sampling values remain numbers after save and affect request controls', async () => {
  const user = userEvent.setup()
  render(<Harness config={full} />)
  await edit(user, 'sampling_jitter', 0.0015)
  const config = saved()
  expect(config.sampling_jitter).toBe(0.0015)
  expect(begin(config).state.controls.sampling_jitter).toBe(0.0015)
})

test('clearing fields restores defaults; explicit switches express no suffix and no aliases', async () => {
  const user = userEvent.setup()
  render(<Harness config={full} />)
  await user.clear(control('suffix'))
  await user.clear(control('models'))
  await user.clear(control('thought_repair_marker'))
  let config = saved()
  expect(config.suffix).toBeUndefined()
  expect(config.models).toBeUndefined()
  expect(config.thought_repair_marker).toBeUndefined()
  expect(models(config)).toEqual(['panel/gemini-a-fc', 'panel/claude-a-fc'])
  await edit(user, 'suffix_enabled', false)
  config = saved()
  expect(models(config)).toEqual(['panel/gemini-a', 'panel/claude-a'])
  expect(begin(config, {}, 'panel/gemini-a').body.model).toBe('gemini-a')
  await edit(user, 'publish_aliases', false)
  config = saved()
  cleanup()
  render(<Harness config={config} />)
  await edit(user, 'diagnostics', false)
  expect(models(saved())).toEqual([])
  expect(saved().publish_aliases).toBe(false)
  expect(saved().suffix_enabled).toBe(false)
})

test('turning processing off retains hidden settings but sends an unmodified prompt', async () => {
  const user = userEvent.setup()
  render(<Harness config={full} />)
  await edit(user, 'enabled', false)
  const config = saved()
  expect(config.continuation).toBe('short')
  expect(config.thought_repair_marker).toBe('<answer>')
  expect(screen.queryByRole('combobox', { name: title('continuation'), exact: true })).not.toBeInTheDocument()
  const result = begin(config)
  expect(result.stream).toBe(true)
  expect(result.body.tools).toBeUndefined()
  expect(result.body.messages).toEqual([{ role: 'user', content: 'hello' }])
})

test('native editor reports invalid numeric bounds and noninteger limits', async () => {
  const user = userEvent.setup()
  render(<Harness config={full} />)
  for (const [key, invalid, valid] of [['max_continuations', 9, 1], ['sampling_jitter', 0.06, 0.002], ['max_continuations', 1.5, 2]] as const) {
    await edit(user, key, invalid)
    expect(submitted().errors[key]).toBeDefined()
    expect(control(key)).toHaveAttribute('aria-invalid', 'true')
    await edit(user, key, valid)
    expect(submitted().errors[key]).toBeUndefined()
  }
})
