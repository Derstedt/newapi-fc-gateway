// Runs against the actual pinned New API channel form, not a replacement renderer.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FormProvider, useForm } from 'react-hook-form'
import { afterEach, expect, test, vi } from 'vitest'
import { fromRequestPluginConfigDraft } from '@/features/task-plugins/lib/request-plugins'
import type { RequestPluginConfigSchema } from '@/features/task-plugins/types'
import { CHANNEL_FORM_DEFAULT_VALUES, type ChannelFormValues } from '../../lib/channel-form'
import { ChannelPluginConfigFields } from '../drawers/channel-plugin-config-fields'
import { meta, convertRequest } from './fc-gateway.plugin.js'

vi.mock('@/lib/lobe-icon', () => ({ getLobeIcon: () => <span /> }))
const schema = meta.channelConfig as RequestPluginConfigSchema
const fields = schema.properties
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
    <button type='submit'>Save input wrapping</button>
  </form></FormProvider>
}
const label = (key: string) => ({ name: (fields[key].title as { en: string }).en, exact: true })
const role = (key: string) => fields[key].type === 'boolean' ? 'switch' : fields[key].enum ? 'combobox'
  : ['number', 'integer'].includes(fields[key].type) ? 'spinbutton' : 'textbox'
const control = (key: string) => screen.getByRole(role(key), label(key))
const hidden = (...keys: string[]) => keys.forEach(key => expect(screen.queryByRole(role(key), label(key))).not.toBeInTheDocument())
async function set(user: ReturnType<typeof userEvent.setup>, key: string, value: unknown) {
  const input = control(key), field = fields[key]
  if (field.enum) {
    await user.click(input)
    const caption = (field.enumTitles![field.enum.indexOf(value as string)] as { en: string }).en
    await user.click(await screen.findByRole('option', { name: caption, exact: true }))
  } else if (field.type === 'boolean') {
    if ((input.getAttribute('aria-checked') === 'true') !== value) await user.click(input)
  } else {
    await user.clear(input)
    await user.click(input)
    await user.paste(String(value))
  }
}
async function save(user: ReturnType<typeof userEvent.setup>) {
  const count = onSave.mock.calls.length
  await user.click(screen.getByRole('button', { name: 'Save input wrapping' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(count + 1))
  return onSave.mock.calls.at(-1)![0] as Record<string, unknown>
}
function begin(config: Record<string, unknown>, text = 'actual injected content') {
  const body = { model: 'alpha-fc', stream: true, messages: [{ role: 'system', content: 'Stable instructions' }, { role: 'user', content: text }] }
  return convertRequest({ config }, { body, model: body.model, stream: true })
}
afterEach(() => { cleanup(); onSave.mockClear() })

test('default remains output-only and the inactive input editor is hidden', () => {
  render(<Harness />)
  expect(control('fc_input_mode')).toHaveTextContent('Keep original messages')
  hidden('fc_input_name', 'fc_input_description', 'fc_input_prompt')
  expect(begin({}).body.messages.at(-1).role).toBe('user')
})

test('all input tool fields edit, submit, reopen and determine the uploaded call/result pair', async () => {
  const user = userEvent.setup()
  render(<Harness />)
  await set(user, 'cache_layout', 'stable')
  await set(user, 'fc_input_mode', 'tool_result')
  await set(user, 'fc_input_name', 'receive_context')
  await set(user, 'fc_input_description', 'Fixed input delivery, not a callable action.')
  await set(user, 'fc_input_prompt', 'Read {{input_tool_name}} below. Literal ${code}.')
  const config = await save(user)
  cleanup()
  render(<Harness config={config} />)
  expect(control('fc_input_name')).toHaveValue('receive_context')
  expect(control('fc_input_description')).toHaveValue(config.fc_input_description)
  const out = begin(config)
  const input = out.body.tools.find((t: any) => t.function.name === 'receive_context')
  expect(input.function.description).toBe(config.fc_input_description)
  expect(out.body.messages.at(-3).content).toBe('Read receive_context below. Literal ${code}.')
  expect(out.body.messages.at(-1).content).toBe('actual injected content')
  expect(out.body.tool_choice.function.name).toBe('__tfa_final_answer')
})

test('cache priority hides and ignores saved conflicting options, then restores them on switching back', async () => {
  const user = userEvent.setup()
  const retained = { nonce: 'prefix', system_whitespace: true, sampling_jitter: 0, fc_prompt_position: 'append' }
  render(<Harness config={retained} />)
  await set(user, 'cache_layout', 'stable')
  hidden('nonce', 'system_whitespace', 'sampling_jitter', 'fc_prompt_position')
  const config = await save(user)
  expect(config.nonce).toBe('prefix')
  expect(config.fc_prompt_position).toBe('append')
  expect(begin(config).state.controls.nonce).toBe('off')
  expect(begin(config).body).toEqual(begin(config).body)
  cleanup()
  render(<Harness config={config} />)
  hidden('nonce', 'fc_prompt_position')
  await set(user, 'cache_layout', 'inherit')
  expect(control('nonce')).toHaveTextContent('At prompt prefix')
  expect(control('fc_prompt_position')).toHaveTextContent('After all messages')
  expect(begin(await save(user)).body.messages.at(-1).content).toContain('__tfa_final_answer')
})

test('turning input wrapping off retains custom declarations but sends original messages', async () => {
  const user = userEvent.setup()
  render(<Harness config={{ fc_input_mode: 'tool_result', fc_input_name: 'saved_input', fc_input_description: 'saved', fc_input_prompt: 'saved cue' }} />)
  await set(user, 'fc_input_mode', 'off')
  hidden('fc_input_name', 'fc_input_description', 'fc_input_prompt')
  const config = await save(user)
  expect(config.fc_input_name).toBe('saved_input')
  expect(begin(config).body.messages.at(-1).role).toBe('user')
  cleanup()
  render(<Harness config={config} />)
  await set(user, 'fc_input_mode', 'tool_result')
  expect(control('fc_input_prompt')).toHaveValue('saved cue')
})

test('FC and processing switches hide every input descendant without changing stored settings', async () => {
  const user = userEvent.setup()
  render(<Harness config={{ fc_input_mode: 'tool_result', cache_layout: 'stable' }} />)
  await set(user, 'fc_enabled', false)
  hidden('fc_input_mode', 'fc_input_name', 'fc_input_description', 'fc_input_prompt')
  expect(control('cache_layout')).toBeInTheDocument()
  expect(begin(await save(user)).body.tools).toBeUndefined()
  await set(user, 'enabled', false)
  hidden('cache_layout', 'fc_input_mode')
  expect(begin(await save(user)).body.messages).toHaveLength(2)
})

test('changing request content never changes the tool declaration saved through the panel', async () => {
  const user = userEvent.setup()
  render(<Harness config={{ fc_input_mode: 'tool_result', cache_layout: 'stable' }} />)
  await set(user, 'fc_input_description', 'Fixed reusable declaration')
  const config = await save(user)
  const a = begin(config, 'RAG one'), b = begin(config, 'RAG two')
  expect(a.body.tools).toEqual(b.body.tools)
  expect(a.body.messages.slice(0, -1)).toEqual(b.body.messages.slice(0, -1))
  expect(JSON.stringify(a.body.tools)).not.toContain('RAG one')
})
