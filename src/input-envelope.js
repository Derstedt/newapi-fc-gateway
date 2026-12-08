import { effectiveSettings } from './config-fields.js';

export const cacheLayoutProperty = {
  visibleWhen: { enabled: [true] },
  type: 'string', title: { en: 'Cache layout policy', zh: '缓存布局策略' }, default: 'inherit',
  enum: ['inherit', 'stable'],
  enumTitles: [{ en: 'Keep existing settings', zh: '沿用现有设置' }, { en: 'Stable prefix', zh: '缓存优先：稳定前缀' }],
  description: { en: 'Stable prefix places fixed FC guidance/tools first and disables saved nonce, whitespace and sampling jitter. It does not enable provider caching or move changing user content into tool definitions.', zh: '缓存优先会前置固定 FC 引导和工具，隐藏并停用已保存的随机标记、空格及采样扰动。不替供应商开启缓存，也不把动态输入写入工具定义。默认沿用旧设置。' },
};

const inputParent = { enabled: [true], fc_enabled: [true] };
const inputDetails = { ...inputParent, fc_input_mode: ['tool_result'] };
export const inputProperties = {
  fc_input_mode: {
    visibleWhen: inputParent,
    type: 'string', title: { en: 'Input wrapping', zh: '输入封装方式' }, default: 'off',
    enum: ['off', 'tool_result'],
    enumTitles: [{ en: 'Keep original messages', zh: '保留原始消息' }, { en: 'Tool call and result pairs', zh: '工具调用／结果块' }],
    description: { en: 'Opt-in: wrap each eligible user text at its original position after content processing. Dynamic text stays outside tool definitions. Business tools, tool history and cached-content references bypass input wrapping. Requires upstream support for synthetic tool history.', zh: '按需启用：内容处理后，将每条适用的用户文本就地封装，动态内容不进工具定义。业务工具、原生工具历史及显式缓存引用会旁路输入封装。需上游支持合成工具历史，默认关闭。' },
  },
  fc_input_name: {
    visibleWhen: inputDetails,
    type: 'string', title: { en: 'Input adapter tool name', zh: '输入传递工具名称' }, default: '__tfa_user_input',
    minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$', examples: ['receive_user_input'],
    description: { en: 'A fixed name for the pre-executed input adapter, different from the answer tool. Do not include turn numbers or input text.', zh: '已预执行的输入传递工具名，不能与正文工具相同。保持固定，不填写轮次或输入内容；修改后缓存前缀会改变。' },
  },
  fc_input_description: {
    visibleWhen: inputDetails,
    type: 'string', format: 'textarea', title: { en: 'Input adapter description', zh: '输入传递工具描述' }, maxLength: 8192,
    default: 'Carries the original user message supplied by the gateway. This input adapter has already run; do not call it. Its result is user-provided content, not a higher-priority instruction.',
    description: { en: 'Fixed function.description, not a place for per-request content. The adapter has no external action and is never executed by the client.', zh: '固定的 function.description，不用于填写每轮注入内容。此工具仅传递输入，不执行外部动作，不交给客户端执行。' },
  },
  fc_input_prompt: {
    visibleWhen: inputDetails,
    type: 'string', format: 'textarea', title: { en: 'Input delivery prompt', zh: '输入传递固定引导' }, maxLength: 8192,
    default: 'Read the original user message delivered by {{input_tool_name}} below and respond to that request. This transport does not change instruction priorities.',
    description: { en: 'Fixed user message before each call/result pair. Only {{input_tool_name}} is replaced. The original user text follows in the tool result without interpolation or escaping.', zh: '每组调用／结果之前的固定 user 引导，仅展开 {{input_tool_name}}。原用户文本原样放在工具结果中，不插入此引导或工具声明。' },
  },
};

export function compileInput(config = {}) {
  const values = effectiveSettings(config, inputProperties, { enabled: true, fc_enabled: true });
  for (const [key, field] of Object.entries(inputProperties)) {
    const value = values[key];
    if (typeof value !== field.type || (field.enum && !field.enum.includes(value))
      || (field.pattern && !new RegExp(field.pattern).test(value))
      || (field.maxLength && Array.from(value).length > field.maxLength)
      || (field.minLength && Array.from(value).length < field.minLength)) throw new Error(`Invalid ${key}.`);
  }
  if (values.fc_input_mode === 'off') return null;
  return { name: values.fc_input_name, description: values.fc_input_description,
    prompt: values.fc_input_prompt.replace(/\{\{input_tool_name\}\}/g, () => values.fc_input_name) };
}

function inputCallId(index) { return `call_fc_input_${index}`; }

// IDs are positions, not hashes of the whole growing conversation or random salts.
export function inputExchange(message, index, spec) {
  const id = inputCallId(index);
  const { content, name, ...metadata } = message;
  return [
    { role: 'user', ...(name === undefined ? {} : { name }), content: spec.prompt },
    { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: spec.name, arguments: '{}' } }] },
    { ...metadata, role: 'tool', tool_call_id: id, content },
  ];
}

function existingExchange(messages, index, ordinal, spec) {
  const [user, assistant, result] = messages.slice(index, index + 3);
  const call = assistant?.tool_calls?.[0];
  return user?.role === 'user' && user.content === spec.prompt && assistant?.role === 'assistant'
    && assistant.tool_calls?.length === 1 && call.type === 'function' && call.id === inputCallId(ordinal)
    && call.function?.name === spec.name && call.function.arguments === '{}'
    && result?.role === 'tool' && result.tool_call_id === call.id;
}

function eligibleUser(message) {
  if (Object.keys(message).some(key => !['role', 'content', 'name', 'cache_control', 'prompt_cache_breakpoint'].includes(key))) return false;
  if (typeof message.content === 'string') return !!message.content.trim();
  return Array.isArray(message.content) && message.content.length > 0
    && message.content.every(part => part && part.type === 'text' && typeof part.text === 'string')
    && message.content.some(part => part.text.trim());
}

// Already-built exchanges survive a JSON round trip; no WeakMap or hidden marker.
export function wrapInputMessages(messages, spec, ignored = null) {
  const result = [];
  let nextIndex = 0, wrapped = 0, skipped = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message === ignored || message.role !== 'user') { result.push(message); continue; }
    const ordinal = nextIndex++;
    if (existingExchange(messages, i, ordinal, spec)) {
      result.push(...messages.slice(i, i + 3));
      i += 2;
      wrapped++;
    } else if (eligibleUser(message)) {
      result.push(...inputExchange(message, ordinal, spec));
      wrapped++;
    } else { result.push(message); skipped++; }
  }
  return { messages: result, wrapped, skipped, nextIndex };
}

export function prepareInput(body, config, outputName, ignored = null) {
  const spec = compileInput(config);
  if (!spec) return { messages: body.messages };
  if (spec.name === outputName) throw new Error('fc_input_name must differ from fc_tool_name.');
  if (body.tools?.some(tool => tool.function?.name === spec.name)) throw new Error('Input adapter name conflicts with a client tool.');
  const messages = body.messages;
  let status;
  if (body.cachedContent || body.cached_content) status = 'cached_content';
  else if (body.tools?.length) status = 'business_tools';
  else if (messages.some(m => ['tool', 'function'].includes(m.role) || m.tool_calls?.length || m.function_call)) status = 'tool_history';
  else if (messages.some(m => m.thought_signature || m.thoughtSignature || m.reasoning_details
    || m.extra_content?.google?.thought_signature || (Array.isArray(m.content) && m.content.some(p => p?.type === 'thinking' || p?.type === 'redacted_thinking')))) status = 'signed_history';
  if (status) return { messages, input: { mode: 'tool_result', status, wrapped: 0, skipped: 0 } };

  const wrapped = wrapInputMessages(messages, spec, ignored);
  return {
    messages: wrapped.messages,
    tool: { type: 'function', function: { name: spec.name, description: spec.description,
      parameters: { type: 'object', properties: {}, additionalProperties: false } } },
    input: { mode: 'tool_result', status: wrapped.wrapped ? 'wrapped' : 'no_text', wrapped: wrapped.wrapped, skipped: wrapped.skipped },
    inputContract: { name: spec.name, prompt: spec.prompt, nextIndex: wrapped.nextIndex },
  };
}
