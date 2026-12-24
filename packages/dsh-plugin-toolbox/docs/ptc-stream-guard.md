# PTC 工具参数流防复读方案

状态：0.4.0 已实现提示词、检测及单次重试。目标包：`@caiqy/dsh-plugin-toolbox`。不修改宿主、模型网关、PTC 执行器或用户预设。

## 故障与目标

一次匿名化的故障样本指向 `run_code` 调用。首轮持续 205.716 秒，工具参数共 9,910 片、63,813 字符，`description` 中同一句话出现 1,494 次。直到用户停止，仍在输出，首轮没有 `tool/call`。继续后工具调用到结果仅 375 毫秒。这排除了本次 PTC 执行超时，不能区分模型退化、网关重复转发或客户端解析问题。

离线按原始分片和相邻时间差回放：第 76 片时描述为 253 字符，第 77 片为 264 字符，距首片 4.435 秒。相同英文短语连续出现六次的样例约在第 22.8 秒才命中。因此首版优先限制描述长度，而非仅检测相同片段。此为离线阈值估算，不是线上拦截耗时。

## 实现边界

- `src/ptc-stream.ts` 为 `systemPrompt.section` 注册 `toolbox:ptc-description`，在当前作用域可见 `run_code` 且 `ptcPrompt` 打开时提供短摘要约束。保留官方工具说明和权限规则，不改预设。
- 从 `profileContext.installAnchor` 定位宿主 `dsh-agent-loop` 使用的 `dsh-llm`，调用同一模块的 `isAgentLoopRequest`（对象身份标记不随复制继承）。仅包装标记有效、声明 `run_code` 且与 `agent/request` 会话 ID、取消信号匹配的流。宿主不提供标记 API 时放行；不对辅助流消耗恢复额度。`ptcGuard` 在每次请求开始时读取，默认 `off`。
- 每条流按块索引独立解析。仅声明 `run_code` 的主请求允许名称或 ID 为空；显式其他名称不处理，非空 ID 冲突时放行。多工具流须有稳定的调用 ID，名称延迟时暂存最多 4096 个 UTF-16 单元。无法确认身份的块放行，不记录参数。
- `src/ptc-guard.ts` 逐片识别外层字符串键值，解码转义和代理对，跳过代码与嵌套值；这是有限状态扫描而非完整 JSON 校验器。
- `description` 上限 256、`justification` 上限 512 个码点。两者都检查末尾 8–40 个码点的短语连续重复六次，排除不含字母或数字的片段。合法的长描述或重复文字也可能命中。
- `stop`、`retry` 在触发片转发前退出迭代，等待上游清理，不补全 JSON。仅关闭当前尝试；不保证服务商停止计费。

## 重试与结算

第一次允许重试时，先消耗本轮信号对应的恢复额度，再发出 `finish.error`（`TOOLBOX_PTC_REPETITION`）。宿主把当前尝试结算为 `assistant/attempt`，插件在 `agent/request-error` 校验错误码、当前请求待恢复标记、会话 ID、取消信号、轮次和步骤后返回 `{ kind: "retry" }`。由宿主重新准备请求，不重复调用流中间件的 `next()`。

仅中止模式或额度耗尽时直接抛错，避免失败终态再次进入宿主 `always` 策略。用户主动取消优先；预算只在当前加载实例和当前轮次信号内有效，不跨重启或热重载。普通上游错误仍由原有策略处理。

## 宿主契约与落点

已核对安装版 DSH 0.3.0-rc.5 的运行代码（行号随版本变化）：

- `@deepseek-ai/dsh-llm/lib/index.js:478–493,1032–1039,2434–2456`：主循环标记、工具参数增量、流中间件与迭代器关闭。
- `@deepseek-ai/dsh-llm-pi-ai/lib/index.js:1768–1790,2344–2356`：工具名称和 ID 取自开始片；消费者提前退出时取消适配器。
- `@deepseek-ai/dsh-agent-loop/lib/index.js:888–951,1096–1103`：请求标记、异常结算与失败终态分支。
- `@deepseek-ai/dsh-llm-retry/lib/index.js:160–175`：始终重试策略与普通策略差异。

## 验证

包内 `pnpm test` 覆盖字段、超长代码、分片、并发、用户取消、卸载、重试及设置界面。运行前先构建。原始日志仅在用户本机离线回放，不纳入包或仓库。

可选的 `tests/ptc.host.cjs` 使用宿主的 Cordis、提示词服务、模型运行时和重试插件，模拟工具可见性、会话投影和模型流。须在提供 DSH 环境变量的独立 PowerShell 进程中从仓库根目录执行，先确认 `DSH_NODE_EXECUTABLE` 是宿主支持 Node 模式的可执行文件：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE packages/dsh-plugin-toolbox/tests/ptc.host.cjs
```

该检查不启动 Desktop、不发模型请求。普通和始终重试策略均须放行共用同一取消信号、未标记的辅助流。仅声明 `run_code` 的主请求即使工具名称和 ID 为空，也须在首次复读时返回一次重试、第二次复读时停止，并验证流关闭和提示词移除。尚须在授权的隔离 profile 中确认实际设置保存、错误提示、手动继续和不同插件加载顺序。
