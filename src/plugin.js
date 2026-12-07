import { normalizeConfig, candidateForAlias, buildCatalog } from './aliases.js';
import { stabilityProperties, stabilityConfig, requestExperiments, repairThought, completionSse } from './stability.js';
import { recoveryAllowed, createRecovery, recoverCompletion, stateFits } from './recovery.js';
import { prepareBody, restoreResponse, createStreamState, restoreChunk, finishStream } from './transform.js';

export const meta = {
  apiVersion: 1,
  key: 'newapi_fc_gateway',
  name: { en: 'New API FC', zh: 'New API FC 回环' },
  version: '2.2.0',
  author: { name: 'New API FC Gateway contributors' },
  description: { en: 'FC aliases with optional buffered recovery and request experiments', zh: 'FC 别名、可选缓冲续写与独立请求实验开关' },
  baseUrl: 'http://127.0.0.1:3000',
  keyHint: { en: 'New API model key fixed to the raw group', zh: '固定使用 raw 分组的 New API 模型调用 Key' },
  relay: [
    { incoming_path: '/v1/chat/completions', upstream_path: '/v1/chat/completions', converter: 'plugin' },
    { incoming_path: '/v1/models', upstream_path: '/v1/models', converter: 'plugin' },
  ],
  channelConfig: {
    type: 'object',
    properties: {
      ...stabilityProperties,
      models: {
        type: 'array', title: { en: 'Original model patterns', zh: '原模型选择规则' },
        description: { en: 'Exact names or * patterns; select published aliases in the channel model list', zh: '填写原模型精确名或 * 通配规则，再从渠道模型列表批量选择别名' },
        items: { type: 'string', title: { en: 'Model pattern', zh: '模型规则' } }, default: ['*'],
      },
      exclude: {
        type: 'array', title: { en: 'Excluded model patterns', zh: '排除的原模型规则' },
        items: { type: 'string', title: { en: 'Model pattern', zh: '模型规则' } }, default: [],
      },
      prefix: { type: 'string', title: { en: 'Alias prefix', zh: '别名前缀' }, default: '' },
      suffix: { type: 'string', title: { en: 'Alias suffix', zh: '别名后缀' }, default: '-fc' },
      with_tools: {
        type: 'string', title: { en: 'Choice with business tools', zh: '已有业务工具时的选择策略' },
        enum: ['required', 'auto'], default: 'required',
      },
    },
  },
};

function pluginConfig(ctx) {
  return normalizeConfig({ models: ['*'], ...ctx.config });
}

function conversionError(error) {
  return { error: { status: 502, type: 'upstream_error', code: 'tfa_invalid_response', message: error.message } };
}

function decodeBody(text) {
  const body = JSON.parse(text);
  if (body.error) throw new Error(body.error.message || 'Upstream API returned an error.');
  return body;
}

export function convertRequest(ctx, request) {
  const config = pluginConfig(ctx);
  const controls = stabilityConfig(config);
  const model = candidateForAlias(request.model, config);
  if (!model) throw new Error('Expected a selected FC alias. Refresh and save the channel model list after changing its rules.');
  const original = { ...request.body, model };
  const prepared = controls.enabled && controls.fc_enabled ? prepareBody(original, config) : { body: original, active: false };
  let body = requestExperiments(prepared.body, controls);
  const buffered = controls.enabled && controls.transport === 'buffered';
  if (buffered) {
    body = { ...body, stream: false };
    delete body.stream_options;
  }
  const eligible = recoveryAllowed(original);
  const state = { model: request.model, active: prepared.active, ...createStreamState(), controls,
    buffered, clientStream: request.stream === true, includeUsage: request.body.stream_options?.include_usage === true,
    repairAllowed: eligible };
  if (buffered && controls.max_continuations > 0 && (controls.continuation !== 'off' || controls.retry_empty)) {
    if (eligible) {
      state.recovery = createRecovery(body);
      if (!stateFits(state)) throw new Error('Recovery request state exceeds the API v1 1 MiB limit. Disable recovery or reduce the context.');
    } else state.recoverySkipped = 'request_contract';
  }
  return { body, stream: buffered ? false : request.stream, state };
}

function completionShape(body) {
  if (!Array.isArray(body.choices) || !body.choices.length || body.choices.some(choice =>
    !choice.message || typeof choice.message !== 'object' || typeof choice.finish_reason !== 'string')) {
    throw new Error('Expected a complete Chat Completions JSON response.');
  }
}

export function convertResponse(ctx, response) {
  // Errors, including later chained-request errors, retain the host's status and body.
  if (response.status < 200 || response.status >= 300) return { body: response.body };
  try {
    let body = decodeBody(response.body);
    if (ctx.path === '/v1/models') {
      const catalog = buildCatalog(body, pluginConfig(ctx));
      catalog.body.data = catalog.body.data.filter(model => catalog.aliases.has(model.id));
      return { body: catalog.body };
    }
    const state = JSON.parse(JSON.stringify(ctx.state));
    const controls = state.controls;
    if (state.buffered) completionShape(body);
    if (state.active) restoreResponse(body);
    let recoveryReason = state.recoverySkipped || 'off';
    if (state.recovery) {
      const result = recoverCompletion(body, state.recovery, controls);
      recoveryReason = result.reason;
      if (result.next && stateFits(state)) {
        return { next: { body: result.next, stream: false }, state };
      }
      body = result.body || state.recovery.result;
      if (result.next) {
        state.recovery.attempts--; // This proposed request was never sent.
        recoveryReason = 'state_limit';
        body.fc_gateway = { ...body.fc_gateway, recovery: recoveryReason };
      }
    }
    if (state.recovery?.attempts && !state.recovery.usageComplete) {
      body.fc_gateway = { ...body.fc_gateway, attempts: state.recovery.attempts + 1, usage_complete: false };
    }
    let repaired = false;
    if (controls.enabled && state.buffered && state.repairAllowed && controls.thought_repair_marker) {
      for (const choice of body.choices || []) {
        if (choice.message.refusal || choice.finish_reason !== 'stop' || choice.message.tool_calls?.length) continue;
        const before = choice.message.content;
        const after = repairThought(before, controls.thought_repair_marker);
        repaired ||= after !== before;
        choice.message.content = after;
      }
    }
    if (controls.enabled && controls.diagnostics) {
      body.fc_gateway = { ...body.fc_gateway, fc: state.active, transport: state.buffered ? 'buffered' : 'preserve',
        attempts: (state.recovery?.attempts || 0) + 1, recovery: recoveryReason,
        usage_complete: state.recovery?.usageComplete ?? (body.usage != null), thought_repaired: repaired,
        upstream_model: body.model };
    }
    if (typeof body.model === 'string') body.model = state.model;
    if (state.buffered && state.clientStream) {
      return { body: completionSse(body, state.includeUsage || body.usage != null), contentType: 'text/event-stream; charset=utf-8' };
    }
    return { body };
  } catch (error) {
    return conversionError(error);
  }
}

export function convertStreamEvent(ctx, input) {
  try {
    const state = JSON.parse(JSON.stringify(ctx.state));
    if (input.done || input.data === '[DONE]') {
      if (state.active) finishStream(state);
      return input.done ? {} : { events: [{ data: '[DONE]' }] };
    }
    if (!input.data) return {};
    const body = decodeBody(input.data);
    if (state.active) restoreChunk(body, state);
    if (typeof body.model === 'string') body.model = state.model;
    if (state.controls.enabled && state.controls.diagnostics && body.choices?.some(c => c.finish_reason != null)) {
      body.fc_gateway = { fc: state.active, transport: 'preserve', attempts: 1, recovery: 'off' };
    }
    return { events: [{ ...(input.event ? { event: input.event } : {}), data: body }], state };
  } catch (error) {
    return conversionError(error);
  }
}
