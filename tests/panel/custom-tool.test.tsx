// Runs against the pinned host's real channel form, including the JSON editor.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FormProvider, useForm } from 'react-hook-form'
import { afterEach, expect, test, vi } from 'vitest'
import { fromRequestPluginConfigDraft } from '@/features/task-plugins/lib/request-plugins'
import type { RequestPluginConfigSchema } from '@/features/task-plugins/types'
import { CHANNEL_FORM_DEFAULT_VALUES, transformFormDataToCreatePayload, transformFormDataToUpdatePayload,
  transformChannelToFormDefaults, type ChannelFormValues } from '../../lib/channel-form'
import type { Channel } from '../../types'
import { ChannelPluginConfigFields } from '../drawers/channel-plugin-config-fields'
import { meta, convertRequest, convertResponse } from './fc-gateway.plugin.js'

vi.mock('@/lib/lobe-icon', () => ({ getLobeIcon: () => <span /> }))
const schema = meta.channelConfig as RequestPluginConfigSchema
const fields = schema.properties
const full = {
  fc_tool_name: 'write_answer', fc_tool_description: 'Write detailed, well-reasoned answers.',
  fc_content_key: 'text', fc_content_description: 'Complete text, preserving equations.',
  fc_parameters: { type: 'object', properties: { style: { type: 'string', enum: ['precise'] },
    text: { type: 'string', description: 'Full answer' } }, required: ['text', 'style'], additionalProperties: false },
  fc_prompt_enabled: true, fc_prompt: 'Use {{tool_name}}. Put the complete answer in {{content_key}}.\nDo not omit examples.',
  fc_prompt_role: 'user', fc_prompt_position: 'append', continuation_prompt: 'Continue without repeating; keep the same format.',
  fc_parameters_mode: 'json',
}
let form: ReturnType<typeof useForm<ChannelFormValues>>
function parsed() {
  const draft = form.getValues('plugin_config_draft')
  return draft ? fromRequestPluginConfigDraft(schema, draft) : { config: form.getValues('plugin_config'), errors: {} }
}
function Harness({ config = {}, onSave = () => {} }: { config?: Record<string, unknown>, onSave?: (data: ChannelFormValues) => void }) {
  form = useForm<ChannelFormValues>({ defaultValues: { ...CHANNEL_FORM_DEFAULT_VALUES, type: 61,
    name: 'Custom FC', task_plugin_key: meta.key, plugin_config: config } })
  return <FormProvider {...form}><form onSubmit={form.handleSubmit(data => {
    const result = parsed()
    if (Object.keys(result.errors).length) return
    onSave({ ...data, plugin_config: result.config })
  })}>
    <ChannelPluginConfigFields pluginKey={meta.key} schema={schema} models={['alpha']} />
    <button type='submit'>Save custom channel</button>
  </form></FormProvider>
}
function control(key: string) {
  const field = fields[key]
  return screen.getByRole(field.type === 'boolean' ? 'switch' : field.enum ? 'combobox' : 'textbox',
    { name: (field.title as { en: string }).en, exact: true })
}
async function edit(user: ReturnType<typeof userEvent.setup>, key: string, value: unknown) {
  const field = fields[key], input = control(key)
  if (field.type === 'boolean') {
    if ((input.getAttribute('aria-checked') === 'true') !== value) await user.click(input)
  } else if (field.enum) {
    await user.click(input)
    await user.click(await screen.findByRole('option', {
      name: (field.enumTitles![field.enum.indexOf(value as string)] as { en: string }).en, exact: true,
    }))
  } else {
    await user.clear(input)
    await user.click(input)
    // Paste through the actual editor/textarea; braces are data, not keyboard syntax.
    await user.paste(field.type === 'object' ? JSON.stringify(value, null, 2) : String(value))
  }
}
function begin(config: Record<string, unknown>) {
  const body = { model: 'alpha-fc', stream: false, messages: [{ role: 'user', content: 'Explain clearly.' }] }
  return convertRequest({ config }, { body, model: body.model, stream: false })
}
afterEach(cleanup)

for (const [key, value] of Object.entries(full)) {
  test(`custom tool control ${key} is editable and reopens with its saved value`, async () => {
    const user = userEvent.setup()
    render(<Harness config={{ transport: 'buffered', continuation: 'truncated',
      fc_parameters_mode: key === 'fc_parameters' ? 'json' : 'fields' }} />)
    expect(control(key)).not.toBeDisabled()
    await edit(user, key, value)
    // A default-true switch may need no edit and therefore no draft yet.
    if (key === 'fc_prompt_enabled') await edit(user, key, false)
    const result = parsed()
    expect(result.errors).toEqual({})
    expect(result.config[key]).toEqual(key === 'fc_prompt_enabled' ? false : value)
    cleanup()
    render(<Harness config={result.config} />)
    if (key === 'fc_prompt_enabled') expect(control(key)).toHaveAttribute('aria-checked', 'false')
    else if (fields[key].enum) expect(control(key)).toHaveTextContent(
      (fields[key].enumTitles![fields[key].enum!.indexOf(value as string)] as { en: string }).en)
    else expect(control(key)).toHaveValue(typeof value === 'object' ? JSON.stringify(value, null, 2) : value)
  })
}

test('edit all tool settings, native submit, host persistence, reopen and execute the saved contract', async () => {
  const user = userEvent.setup(), onSave = vi.fn()
  render(<Harness onSave={onSave} config={{ transport: 'buffered', continuation: 'truncated', fc_parameters_mode: 'fields' }} />)
  for (const [key, value] of Object.entries(full)) {
    if (key === 'fc_parameters') await edit(user, 'fc_parameters_mode', 'json')
    await edit(user, key, value)
  }
  await user.click(screen.getByRole('button', { name: 'Save custom channel' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
  const values = onSave.mock.calls[0][0] as ChannelFormValues
  expect(values.plugin_config).toMatchObject(full)
  for (const payload of [transformFormDataToCreatePayload(values).channel, transformFormDataToUpdatePayload(values, 42)]) {
    const reopened = transformChannelToFormDefaults({ ...payload, id: 42,
      channel_info: { is_multi_key: false, multi_key_mode: 'random' } } as Channel)
    expect(reopened.plugin_config).toMatchObject(full)
    cleanup()
    render(<Harness config={reopened.plugin_config} />)
    expect(JSON.parse((control('fc_parameters') as HTMLTextAreaElement).value)).toEqual(full.fc_parameters)
    const request = begin(reopened.plugin_config)
    expect(request.body.tools.at(-1).function).toEqual({ name: full.fc_tool_name,
      description: full.fc_tool_description, parameters: full.fc_parameters })
    expect(request.body.messages.at(-1)).toEqual({ role: 'user',
      content: 'Use write_answer. Put the complete answer in text.\nDo not omit examples.' })
    const response = convertResponse({ state: JSON.parse(JSON.stringify(request.state)) }, { status: 200,
      body: JSON.stringify({ model: 'alpha', choices: [{ index: 0, finish_reason: 'tool_calls', message: {
        role: 'assistant', tool_calls: [{ id: 'f', type: 'function', function: { name: 'write_answer',
          arguments: '{"style":"precise","text":"正文😀"}' } }],
      } }] }) })
    expect(response.body.choices[0].message.content).toBe('正文😀')
    expect(response.body.choices[0].message.tool_calls).toBeUndefined()
  }
})

test('turn guidance off, save and reopen without losing the saved prompt or disabling FC', async () => {
  const user = userEvent.setup(), onSave = vi.fn()
  render(<Harness config={full} onSave={onSave} />)
  await edit(user, 'fc_prompt_enabled', false)
  await user.click(screen.getByRole('button', { name: 'Save custom channel' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
  const saved = onSave.mock.calls[0][0].plugin_config
  expect(saved.fc_prompt).toBe(full.fc_prompt)
  cleanup()
  render(<Harness config={saved} />)
  expect(control('fc_prompt_enabled')).toHaveAttribute('aria-checked', 'false')
  expect(begin(saved).body.messages).toEqual([{ role: 'user', content: 'Explain clearly.' }])
  expect(begin(saved).state.active).toBe(true)
})

test('empty JSON requires an explicit mode switch; invalid JSON is a visible editor error', async () => {
  const user = userEvent.setup()
  render(<Harness config={full} />)
  await user.clear(control('fc_parameters'))
  expect(parsed().errors).toEqual({})
  expect(parsed().config.fc_parameters).toBeUndefined()
  expect(() => begin(parsed().config)).toThrow(/top-level string/)
  await edit(user, 'fc_parameters_mode', 'fields')
  expect(begin(parsed().config).body.tools.at(-1).function.parameters.properties).toEqual({
    text: { type: 'string', description: full.fc_content_description },
  })
  await edit(user, 'fc_parameters_mode', 'json')
  await user.click(control('fc_parameters'))
  await user.paste('{"type":')
  expect(parsed().errors.fc_parameters).toBeDefined()
  expect(control('fc_parameters')).toHaveAttribute('aria-invalid', 'true')
})
