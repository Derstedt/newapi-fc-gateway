// Native-provider controls. Defaults deliberately preserve the FC-only path.
export const stabilityProperties = {
  enabled: { type: 'boolean', title: { en: 'Enable processing', zh: '处理总开关（关闭后仅映射别名）' }, default: true },
  fc_enabled: { type: 'boolean', title: { en: 'Final-answer function', zh: 'FC 正文输出' }, default: true },
  transport: { type: 'string', title: { en: 'Upstream transport', zh: '传输模式：preserve 实时 / buffered 缓冲' }, enum: ['preserve', 'buffered'], default: 'preserve' },
  continuation: { type: 'string', title: { en: 'Continuation policy', zh: '续写：off / truncated 长度截断 / short 加短回复启发式' }, enum: ['off', 'truncated', 'short'], default: 'off' },
  max_continuations: { type: 'integer', title: { en: 'Additional request limit', zh: '额外请求上限（含空回重试）' }, minimum: 0, maximum: 8, default: 1 },
  short_response_chars: { type: 'integer', title: { en: 'Short-response threshold', zh: '短回复阈值（Unicode 字符）' }, minimum: 1, maximum: 10000, default: 300 },
  retry_empty: { type: 'boolean', title: { en: 'Retry empty text', zh: '重试无正文响应（不重试拒绝/过滤）' }, default: false },
  overlap_chars: { type: 'integer', title: { en: 'Overlap window', zh: '续写去重窗口（0 关闭，可能误删有意重复）' }, minimum: 0, maximum: 256, default: 0 },
  nonce: { type: 'string', title: { en: 'Cache experiment nonce', zh: '缓存实验随机标记：off / prefix / last_user' }, enum: ['off', 'prefix', 'last_user'], default: 'off' },
  system_whitespace: { type: 'boolean', title: { en: 'Plain system whitespace experiment', zh: '纯文本系统消息空格扰动（实验）' }, default: false },
  sampling_jitter: { type: 'number', title: { en: 'Sampling jitter amplitude', zh: '采样参数扰动幅度（0 关闭）' }, minimum: 0, maximum: 0.05, default: 0 },
  disable_provider_fallbacks: { type: 'boolean', title: { en: 'Disable provider fallbacks', zh: '设置 provider.allow_fallbacks=false' }, default: false },
  thought_repair_marker: { type: 'string', title: { en: 'Explicit answer boundary', zh: '思考标签修复的正文分界标记（空串关闭）' }, maxLength: 256, default: '' },
  diagnostics: { type: 'boolean', title: { en: 'Response diagnostics', zh: '响应附加诊断元数据（不记录正文）' }, default: false },
};

export function stabilityConfig(input = {}) {
  const config = {};
  for (const [key, spec] of Object.entries(stabilityProperties)) {
    const value = input[key] === undefined ? spec.default : input[key];
    const validType = spec.type === 'integer' ? Number.isInteger(value) : typeof value === spec.type;
    if (!validType || (typeof value === 'number' && (!Number.isFinite(value) || value < spec.minimum || value > spec.maximum))
      || (spec.enum && !spec.enum.includes(value)) || (spec.maxLength && value.length > spec.maxLength)) {
      throw new Error(`Invalid ${key}.`);
    }
    config[key] = value;
  }
  if (config.enabled && config.transport !== 'buffered'
    && (config.continuation !== 'off' || config.retry_empty || config.thought_repair_marker)) {
    throw new Error('Continuation, empty retry and thought repair require transport=buffered.');
  }
  return config;
}

const NONCE = /<!-- fc-gateway:nonce=[a-z0-9]+ -->/;
function textParts(message) {
  return typeof message.content === 'string' ? [message.content]
    : (Array.isArray(message.content) ? message.content.filter(p => p.type === 'text').map(p => p.text) : []);
}

export function requestExperiments(body, config, random = Math.random) {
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
        if (m.role === 'user' && !m.tool_calls && !m.function_call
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
    const index = items.findIndex(m => m.role === 'system' && typeof m.content === 'string'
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
