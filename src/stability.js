import { effectiveSettings } from './config-fields.js';
import { cacheLayoutProperty } from './input-envelope.js';
import { DEFAULT_CONTINUATION } from './tool-config.js';

const processing = { enabled: [true] };
const buffered = { ...processing, transport: ['buffered'] };
const recoveryBudget = { ...buffered, max_continuations: [1, 2, 3, 4, 5, 6, 7, 8] };
const continuing = { ...recoveryBudget, continuation: ['truncated', 'short'] };

// Native-provider controls. Defaults deliberately preserve the FC-only path.
export const stabilityProperties = {
  cache_layout: cacheLayoutProperty,
  enabled: {
    type: 'boolean', title: { en: 'Enable processing', zh: '处理总开关' }, default: true,
    description: { en: 'Off keeps alias mapping only. Other settings are retained but inactive.', zh: '关闭后仅映射模型别名；其余处理设置保留，但不执行。默认开启。' },
  },
  fc_enabled: {
    visibleWhen: processing,
    type: 'boolean', title: { en: 'Final-answer function', zh: 'FC 正文输出' }, default: true,
    description: { en: 'Use a final-answer function and restore it to text. Business tools remain available.', zh: '通过正文函数生成回答并还原为文本；保留业务工具。关闭可对照普通文本输出，默认开启。' },
  },
  transport: {
    visibleWhen: processing,
    type: 'string', title: { en: 'Upstream transport', zh: '上游传输模式' }, default: 'preserve',
    enum: ['preserve', 'buffered'],
    enumTitles: [{ en: 'Preserve real-time streaming', zh: '保留实时流式' }, { en: 'Buffer complete responses', zh: '缓冲完整响应' }],
    description: { en: 'Buffered mode enables recovery/repair controls. Real-time mode ignores their retained values. Buffered SSE is sent after generation completes.', zh: '实时模式隐藏且不执行已保存的续写、空回重试和标签修复。缓冲模式才显示这些选项；等待完整结果后返回，不是实时逐字输出。' },
  },
  continuation: {
    visibleWhen: recoveryBudget,
    type: 'string', title: { en: 'Continuation policy', zh: '自动续写策略' }, default: 'off',
    enum: ['off', 'truncated', 'short'],
    enumTitles: [{ en: 'Off', zh: '关闭' }, { en: 'Length truncation only', zh: '仅长度截断' }, { en: 'Truncation and short replies', zh: '长度截断及短回复' }],
    description: { en: 'Requires buffered mode. Short replies use a heuristic and can be complete answers. Additional calls cost tokens.', zh: '需选择缓冲模式。短回复判断可能误判正常答案；每次续写都是额外调用并产生用量。不恢复拒绝或过滤。' },
  },
  retry_empty: {
    visibleWhen: recoveryBudget,
    type: 'boolean', title: { en: 'Retry empty text', zh: '空正文重试' }, default: false,
    description: { en: 'Requires buffered mode. Shares the additional-request limit; refusals and filters are not retried.', zh: '需选择缓冲模式，与续写共用额外请求上限。重试无正文结果，不重试拒绝、过滤或 HTTP 错误。默认关闭。' },
  },
  max_continuations: {
    visibleWhen: buffered,
    type: 'integer', title: { en: 'Additional request limit', zh: '额外请求上限' }, minimum: 0, maximum: 8, default: 1, examples: [1],
    description: { en: 'Shared budget for continuation and empty retry. Zero hides and disables both; blank uses 1. Saved policies return when the budget is positive.', zh: '续写和空回重试共用，范围 0–8；0 隐藏并停用两者，留空恢复默认 1。上限恢复为正数时重新使用已保存的策略。' },
  },
  short_response_chars: {
    visibleWhen: { ...recoveryBudget, continuation: ['short'] },
    type: 'integer', title: { en: 'Short-response threshold', zh: '短回复字符阈值' }, minimum: 1, maximum: 10000, default: 300, examples: [300], unit: 'character',
    description: { en: 'Used only by the short-reply policy. Counts Unicode characters; blank uses 300.', zh: '仅“长度截断及短回复”策略使用；按 Unicode 字符计数，留空默认 300。' },
  },
  overlap_chars: {
    visibleWhen: continuing,
    type: 'integer', title: { en: 'Overlap window', zh: '续写拼接去重窗口' }, minimum: 0, maximum: 256, default: 0, examples: [0], unit: 'character',
    description: { en: 'Zero disables deduplication. A nonzero window can remove intentional repetition.', zh: '0 关闭去重，范围 0–256 个 Unicode 字符。非零值可能删除有意重复的内容；留空默认 0。' },
  },
  nonce: {
    visibleWhen: { ...processing, cache_layout: ['inherit'] },
    type: 'string', title: { en: 'Cache experiment nonce', zh: '缓存实验随机标记' }, default: 'off',
    enum: ['off', 'prefix', 'last_user'],
    enumTitles: [{ en: 'Off', zh: '关闭' }, { en: 'At prompt prefix', zh: '提示词前缀' }, { en: 'At last user message', zh: '最后一条用户消息' }],
    description: { en: 'Experimental, not model identity verification. Prefix placement can invalidate normal prompt caching.', zh: '实验功能，不验证或锁定真实模型。前缀标记可能破坏正常提示词缓存并增加费用；默认关闭。' },
  },
  system_whitespace: {
    visibleWhen: { ...processing, cache_layout: ['inherit'] },
    type: 'boolean', title: { en: 'System whitespace experiment', zh: '系统文本空格扰动' }, default: false,
    description: { en: 'Change whitespace in one eligible plain system block, not historical user or assistant text.', zh: '仅扰动一个符合条件的纯文本系统块，不改写历史用户或助手内容。实验功能，默认关闭。' },
  },
  sampling_jitter: {
    visibleWhen: { ...processing, cache_layout: ['inherit'] },
    type: 'number', title: { en: 'Sampling jitter amplitude', zh: '采样参数扰动幅度' }, minimum: 0, maximum: 0.05, default: 0, examples: [0.002],
    description: { en: 'Amplitude from 0 to 0.05 (for example 0.002). Zero or blank disables it; exact endpoints stay unchanged. Hosts missing decimal steps need the frontend patch in CHANNEL_PANEL.md.', zh: '范围 0–0.05，例如 0.002；0 或留空关闭。保留 temperature=0、top_p=0 等精确边界值。宿主无法保存小数时需 CHANNEL_PANEL.md 中的前端补丁。' },
  },
  disable_provider_fallbacks: {
    visibleWhen: processing,
    type: 'boolean', title: { en: 'Disable provider fallbacks', zh: '禁用供应商 fallback' }, default: false,
    description: { en: 'Set provider.allow_fallbacks=false only for upstreams that support it. Does not disable New API channel retries.', zh: '写入 provider.allow_fallbacks=false，仅适用于支持该字段的上游；不控制 New API 自身渠道重试。默认关闭。' },
  },
  thought_repair_marker: {
    visibleWhen: buffered,
    type: 'string', title: { en: 'Exact answer boundary marker', zh: '标签修复的正文分界标记' }, maxLength: 256, default: '', examples: ['<answer>'],
    description: { en: 'Blank disables repair. Buffered mode only; repair at this exact, unique marker, never guess a blank-line boundary.', zh: '留空关闭；需缓冲模式。填写正文中唯一出现的精确分界标记（最多 256 个字符），不按空行猜测边界。' },
  },
  continuation_prompt: {
    visibleWhen: continuing,
    type: 'string', format: 'textarea', title: { en: 'Continuation guidance', zh: '断流续写提示词' },
    default: DEFAULT_CONTINUATION, maxLength: 16384,
    description: { en: 'The user message appended for an eligible continuation. Plain text, no template expansion. Blank restores the default; empty-response retries do not use it.', zh: '仅在符合条件的断流续写中追加为 user 消息；原样发送，不展开模板。留空恢复默认，空回重试不使用。' },
  },
  diagnostics: {
    visibleWhen: processing,
    type: 'boolean', title: { en: 'Response diagnostics', zh: '响应诊断元数据' }, default: false,
    description: { en: 'Add fc_gateway metadata such as mode and attempt count. Does not log prompts, answers or keys.', zh: '在响应中附加 fc_gateway 模式、调用次数等元数据，不记录提示词、正文或密钥。默认关闭。' },
  },
};

export function stabilityConfig(input = {}) {
  const config = effectiveSettings(input, stabilityProperties);
  for (const [key, spec] of Object.entries(stabilityProperties)) {
    const value = config[key];
    const validType = spec.type === 'integer' ? Number.isInteger(value) : typeof value === spec.type;
    if (!validType || (typeof value === 'number' && (!Number.isFinite(value) || value < spec.minimum || value > spec.maximum))
      || (spec.enum && !spec.enum.includes(value)) || (spec.maxLength && Array.from(value).length > spec.maxLength)) {
      throw new Error(`Invalid ${key}.`);
    }
  }
  return config;
}

const NONCE = /<!-- fc-gateway:nonce=[a-z0-9]+ -->/;
function textParts(message) {
  return typeof message.content === 'string' ? [message.content]
    : (Array.isArray(message.content) ? message.content.filter(p => p.type === 'text').map(p => p.text) : []);
}

export function requestExperiments(body, config, random = Math.random, protectedMessage = null) {
  if (!config.enabled) return body;
  let result = body;
  const messages = body.messages || [];
  if (config.nonce !== 'off' && !body.cachedContent && !body.cached_content
    && !messages.some(m => textParts(m).some(text => typeof text === 'string' && NONCE.test(text)))) {
    const marker = `<!-- fc-gateway:nonce=${Math.floor(random() * 0x100000000).toString(36)}${Math.floor(random() * 0x100000000).toString(36)} -->`;
    if (config.nonce === 'prefix') {
      result = { ...result, messages: [{ role: 'system', content: marker }, ...messages] };
    } else {
      let index = -1;
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m !== protectedMessage && m.role === 'user' && !m.tool_calls && !m.function_call
          && textParts(m).some(text => typeof text === 'string' && text.trim() && !/^\s*<(?:think|thinking|konatan_planning)/i.test(text))) {
          index = i;
          break;
        }
      }
      if (index >= 0) {
        const message = messages[index];
        const content = typeof message.content === 'string' ? message.content + '\n' + marker
          : [...message.content, { type: 'text', text: marker }];
        result = { ...result, messages: messages.map((m, i) => i === index ? { ...m, content } : m) };
      }
    }
  }
  if (config.system_whitespace) {
    // Select once even when already salted: replay must not move to another system block.
    const items = result.messages || [];
    const index = items.findIndex(m => m !== protectedMessage && m.role === 'system' && typeof m.content === 'string'
      && m.content.includes('\n') && !/[<>{}\[\]`~]|__tfa_final_answer/.test(m.content));
    if (index >= 0 && !/ +\n/.test(items[index].content)) {
      const content = items[index].content.replace('\n', ' '.repeat(1 + Math.floor(random() * 3)) + '\n');
      result = { ...result, messages: items.map((m, i) => i === index ? { ...m, content } : m) };
    }
  }
  if (config.sampling_jitter > 0) {
    for (const [key, max] of [['temperature', 2], ['top_p', 1]]) {
      const value = result[key];
      // Exact endpoints, absent values and provider-specific out-of-range values stay intact.
      if (typeof value === 'number' && value > 0 && value < max) {
        const next = Math.max(0, Math.min(max, value + (random() * 2 - 1) * config.sampling_jitter));
        result = { ...result, [key]: Number(next.toFixed(6)) };
      }
    }
  }
  if (config.disable_provider_fallbacks) {
    if (result.provider != null && (typeof result.provider !== 'object' || Array.isArray(result.provider))) {
      throw new Error('provider must be an object to set allow_fallbacks.');
    }
    result = { ...result, provider: { ...result.provider, allow_fallbacks: false } };
  }
  return result;
}

export function repairThought(text, marker) {
  if (!marker || typeof text !== 'string') return text;
  const boundary = text.indexOf(marker);
  if (boundary < 0 || text.indexOf(marker, boundary + marker.length) >= 0) return text;
  // Parse only a leading thought block. Code/examples and ambiguous nesting stay unchanged.
  const open = /^\s*<(think|thinking|konatan_planning~?)>/.exec(text);
  if (!open || boundary < open[0].length || /```|~~~/.test(text.slice(0, boundary))) return text;
  const tags = text.slice(open[0].length).match(/<\/?(?:think|thinking|konatan_planning~?)>/gi);
  if (tags?.length) return text;
  return text.slice(0, boundary) + `</${open[1]}>\n` + text.slice(boundary);
}

// A buffered response is emitted as SSE framing, not artificially paced token streaming.
export function completionSse(body, includeUsage = false) {
  const { choices, usage, ...metadata } = body;
  const frame = value => 'data: ' + JSON.stringify({ ...metadata, object: 'chat.completion.chunk',
    ...(includeUsage ? { usage: null } : {}), ...value }) + '\n\n';
  const events = [];
  for (const choice of choices) {
    const delta = { ...choice.message };
    const textFields = {};
    for (const key of ['reasoning_content', 'reasoning', 'content']) {
      if (typeof delta[key] === 'string') { textFields[key] = delta[key]; delete delta[key]; }
    }
    if (delta.tool_calls) delta.tool_calls = delta.tool_calls.map((call, index) => ({ ...call, index }));
    events.push(frame({ choices: [{ ...choice, delta, message: undefined, logprobs: null, finish_reason: null }] }));
    for (const [key, text] of Object.entries(textFields)) {
      const points = Array.from(text);
      // Preserve token/logprob alignment when requested; ordinary text has bounded frames.
      const size = key === 'content' && choice.logprobs ? Math.max(1, points.length) : 2048;
      for (let start = 0; start < points.length; start += size) {
        events.push(frame({ choices: [{ index: choice.index, delta: { [key]: points.slice(start, start + size).join('') },
          ...(key === 'content' && choice.logprobs ? { logprobs: choice.logprobs } : {}), finish_reason: null }] }));
      }
    }
    events.push(frame({ choices: [{ ...choice, delta: {}, message: undefined, logprobs: null }] }));
  }
  if (includeUsage && usage != null) events.push(frame({ choices: [], usage }));
  return events.join('') + 'data: [DONE]\n\n';
}
