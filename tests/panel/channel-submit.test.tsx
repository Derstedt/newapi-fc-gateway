// Complement field interactions with native submission and host payload mapping.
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
import { meta, convertRequest } from './fc-gateway.plugin.js'

vi.mock('@/lib/lobe-icon', () => ({ getLobeIcon: () => <span /> }))
const schema = meta.channelConfig as RequestPluginConfigSchema
const patched = process.env.FC_PANEL_PATCHED === '1'
const config = { prefix: 'fc/', suffix_enabled: false, fc_enabled: false, transport: 'buffered',
  continuation: 'truncated', max_continuations: 0, sampling_jitter: 0.0015, diagnostics: false }
function Harness({ onSave }: { onSave: (data: ChannelFormValues) => void }) {
  const form = useForm<ChannelFormValues>({ defaultValues: { ...CHANNEL_FORM_DEFAULT_VALUES,
    type: 61, task_plugin_key: meta.key, plugin_config: config } })
  return <FormProvider {...form}><form onSubmit={form.handleSubmit(data => {
    const parsed = data.plugin_config_draft ? fromRequestPluginConfigDraft(schema, data.plugin_config_draft)
      : { config: data.plugin_config, errors: {} }
    expect(parsed.errors).toEqual({})
    onSave({ ...data, plugin_config: parsed.config })
  })}>
    <ChannelPluginConfigFields pluginKey={meta.key} schema={schema} models={['gemini-a']} />
    <button type='submit'>Save channel</button>
  </form></FormProvider>
}
afterEach(cleanup)

test.runIf(patched)('native submit accepts an edited fractional amplitude and preserves false and zero', async () => {
  const user = userEvent.setup()
  const onSave = vi.fn()
  render(<Harness onSave={onSave} />)
  const input = screen.getByRole('spinbutton', { name: 'Sampling jitter amplitude' }) as HTMLInputElement
  await user.clear(input)
  await user.type(input, '0.0025')
  expect(input.checkValidity()).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Save channel' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
  const saved = onSave.mock.calls[0][0].plugin_config
  expect(saved.sampling_jitter).toBe(0.0025)
  expect(saved.fc_enabled).toBe(false)
  expect(saved.max_continuations).toBe(0)
})

test('host create/update payloads and load defaults retain plugin config in settings', () => {
  const values = { ...CHANNEL_FORM_DEFAULT_VALUES, type: 61, name: 'FC panel test',
    task_plugin_key: meta.key, plugin_config: config }
  const created = transformFormDataToCreatePayload(values).channel
  const updated = transformFormDataToUpdatePayload(values, 42)
  for (const payload of [created, updated]) {
    expect(JSON.parse(payload.settings!).plugin_config).toEqual(config)
    expect(JSON.parse(payload.setting!).task_plugin_key).toBe(meta.key)
    const reopened = transformChannelToFormDefaults({ ...payload, id: 42, channel_info: { is_multi_key: false, multi_key_mode: 'random' } } as Channel)
    expect(reopened.plugin_config).toEqual(config)
    const model = 'fc/gemini-a'
    const converted = convertRequest({ config: reopened.plugin_config }, { model, stream: true,
      body: { model, stream: true, messages: [{ role: 'user', content: 'hello' }] } })
    expect(converted.body.model).toBe('gemini-a')
    expect(converted.state.active).toBe(false)
    expect(converted.state.recovery).toBeUndefined()
    expect(converted.state.controls.sampling_jitter).toBe(0.0015)
  }
})

// This test documents the actual unmodified host limitation rather than hiding it.
test.runIf(!patched)('unpatched host has a decimal stepMismatch and prevents native submit', async () => {
  const user = userEvent.setup()
  const onSave = vi.fn()
  render(<Harness onSave={onSave} />)
  const input = screen.getByRole('spinbutton', { name: 'Sampling jitter amplitude' }) as HTMLInputElement
  await user.clear(input)
  await user.type(input, '0.0025')
  expect(input.validity.stepMismatch).toBe(true)
  expect(input.checkValidity()).toBe(false)
  await user.click(screen.getByRole('button', { name: 'Save channel' }))
  expect(onSave).not.toHaveBeenCalled()
})

test.runIf(patched)('host patch retains integer and range validation', async () => {
  const user = userEvent.setup()
  const onSave = vi.fn()
  render(<Harness onSave={onSave} />)
  const amplitude = screen.getByRole('spinbutton', { name: 'Sampling jitter amplitude' }) as HTMLInputElement
  const count = screen.getByRole('spinbutton', { name: 'Additional request limit' }) as HTMLInputElement
  expect(amplitude.getAttribute('step')).toBe('any')
  expect(count.getAttribute('step')).toBe('1')
  await user.clear(amplitude)
  await user.type(amplitude, '0.06')
  expect(amplitude.validity.rangeOverflow).toBe(true)
  await user.clear(amplitude)
  await user.type(amplitude, '0.0025')
  await user.clear(count)
  await user.type(count, '1.5')
  expect(count.validity.stepMismatch).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Save channel' }))
  expect(onSave).not.toHaveBeenCalled()
})
