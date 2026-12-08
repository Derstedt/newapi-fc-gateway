// Native host visibility, form serialization and plugin runtime are tested together.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FormProvider, useForm } from 'react-hook-form'
import { afterEach, expect, test, vi } from 'vitest'
import { fromRequestPluginConfigDraft } from '@/features/task-plugins/lib/request-plugins'
import type { RequestPluginConfigSchema } from '@/features/task-plugins/types'
import { CHANNEL_FORM_DEFAULT_VALUES, type ChannelFormValues } from '../../lib/channel-form'
import { ChannelPluginConfigFields } from '../drawers/channel-plugin-config-fields'
import { meta, convertRequest, convertResponse } from './fc-gateway.plugin.js'

vi.mock('@/lib/lobe-icon', () => ({ getLobeIcon: () => <span /> }))
const schema = meta.channelConfig as RequestPluginConfigSchema
const fields = schema.properties
const params = { type: 'object', properties: { text: { type: 'string', description: 'JSON description' },
  tone: { type: 'string' } }, required: ['text'], additionalProperties: false }
const recovery = { transport: 'buffered', max_continuations: 2, continuation: 'short', retry_empty: true,
  short_response_chars: 70, overlap_chars: 12, continuation_prompt: 'Continue carefully.', thought_repair_marker: '<answer>' }
const tools = { fc_parameters_mode: 'json', fc_parameters: params, fc_content_key: 'text',
  fc_content_description: 'Field description', fc_prompt: 'Use {{tool_name}} with {{content_key}}.', fc_prompt_role: 'user', fc_prompt_position: 'append' }
const onSave = vi.fn()
function Harness({ config = {} }: { config?: Record<string, unknown> }) {
  const form = useForm<ChannelFormValues>({ defaultValues: { ...CHANNEL_FORM_DEFAULT_VALUES, plugin_config: config } })
  return <FormProvider {...form}><form onSubmit={form.handleSubmit(data => {
    const parsed = data.plugin_config_draft ? fromRequestPluginConfigDraft(schema, data.plugin_config_draft)
      : { config: data.plugin_config, errors: {} }
    expect(parsed.errors).toEqual({})
    onSave(JSON.parse(JSON.stringify(parsed.config)))
  })}>
    <ChannelPluginConfigFields pluginKey={meta.key} schema={schema} models={['alpha']} />
    <button type='submit'>Save dependencies</button>
  </form></FormProvider>
}
function role(key: string) {
  const field = fields[key]
  return field.type === 'boolean' ? 'switch' : field.enum ? 'combobox'
    : ['integer', 'number'].includes(field.type) ? 'spinbutton' : 'textbox'
}
const label = (key: string) => ({ name: (fields[key].title as { en: string }).en, exact: true })
const control = (key: string) => screen.getByRole(role(key), label(key))
const hidden = (...keys: string[]) => keys.forEach(key => expect(screen.queryByRole(role(key), label(key)), key).not.toBeInTheDocument())
async function set(user: ReturnType<typeof userEvent.setup>, key: string, value: unknown) {
  const field = fields[key], input = control(key)
  if (field.type === 'boolean') {
    if ((input.getAttribute('aria-checked') === 'true') !== value) await user.click(input)
  } else if (field.enum) {
    await user.click(input)
    const name = (field.enumTitles![field.enum.indexOf(value as string)] as { en: string }).en
    await user.click(await screen.findByRole('option', { name, exact: true }))
  } else {
    await user.clear(input)
    await user.click(input)
    await user.paste(field.type === 'object' ? JSON.stringify(value, null, 2) : String(value))
  }
}
async function save(user: ReturnType<typeof userEvent.setup>) {
  const calls = onSave.mock.calls.length
  await user.click(screen.getByRole('button', { name: 'Save dependencies' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(calls + 1))
  return onSave.mock.calls.at(-1)![0] as Record<string, unknown>
}
function begin(config: Record<string, unknown>) {
  const body = { model: 'alpha-fc', stream: true, messages: [{ role: 'user', content: 'Explain.' }] }
  return convertRequest({ config }, { model: body.model, body, stream: true })
}
afterEach(() => { cleanup(); onSave.mockClear() })

test('preserve hides saved recovery controls, saves them, and does not reproduce the 500', async () => {
  const user = userEvent.setup()
  render(<Harness config={recovery} />)
  await set(user, 'transport', 'preserve')
  hidden('max_continuations', 'continuation', 'retry_empty', 'short_response_chars', 'overlap_chars', 'continuation_prompt', 'thought_repair_marker')
  const saved = await save(user)
  expect(saved.continuation).toBe('short')
  expect(saved.retry_empty).toBe(true)
  expect(saved.thought_repair_marker).toBe('<answer>')
  const request = begin(saved)
  expect(request.stream).toBe(true)
  expect(request.state.recovery).toBeUndefined()
  expect(request.state.controls.continuation).toBe('off')
  expect(request.state.controls.thought_repair_marker).toBe('')
  cleanup()
  render(<Harness config={saved} />)
  hidden('continuation')
  await set(user, 'transport', 'buffered')
  expect(control('continuation')).toHaveTextContent('Truncation and short replies')
  expect(control('thought_repair_marker')).toHaveValue('<answer>')
  expect(begin(await save(user)).state.recovery).toBeDefined()
})

test('zero budget hides both policies and all descendants but not independent marker repair', async () => {
  const user = userEvent.setup()
  render(<Harness config={recovery} />)
  await set(user, 'max_continuations', 0)
  hidden('continuation', 'retry_empty', 'short_response_chars', 'overlap_chars', 'continuation_prompt')
  expect(control('thought_repair_marker')).toHaveValue('<answer>')
  const saved = await save(user)
  expect(saved.continuation).toBe('short')
  expect(begin(saved).state.recovery).toBeUndefined()
  cleanup()
  render(<Harness config={saved} />)
  await set(user, 'max_continuations', 1)
  expect(control('short_response_chars')).toHaveValue(70)
  await set(user, 'continuation', 'truncated')
  hidden('short_response_chars')
  expect(control('overlap_chars')).toHaveValue(12)
  await set(user, 'continuation', 'off')
  hidden('short_response_chars', 'overlap_chars', 'continuation_prompt')
  expect(control('retry_empty')).toHaveAttribute('aria-checked', 'true')
  expect(begin(await save(user)).state.recovery).toBeDefined()
})

test('cleared numeric parent uses its default in both native visibility and runtime', async () => {
  const user = userEvent.setup()
  render(<Harness config={{ ...recovery, max_continuations: 0 }} />)
  hidden('continuation')
  await user.clear(control('max_continuations'))
  expect(control('continuation')).toHaveTextContent('Truncation and short replies')
  const saved = await save(user)
  expect(saved.max_continuations).toBeUndefined()
  expect(begin(saved).state.controls.max_continuations).toBe(1)
})

test('processing master hides all processing descendants, retains values and leaves aliases editable', async () => {
  const user = userEvent.setup()
  render(<Harness config={{ ...recovery, ...tools }} />)
  await set(user, 'enabled', false)
  for (const key of Object.keys(fields).filter(key => !['enabled', 'publish_aliases', 'models', 'exclude', 'prefix', 'suffix_enabled', 'suffix'].includes(key))) hidden(key)
  expect(control('models')).not.toBeDisabled()
  const saved = await save(user)
  expect(saved.fc_parameters).toEqual(params)
  expect(saved.fc_prompt).toBe(tools.fc_prompt)
  expect(begin(saved).body.tools).toBeUndefined()
  cleanup()
  render(<Harness config={saved} />)
  await set(user, 'enabled', true)
  expect(control('fc_parameters')).toHaveValue(JSON.stringify(params, null, 2))
  expect(begin(await save(user)).body.tools).toHaveLength(1)
})

test('FC and guidance switches hide their complete branches without discarding stored prompts', async () => {
  const user = userEvent.setup()
  render(<Harness config={tools} />)
  await set(user, 'fc_prompt_enabled', false)
  hidden('fc_prompt', 'fc_prompt_role', 'fc_prompt_position')
  const promptOff = await save(user)
  expect(promptOff.fc_prompt).toBe(tools.fc_prompt)
  expect(begin(promptOff).body.messages).toHaveLength(1)
  await set(user, 'fc_enabled', false)
  hidden('with_tools', 'fc_parameters_mode', 'fc_tool_name', 'fc_tool_description', 'fc_content_key', 'fc_content_description', 'fc_parameters', 'fc_prompt_enabled', 'fc_prompt', 'fc_prompt_role', 'fc_prompt_position')
  expect(control('transport')).not.toBeDisabled()
  const saved = await save(user)
  expect(begin(saved).body.tools).toBeUndefined()
  cleanup()
  render(<Harness config={saved} />)
  await set(user, 'fc_enabled', true)
  hidden('fc_prompt')
  await set(user, 'fc_prompt_enabled', true)
  expect(control('fc_prompt')).toHaveValue(tools.fc_prompt)
})

test('JSON and ordinary editors are mutually exclusive, save separately and restore after reopening', async () => {
  const user = userEvent.setup()
  render(<Harness config={tools} />)
  hidden('fc_content_description')
  expect(control('fc_parameters')).not.toBeDisabled()
  for (const key of ['fc_tool_name', 'fc_tool_description', 'fc_content_key']) expect(control(key)).not.toBeDisabled()
  await set(user, 'fc_parameters_mode', 'fields')
  hidden('fc_parameters')
  expect(control('fc_content_description')).toHaveValue('Field description')
  await set(user, 'fc_content_description', 'Updated ordinary description')
  const saved = await save(user)
  expect(saved.fc_parameters).toEqual(params)
  expect(begin(saved).body.tools[0].function.parameters.properties.text.description).toBe('Updated ordinary description')
  cleanup()
  render(<Harness config={saved} />)
  hidden('fc_parameters')
  await set(user, 'fc_parameters_mode', 'json')
  hidden('fc_content_description')
  expect(control('fc_parameters')).toHaveValue(JSON.stringify(params, null, 2))
  const switched = await save(user)
  expect(switched.fc_content_description).toBe('Updated ordinary description')
  expect(begin(switched).body.tools[0].function.parameters).toEqual(params)
})

test('switching to ordinary fields ignores an invalid stored JSON extraction contract', async () => {
  const user = userEvent.setup()
  render(<Harness config={{ ...tools, fc_parameters: { type: 'array' } }} />)
  await set(user, 'fc_parameters_mode', 'fields')
  hidden('fc_parameters')
  const saved = await save(user)
  expect(saved.fc_parameters).toEqual({ type: 'array' })
  expect(() => begin(saved)).not.toThrow()
  await set(user, 'fc_parameters_mode', 'json')
  expect(() => begin({ ...saved, fc_parameters_mode: 'json' })).toThrow(/top-level string/)
})

test('upgraded legacy channels retain their schema until an editing mode is selected', async () => {
  const user = userEvent.setup()
  const { fc_parameters_mode: _mode, ...legacy } = tools
  render(<Harness config={legacy} />)
  expect(control('fc_parameters_mode')).toHaveTextContent('Keep saved parameters')
  hidden('fc_parameters', 'fc_content_description')
  expect(begin(legacy).body.tools[0].function.parameters).toEqual(params)
  await set(user, 'fc_parameters_mode', 'json')
  expect(control('fc_parameters')).toHaveValue(JSON.stringify(params, null, 2))
  expect(begin(await save(user)).body.tools[0].function.parameters).toEqual(params)
})

test('alias publication and suffix switches hide unused fields and retain them for re-enabling', async () => {
  const user = userEvent.setup()
  render(<Harness config={{ prefix: 'fc/', suffix: '-saved', models: ['alpha'] }} />)
  await set(user, 'suffix_enabled', false)
  hidden('suffix')
  let saved = await save(user)
  expect(saved.suffix).toBe('-saved')
  await set(user, 'publish_aliases', false)
  hidden('models', 'exclude', 'prefix', 'suffix_enabled', 'suffix')
  saved = await save(user)
  const catalog = convertResponse({ path: '/v1/models', config: saved }, { status: 200, body: '{"data":[{"id":"alpha"}]}' })
  expect(catalog.body.data).toEqual([])
  cleanup()
  render(<Harness config={saved} />)
  await set(user, 'publish_aliases', true)
  expect(control('models')).toHaveValue('alpha')
  hidden('suffix')
  await set(user, 'suffix_enabled', true)
  expect(control('suffix')).toHaveValue('-saved')
})
