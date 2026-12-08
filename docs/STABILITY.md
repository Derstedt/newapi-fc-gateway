> **2.3.1 更新：** 设置现在按模式隐藏，隐藏的非活动设置不会参与请求。参数编辑方式互斥，旧渠道保留兼容模式。最新生效规则见 [联动面板](DEPENDENT_UI.md)；下文的旧版说明以该规则为准。

# v2.2.0：FC、缓冲续写与请求实验

本版是在原生 Provider 插件上组合功能，不把三个上传工具拼成另一台代理。原有别名规则、raw 分组回环、业务工具和真实 FC 增量解析继续使用。新设置放在**每个渠道的插件设置**中；需要不同策略时，用不同别名后缀建立渠道，客户端自行选择。独立 Node 网关仍保留原有功能，不读取本页新增选项。

## 源码比较与取舍

| 来源 | 实际机制 | 本版处理 |
| --- | --- | --- |
| 断流盾 V1 `src/server.js` | 根据短正文和结尾标点猜测中断，再请求一次续写，拼接 SSE | 保留有限续写和可选 Unicode 去重；默认只允许显式 `length`，短回复启发式单独启用；不复制终止帧缓存器 |
| 断流盾 V2 `src/serverv2.js` | 强制 `emit_answer(text)`、上游非流式，完整接收后转 SSE；拒绝业务工具 | 保留可选缓冲传输；FC 使用本仓库已有解析器，而非退化为 V2 的独占工具和假实时方案 |
| 浏览器防路由盾 v3.7 | 随机注释、同义改写、空格扰动、参数扰动、fallback 字段改写、猜测思考标签边界 | 拆成默认关闭的窄范围实验；不改历史措辞，不内置越狱同义词表，不猜第一段空行是正文边界 |
| 本仓库 v2.1.1 | 真实流式 FC 参数解码、业务工具共存、多候选/并行调用、Unicode 与缓存断点保护 | 保留 `transform.js` 和 `content-json.js`，新增两个小模块及薄适配层 |

V1 的正文和 `finish_reason` 同帧时可能因续写而丢失正文；它没有跨轮 usage 汇总，且把 `content_filter` 也纳入普通短回复判断。V2 的完整 JSON 通道避免了一部分 SSE 问题，但关闭了实时流，不能证明函数调用本身降低了异常率。浏览器盾的 WeakMap 去重无法跨 JSON 重新解析保持有效，也未筛选当前模型；随机前缀实际消耗 Token 并可能破坏正常缓存。

FC 作为输出约束，可能改变某些模型在某些任务上的行为，这是可测假说，不是保证。官方函数调用文档说明工具选择和参数约束，没有承诺更低的拒绝率。缓存命中、模型身份、供应商故障转移和模型内部判断也不是同一个机制。本插件不验证上游是否偷换模型，不恢复隐藏推理状态，不把拒绝转成成功。

## 两种传输模式

`preserve` 是默认模式。客户端请求流式时，上游也流式；沿用真实的参数增量解码，不等待整个函数 JSON。真实工具、推理字段、usage、截断原因继续传递；只转发收到的 `[DONE]`，缺少正常结束时不补造成功。

`buffered` 强制上游 `stream:false`，由 `convertResponse` 读取完整 JSON。在需要续写时返回宿主原生 `{next,state}`；客户端要求流式，则最终返回 SSE 格式的完整响应，**不是实时 Token 流**，也没有人为延迟模拟打字。普通文本和推理字符串按 2048 个 Unicode 字符分帧；有 logprobs 的正文和业务工具参数保持整体，仍受宿主的帧/响应大小限制。已提供的 usage 会随缓冲 SSE 返回，即使客户端未请求 `include_usage`，以便宿主计算额外调用用量。

Provider API v1 的 `convertStreamEvent` 没有 `next`，不能在真实流式路径启动另一次 HTTP 调用。因此开启续写、空回重试或标签修复必须同时选择 `buffered`，无效组合会在上游调用前报错。纯插件版不支持 V1 那种一边显示正文、一边断流后续接的路径，也不能接管尚未得到完整响应的 TCP 断开或 HTTP 读取失败。网络超时、取消和渠道重试仍由宿主管理。

接口依据为实施时读取的官方 `new-api-plugins/docs/plugin-api/v1.d.ts`、`new-api/pluginkit/provider.go` 及 `relay/channel/providerplugin/chain.go`。核查了 `next`、每轮鉴权、`stream:false` 和返回原始字符串的行为。**宿主必须具有这些 API v1 扩展；没有对未知旧版做最低版本保证。** 模拟 ABI/HTTP 测试不是实际 New API 容器联调。

## 开关及默认值

基础的 `models`、`exclude`、`prefix`、`suffix`、`with_tools` 不变。

| 设置 | 默认 | 作用与限制 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；关闭后仍将别名映射到原模型，但关闭 FC、缓冲、续写和实验 |
| `fc_enabled` | `true` | 独立开关 FC；关闭后可单独测试普通文本缓冲/续写 |
| `transport` | `"preserve"` | `preserve` 或 `buffered` |
| `continuation` | `"off"` | `off`、`truncated`、`short`；后者额外启用短 `stop` 回复启发式 |
| `max_continuations` | `1` | 0–8 次**额外**请求；续写和空回重试共享此预算；0 禁止额外请求 |
| `short_response_chars` | `300` | 1–10000 个 Unicode 字符；仅约束短回复启发式，不限制显式 `length` |
| `retry_empty` | `false` | 对 `stop/length` 的空正文重新发送原请求，不追加空 assistant 消息 |
| `overlap_chars` | `0` | 0–256 字符最长后缀/前缀去重；0 完全保留，避免误删有意重复 |
| `nonce` | `"off"` | `prefix` 插入一条短 system 标记；`last_user` 在最后合适的用户消息加短标记 |
| `system_whitespace` | `false` | 只扰动首个合适的纯文本多行 system 块，不改词语，不动代码/XML 等结构 |
| `sampling_jitter` | `0` | 0–0.05；仅扰动已有 temperature/top_p 的内部值，精确 0、上边界和缺省值不改 |
| `disable_provider_fallbacks` | `false` | 设置 `provider.allow_fallbacks=false`；只在整个转发链传递且上游支持时有效 |
| `thought_repair_marker` | `""` | 必须是操作者已知的唯一正文分界标记；空串关闭 |
| `diagnostics` | `false` | 附加 `fc_gateway` 元数据，不记录提示词、正文、密钥或推理内容 |

所有功能均局限于选中的插件别名渠道，不劫持全局浏览器请求。`models:["gemini-*"]` 只是例子，需换成实际渠道使用的模型名规则；不按名称宣称模型真实性。

## 续写条件、账单与失败行为

只对单候选纯文本恢复；请求包含业务工具/工具历史、指定工具、结构化响应、非文本模态、logprobs 或显式 stop 序列时旁路恢复，但仍保留原有 FC/工具兼容性。响应出现真实工具、VCP 的 `<<<[TOOL_REQUEST]`/`TOOL_RESULT` 文本块、非文本内容、非空 `refusal` 或 `content_filter` 时不发起续写。普通文本写出的拒绝没有机器可读标记时，本插件不做语义判断；尤其 `short` 可能误判完整单词 `Paris` 或无标点拒绝，故默认关闭。

已解码的可见正文用作续写上下文，推理字段不回填。复用已准备好的请求，FC 工具、输出指令及随机标记只注入一次。后续真实工具/多候选/非文本意外响应会报错，不默默丢掉它们。无进展停止；上限耗尽后保留实际结束原因，不把仍然 `length` 的输出改成 `stop`。拒绝、过滤、HTTP 错误和无效 JSON 不是自动恢复对象。

每次续写重新计算一个请求，可能改变证明、代码或叙事的后续逻辑。它不是模型内部状态的续传。预算只限制本插件发起的追加请求；宿主额外的渠道重试不在这个计数内。

响应合并报告过的数字型 usage，包括嵌套缓存/推理计数，保留一个对外响应 ID。`usage_complete` 仅表示各轮都给出了有限的 `prompt_tokens` 与 `completion_tokens`，不是所有厂商细分计数都完整的保证。缺失报告不补零；多轮有缺失时，即使关闭普通 diagnostics，也附带 `fc_gateway.usage_complete:false`，报告的总数只能作为已知小计。宿主/客户端可能移除未知元数据，生产核账仍应核对 raw 内层日志。

若后续返回 403/429/5xx，交给宿主保留原错误，不伪装成成功的半份答案；前面已经消耗的供应商用量不会自动退款。外层/内层双层计费规则沿用安装说明，开启追加请求后内层日志会增加。首轮开启恢复需把已准备的请求存入 state，超过 API v1 的 1 MiB 限额时提前拒绝；中途增长超过预留阈值则停止追加，保留已有结果和 `state_limit` 提示。

## 请求实验的准确含义

`prefix` 最容易破坏公共前缀缓存，也可能让整个长历史失去优惠和复用；`last_user` 更局部，但不能保证影响某个未知路由器。注释仍是输入 Token。两者都只加一个短标记，有显式 `cachedContent/cached_content` 时不加；标记去重跨 JSON 往返有效。空格扰动也固定只选一个块，重入不会逐块扩散。采样扰动在请求准备阶段执行一次，续写不重新扰动。

`disable_provider_fallbacks` 不能关闭 New API 自身的渠道重试、模型映射或所有供应商内部选择，也不是模型身份锁。不要为不支持该字段的上游启用它。

标签修复只处理开头的 `<think>`、`<thinking>` 或 `<konatan_planning~>` 等未闭合块，且只有一个明确 marker、无嵌套/已有闭合/代码围栏。修复只插入闭合标签，不删除内容。不猜空行，不产生缺失正文，也不改变专门 reasoning 字段；错误 marker 仍可能划错正文，故默认关闭，必须由预设作者确认。

## 可直接填写的示例

默认升级无需增加设置，仍是原有 FC 实时模式。先只启用一项变量做对照。

纯非流式对照组（保留客户端 SSE 格式，但没有 FC）：

```json
{"suffix":"-buffer","fc_enabled":false,"transport":"buffered","diagnostics":true}
```

FC + 只对显式长度截断续写一次：

```json
{"suffix":"-fc-recover","transport":"buffered","continuation":"truncated","max_continuations":1,"diagnostics":true}
```

短回复及空回实验（误触发、额外费用和延迟风险更高）：

```json
{"suffix":"-fc-experiment","transport":"buffered","continuation":"short","retry_empty":true,"max_continuations":1,"short_response_chars":300,"overlap_chars":0,"diagnostics":true}
```

缓存指纹对照组（不同时启用其他扰动）：

```json
{"suffix":"-fc-nonce","nonce":"last_user","diagnostics":true}
```

各示例与原有 models/exclude 等配置合并填写，改后缀后重新获取并保存渠道模型列表。不要把多个互相竞争的策略渠道发布成同一个别名，否则宿主选渠道会混入实验变量。

## 验证与回滚

比较原始流式、FC 实时、普通文本缓冲、FC 缓冲、FC 缓冲续写五组，再分别测试 nonce/空格/参数扰动。记录任务成功率、机器可读拒绝率与人工判定拒绝率、空正文率、实际 finish_reason、首字/总时延、调用次数、usage 与缓存量。不能只靠文风判断是否更换模型。

更新只需上传 2.2.0 构建 JS 并激活，已有 raw 分组和 Key 不变。本次仓库更新不会自动部署或更改你的实例。关闭新选项即可回到默认 FC 路径；`enabled:false` 可仅保留别名；彻底回滚可在宿主激活原 2.1.1 版本。
