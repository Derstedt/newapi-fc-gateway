import { normalizeConfig } from './aliases.js';
import { toolProperties } from './tool-config.js';
import { stabilityProperties } from './stability.js';

// This is the native channel editor's schema, not a second settings store.
export const channelConfig = {
  type: 'object',
  properties: {
    enabled: stabilityProperties.enabled,
    publish_aliases: {
      type: 'boolean', title: { en: 'Publish model aliases', zh: '发布模型别名' }, default: true,
      description: { en: 'Off publishes no aliases and rejects this channel’s alias requests. Clearing the model list instead restores *.', zh: '关闭后不发布或接受此渠道的别名请求。清空模型列表会恢复 *，需要停用发布时请用此开关。默认开启。' },
    },
    models: {
      type: 'array', title: { en: 'Original model patterns', zh: '原模型选择规则' }, default: ['*'],
      items: { type: 'string', title: { en: 'Model pattern', zh: '模型规则' } }, examples: [['gemini-*', 'claude-*']],
      description: { en: 'One exact name or * pattern per line. Blank means all models (*). Refresh and save the channel model list after editing.', zh: '每行一个原模型精确名或 * 通配规则；留空恢复 *（全部）。修改后重新获取并保存渠道模型列表。' },
    },
    exclude: {
      type: 'array', title: { en: 'Excluded model patterns', zh: '排除的原模型规则' }, default: [],
      items: { type: 'string', title: { en: 'Model pattern', zh: '模型规则' } }, examples: [['*-embedding*']],
      description: { en: 'One excluded name or * pattern per line. Blank excludes nothing. Refresh the channel model list after editing.', zh: '每行一个要排除的精确名或 * 通配规则；留空不排除。修改后刷新渠道模型列表。' },
    },
    prefix: {
      type: 'string', title: { en: 'Alias prefix', zh: '别名前缀' }, default: '', examples: ['fc/'],
      description: { en: 'Blank means no prefix. A nonempty prefix is required when the suffix is disabled or empty.', zh: '留空表示无前缀；关闭或设空后缀时必须填写前缀，例如 fc/。修改后刷新渠道模型列表。' },
    },
    suffix_enabled: {
      type: 'boolean', title: { en: 'Use alias suffix', zh: '启用别名后缀' }, default: true,
      description: { en: 'Off removes the suffix while retaining its saved value. Set a prefix first. Clearing the suffix text instead restores -fc.', zh: '关闭后使用空后缀，原填写值仍保留；请先填写前缀。直接清空后缀输入框会恢复 -fc。默认开启。' },
    },
    suffix: {
      type: 'string', title: { en: 'Alias suffix', zh: '别名后缀' }, default: '-fc', examples: ['-fc'],
      description: { en: 'Blank restores -fc. Use the suffix switch for prefix-only aliases. Refresh the channel model list after editing.', zh: '留空恢复默认 -fc。仅使用前缀时请关闭“启用别名后缀”；修改后刷新渠道模型列表。' },
    },
    ...stabilityProperties,
    ...toolProperties,
    with_tools: {
      type: 'string', title: { en: 'Choice with business tools', zh: '已有业务工具时的选择策略' }, default: 'required',
      enum: ['required', 'auto'],
      enumTitles: [{ en: 'Require a tool choice', zh: '必须选择工具' }, { en: 'Let the model choose', zh: '模型自动选择' }],
      description: { en: 'Used when FC is active and business tools exist. Explicit client tool constraints still take precedence.', zh: '仅在 FC 生效且存在业务工具时使用；客户端明确的工具约束仍优先。默认必须选择工具。' },
    },
  },
};

export function channelSettings(input = {}) {
  const switches = {};
  for (const key of ['publish_aliases', 'suffix_enabled']) {
    const value = input[key] === undefined ? channelConfig.properties[key].default : input[key];
    if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean.`);
    switches[key] = value;
  }
  return normalizeConfig({
    models: channelConfig.properties.models.default,
    ...input,
    ...(!switches.publish_aliases ? { models: [] } : {}),
    ...(!switches.suffix_enabled ? { suffix: '' } : {}),
  });
}
