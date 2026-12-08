# 提示词缓存兼容（v2.4.0）

## 2.4.0 输入封装与缓存优先

当前版本可选输入工具结果封装，默认关闭。动态输入只进入就地工具结果，不进入固定工具声明。选择 `cache_layout=stable` 后固定前置 FC 引导与静态工具，停用 nonce、空格及采样扰动；已保存的非活动设置不执行。新增轮次不会重写旧用户消息的封装或 ID，缓存标记随原载荷保留。见 [完整说明](INPUT_CACHE.md)。

“仅包装输出”本身不等于缓存失效；真正要核查的是哪些内容在工具、系统与历史前缀中发生了变化。任何位于本插件之后的内容注入仍由其自身链路负责。这里验证请求前缀，不保证供应商命中，也不声称恢复了原生 FC 生成历史的签名。

以下原生宿主字段/Claude转换结论为当时固定 `v1.0.0-rc.51` 的核查记录，不将其当作所有未来宿主版本的保证。

## 原有输出 FC 行为（v2.1.1 起）

FC 会固定增加一条 system 指令和一个正文工具。它改变了原请求的提示词前缀；相同 FC 请求之间的前缀仍稳定，可以由供应商复用。原模型名与 FC 别名之间切换、改变工具定义或工具选择策略，不能按同一提示词前缀判断缓存。

v2.1.1 补齐显式工具缓存的覆盖范围：原 `tools` 中有 `cache_control: {"type":"ephemeral"}` 时，将正文工具插到首个带该标记的工具之前。原工具相对顺序不变，原标记仍留在原工具上，有效期不变，也不增加断点。原本位于断点后的动态工具仍在断点之后。

没有工具缓存标记时，正文工具继续追加到末尾，保持 v2.1.0 的请求布局。明确 `tool_choice: "none"`、指定工具等旁路规则不变。代码不自动生成缓存 Key，也不替调用者开启缓存。

以下字段到达本项目后均原样保留：

| 位置 | 内容 |
| --- | --- |
| 请求顶层 | `prompt_cache_key`、`prompt_cache_options`、`prompt_cache_retention`、`cache_salt`、`cache_control` |
| 原消息与内容块 | `cache_control`、`prompt_cache_breakpoint` 和各自选项 |
| 原工具 | `cache_control` 及 TTL |
| JSON / SSE 响应 | 完整 `usage`，包括 `prompt_tokens_details.cached_tokens`、缓存写入明细及供应商扩展字段 |

适配器不解释这些字段的供应商含义；字段是否被接受及支持哪些值，由实际模型接口决定。SSE 响应的 HTTP `Cache-Control: no-cache` 控制浏览器和代理缓存，与供应商的提示词缓存无关。

## 原生 New API 插件的接口范围

已核对 New API `v1.0.0-rc.51`：外层请求经过宿主的 OpenAI 请求类型转换和序列化后，才进入 Provider `convertRequest`。因此，到达插件的字段还取决于宿主支持的请求结构。

- `prompt_cache_key`、`prompt_cache_options`、`prompt_cache_retention` 和 `cache_salt` 已在宿主 OpenAI 请求结构中声明，插件继续保留。
- 原消息的 content blocks 可以保留缓存标记。
- 顶层和工具级的 Anthropic `cache_control` 不在该 OpenAI 请求结构内，会在进入插件前丢失。
- 内层原渠道若执行 OpenAI Chat → Claude Messages 转换，会重新构造 tools、system 与 text blocks，未复制这些 `cache_control` 标记。

所以，工具断点适配适用于这些标记确实到达转换核心、且后续上游支持它们的链路，例如独立网关连接支持该扩展的 OpenAI 兼容服务。原生插件回环到 New API 原 Claude 渠道时，按下一节配置自动缓存。

## New API 原 Claude 渠道：在协议转换后开启自动缓存

在**实际发向 Anthropic 的原供应商渠道**中打开：

**请求与响应 → 参数覆盖 → 可视化编辑 → JSON 文本**

加入下面的条件规则；已有 `operations` 数组时，将这条操作追加进去，保留其他规则：

```json
{
  "operations": [
    {
      "path": "cache_control",
      "mode": "set",
      "value": { "type": "ephemeral" },
      "keep_origin": true,
      "conditions": [
        {
          "path": "tools.#(name==\"__tfa_final_answer\").name",
          "mode": "full",
          "value": "__tfa_final_answer"
        }
      ]
    }
  ]
}
```

New API 会先将请求转换为 Claude 格式，再应用渠道参数覆盖，最后发给供应商。这样，自动缓存字段在协议转换完成后加入，覆盖从工具、system 到最后一个可缓存消息块的前缀。

这项配置放在**原 Claude 渠道**。规则通过转换后工具定义中的 `__tfa_final_answer` 识别 FC 请求；`keep_origin: true` 保留已有顶层缓存配置。普通原生请求没有这个工具，条件不匹配，原缓存策略保持原样。

Anthropic 的默认有效期为 5 分钟；支持 1 小时缓存的上游可在规则的 `value` 中增加 `"ttl": "1h"`。使用条件规则避免对整条渠道无差别加自动缓存：自动与显式缓存共用断点额度，直接叠加可能超过四个断点或与最后一个显式断点的 TTL 冲突。

这里的自动缓存用于支持该字段的 Anthropic Messages 接口或兼容上游。其他提供商和运行时使用自己的缓存参数，不套用此配置。

这无需修改 New API 源码、增加容器或安装第二个请求处理插件。

## 更新与检查

原生插件：上传仓库 `dist/newapi-fc.plugin.js` 并激活当前 **2.4.0**；现有渠道和模型选择保留。独立网关：更新代码并按 [GATEWAY.md](GATEWAY.md) 重建或重启。

检查实际缓存时，使用同一个 FC 别名、相同工具和稳定的消息前缀，在供应商缓存有效期内重复请求。关注其返回的 `usage` 缓存读取／写入字段；流式调用使用 `stream_options.include_usage: true`。最短缓存长度、有效期、写入和读取规则以供应商接口为准。

## v2.1.1 历史验证记录

本次新增 13 项测试：10 项核心／插件契约测试，3 项真实本地 HTTP 网关测试。修改前，4 项核心断点覆盖测试和 1 项 HTTP 断点覆盖测试失败；其余字段保留、前缀稳定和统计回传测试确认旧版已有行为。最小修正后这些测试全部通过。

完整结果：**125 项 JavaScript + 9 项 Python 安装器测试，合计 134 项通过**。单文件插件已重新构建。测试验证字段传递、请求前缀及响应信息；未用本地模拟结果声称实际供应商已经命中缓存。

两位独立审查者核查了代码、测试和部署说明。审查发现渠道级无条件自动缓存会影响同渠道已有的原生缓存调用，部署规则已改为只匹配正文工具并保留已有配置。条件 JSON 按 rc.51 参数覆盖实现及其实际 `ojson` 依赖核对；当前环境没有 Go 工具链，未将源码核查写成宿主运行测试。

## 核查依据

- [OpenAI Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [OpenAI Chat Completions 参数](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
- [Anthropic 工具与缓存断点](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching)
- [Anthropic 自动缓存与显式断点](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [New API 渠道参数覆盖](https://docs.newapi.pro/zh/docs/guide/feature-guide/admin/channel)
- [rc.51 OpenAI 请求结构](https://github.com/QuantumNous/new-api/blob/v1.0.0-rc.51/relaykit/dto/openai_request.go)
- [rc.51 OpenAI → Claude 转换](https://github.com/QuantumNous/new-api/blob/v1.0.0-rc.51/relaykit/relayconvert/internal/oai_chat/to_claude_messages_req.go)
- [rc.51 请求转换、参数覆盖与发送顺序](https://github.com/QuantumNous/new-api/blob/v1.0.0-rc.51/relay/compatible_handler.go)
- [rc.51 条件匹配、缺失字段与 keep_origin](https://github.com/QuantumNous/new-api/blob/v1.0.0-rc.51/relay/common/override.go)
- [宿主 JSON 查询库的数组查询解析](https://github.com/MoeForge/moego/blob/v0.1.0-alpha.3/ojson/cpath.go)
