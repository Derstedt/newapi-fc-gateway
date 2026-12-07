export const DEFAULT_TOOL_NAME = '__tfa_final_answer';
export const DEFAULT_CONTENT_KEY = 'content';
export const DEFAULT_INSTRUCTION = `Write your complete user-facing final answer by calling {{tool_name}} once.
The {{content_key}} argument is the answer itself: preserve the requested depth, language, Markdown, equations and code.
Use the other available tools normally when needed. Finish their work before giving the final answer.
Do not repeat that answer in ordinary text, and do not wait for a result from this final-answer tool.`;
export const DEFAULT_CONTINUATION = 'Continue the previous answer from its interruption. Output only the continuation, without repeating previous text or adding an introduction. Preserve its language and format.';
export const DEFAULT_OUTPUT = Object.freeze({ name: DEFAULT_TOOL_NAME, contentKey: DEFAULT_CONTENT_KEY, allowExtra: false });

export const toolProperties = {
  fc_tool_name: {
    type: 'string', title: { en: 'Final-answer tool name', zh: 'FC 正文工具名称' }, default: DEFAULT_TOOL_NAME,
    minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$', examples: ['deliver_answer'],
    description: { en: 'Letters, digits, _ or -, up to 64 characters. The tool choice and decoder use this name together. Blank restores the default.', zh: '支持英文字母、数字、下划线和短横线，最长 64 字符。工具选择与响应提取同步使用此名称；留空恢复默认。' },
  },
  fc_tool_description: {
    type: 'string', format: 'textarea', title: { en: 'Final-answer tool description', zh: 'FC 工具用途描述' }, maxLength: 16384,
    default: 'Deliver the complete final answer to the user. This is an output channel, not an external action.',
    description: { en: 'Sent as function.description. Describe the desired task, style and output. Replaces the default description; blank restores it.', zh: '上传为 function.description，可描述任务、文风和输出要求；完整替换默认描述，留空恢复默认。' },
  },
  fc_content_key: {
    type: 'string', title: { en: 'Answer parameter name', zh: '正文参数名称' }, default: DEFAULT_CONTENT_KEY,
    minLength: 1, maxLength: 128, examples: ['text'],
    description: { en: 'The top-level string argument extracted as the answer. Custom schemas must declare and require this exact key. Not a nested JSON path.', zh: '从工具参数中提取为正文的顶层字符串字段；自定义 Schema 必须声明并必填同名字段。不是嵌套 JSON 路径。' },
  },
  fc_content_description: {
    type: 'string', format: 'textarea', title: { en: 'Answer parameter description', zh: '正文参数描述' }, maxLength: 16384,
    default: 'The complete user-facing answer.',
    description: { en: 'Description in the generated single-string schema. A custom parameters schema replaces this field too; edit its description there.', zh: '自动生成单字符串参数 Schema 时使用，可写语言、叙事及格式要求；使用自定义 Schema 时以其中的 description 为准。' },
  },
  fc_parameters: {
    type: 'object', format: 'json', title: { en: 'Custom tool parameters JSON Schema', zh: 'FC 自定义参数 JSON Schema' }, default: {},
    description: { en: 'Blank or {} generates the default schema. Otherwise replaces function.parameters completely. Require a top-level string answer field; other arguments are not shown. Schema support depends on the provider.', zh: '留空或 {} 自动生成默认结构；否则完整替换 function.parameters。须有必填的顶层字符串正文参数；允许其他参数但不展示它们。高级 Schema 关键字由上游决定是否支持。' },
  },
  fc_prompt_enabled: {
    type: 'boolean', title: { en: 'Inject FC guidance', zh: '注入 FC 引导提示词' }, default: true,
    description: { en: 'Off keeps the tool declaration and tool choice but injects no guidance message. Saved text is retained. Blank text alone restores the default.', zh: '关闭后保留工具声明和工具选择，但不注入引导消息；已填写文本仍保留。仅清空文本会恢复默认提示词。' },
  },
  fc_prompt: {
    type: 'string', format: 'textarea', title: { en: 'FC guidance prompt', zh: 'FC 引导提示词' }, default: DEFAULT_INSTRUCTION, maxLength: 32768,
    description: { en: 'Replaces the whole instruction. Only {{tool_name}} and {{content_key}} are substituted; all other text stays literal. No hidden instruction is appended. Blank restores the default.', zh: '完整替换引导内容。仅替换 {{tool_name}} 和 {{content_key}}；其他文本原样保留，不另加隐藏指令。留空恢复默认；不注入请关闭对应开关。' },
  },
  fc_prompt_role: {
    type: 'string', title: { en: 'FC guidance role', zh: 'FC 引导消息角色' }, default: 'system', enum: ['system', 'user'],
    enumTitles: [{ en: 'System', zh: '系统消息' }, { en: 'User', zh: '用户消息' }],
    description: { en: 'Role of the separate guidance message. Existing messages keep their roles and content. Default: system.', zh: '独立引导消息的角色；不修改原消息角色或内容。默认 system。' },
  },
  fc_prompt_position: {
    type: 'string', title: { en: 'FC guidance position', zh: 'FC 引导消息位置' }, default: 'prepend', enum: ['prepend', 'append'],
    enumTitles: [{ en: 'Before all messages', zh: '全部消息之前' }, { en: 'After all messages', zh: '全部消息之后' }],
    description: { en: 'Default: prepend. Append changes the final turn and can interfere with assistant prefill. Neither mode rewrites existing messages.', zh: '默认放在全部消息之前；放在末尾会改变最后一轮角色，可能影响 assistant 预填充。两种模式均不重写原消息。' },
  },
};

function toolObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Validate only the portable extraction contract, not every vendor's JSON Schema dialect.
export function compileTool(config = {}) {
  const values = {};
  for (const [key, spec] of Object.entries(toolProperties)) {
    const value = config[key] === undefined ? spec.default : config[key];
    if (typeof value !== spec.type || (spec.type === 'object' && !toolObject(value))
      || (spec.enum && !spec.enum.includes(value))
      || (spec.pattern && !new RegExp(spec.pattern).test(value))
      || (spec.maxLength && Array.from(value).length > spec.maxLength)
      || (spec.minLength && Array.from(value).length < spec.minLength)) {
      throw new Error(`Invalid ${key}.`);
    }
    values[key] = value;
  }
  const name = values.fc_tool_name, contentKey = values.fc_content_key;
  let parameters = values.fc_parameters;
  const custom = Object.keys(parameters).length > 0;
  if (!custom) {
    parameters = { type: 'object', properties: { [contentKey]: { type: 'string', description: values.fc_content_description } },
      required: [contentKey], additionalProperties: false };
  } else if (parameters.type !== 'object' || !toolObject(parameters.properties)
    || !Object.hasOwn(parameters.properties, contentKey) || parameters.properties[contentKey]?.type !== 'string'
    || !Array.isArray(parameters.required) || !parameters.required.includes(contentKey)
    || parameters.required.some(key => typeof key !== 'string' || !Object.hasOwn(parameters.properties, key))) {
    throw new Error('fc_parameters must declare and require the top-level string answer parameter named by fc_content_key.');
  }
  const instruction = values.fc_prompt_enabled ? {
    role: values.fc_prompt_role,
    content: values.fc_prompt.replace(/\{\{(tool_name|content_key)\}\}/g,
      (_, key) => key === 'tool_name' ? name : contentKey),
  } : null;
  return {
    tool: { type: 'function', function: { name, description: values.fc_tool_description, parameters } },
    instruction, position: values.fc_prompt_position,
    output: { name, contentKey, allowExtra: custom && (Object.keys(parameters.properties).length > 1 || parameters.additionalProperties !== false) },
  };
}
