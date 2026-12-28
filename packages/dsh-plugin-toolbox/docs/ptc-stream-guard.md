# PTC 工具参数流防复读方案

工具箱 `@caiqy/dsh-plugin-toolbox` 对流式参数做检测，支持中止或按轮限次自动重试。两种模式都不添加系统提示词或重试上下文，不修改模型网关、PTC 执行器或用户预设。

## 故障与目标

一次匿名化的故障样本指向 `run_code` 调用。首轮持续 205.716 秒，工具参数共 9,910 片、63,813 字符，`description` 中同一句话出现 1,494 次。直到用户停止，仍在输出，首轮没有 `tool/call`。继续后工具调用到结果仅 375 毫秒。这排除了本次 PTC 执行超时，不能区分模型退化、网关重复转发或客户端解析问题。

离线按原始分片和相邻时间差回放：第 76 片时描述为 253 字符，第 77 片为 264 字符，距首片 4.435 秒。相同英文短语连续出现六次的样例约在第 22.8 秒才命中。因此首版优先限制描述长度，而非仅检测相同片段。此为离线阈值估算，不是线上拦截耗时。

## 实现边界

- 从 `profileContext.installAnchor` 定位宿主 `dsh-agent-loop` 使用的 `dsh-llm`，调用同一模块的 `isAgentLoopRequest`（对象身份标记不随复制继承）。仅包装标记有效、声明 `run_code` 且与 `agent/request` 会话 ID、取消信号匹配的流。宿主不提供标记或结构化错误 API 时放行；不对辅助流消耗恢复额度。`ptcGuard` 在每次请求开始时读取，默认 `off`。
- 每条流按块索引独立解析。仅声明 `run_code` 的主请求允许名称或 ID 为空；显式其他名称不处理，非空 ID 冲突时放行。多工具流须有稳定的调用 ID，名称延迟时暂存最多 4096 个 UTF-16 单元。无法确认身份的块放行，不记录参数。
- `src/ptc-guard.ts` 逐片识别外层字符串键值，解码转义和代理对，跳过代码与嵌套值；这是有限状态扫描而非完整 JSON 校验器。
- `description` 上限 256、`justification` 上限 512 个码点。两者都检查末尾 8–40 个码点的短语连续重复六次，排除不含字母或数字的片段。合法的长描述或重复文字也可能命中。
- `stop`、`retry` 在触发片转发前退出迭代，等待上游清理，不补全 JSON。仅关闭当前尝试；不保证服务商停止计费。

## 重试与结算

在本轮第一次 `agent/request` 时读取 `ptcMaxRetries`（1–5，默认 3），同一取消信号、会话和轮次共享额度。原始尝试不计入，预算不跨重启或热重载。

还有额度时，插件先关闭上游，发出 `finish.error`（`TOOLBOX_PTC_REPETITION`），由宿主将当前尝试结算为 `assistant/attempt`。在 `agent/request-finish` 中仅处理 `reason.kind === "error"` 且 `reason.failure.code` 为本插件错误码的请求。核对待恢复标记、会话、信号、轮次和步骤后，用 `config.provider` 记录重试并返回 `{ kind: "retry" }`。成功、取消及无关错误交给 `next()`。

使用 `llm/retry` 和 `llm/retry-started` 展示原生进度，无额外等待。每个步骤和供应商使用独立的重试编号与策略键，不占用网络重试次数。新步骤从 1 开始显示，分母为该步骤开始重试时本轮剩余的次数；展开详情可看到本轮累计次数与原因。

中止模式或额度用尽后再次命中时，通过主循环同一模块的 `LlmError.fromFailure` 抛出带错误码、字段和原因的错误，避免普通异常显示 `UNKNOWN`，也避免终态再次进入宿主 `always` 策略。用户取消优先，普通上游错误仍由宿主处理。

## 宿主契约与落点

DSH 0.4.0-rc.1 的相关接口：

- `@deepseek-ai/dsh-llm`：主循环请求标记、工具参数增量、流中间件与结构化错误。
- `@deepseek-ai/dsh-agent-loop`：`agent/request` 用于关联当前轮次和步骤，`agent/request-finish` 负责结算后的重试决策。
- `@deepseek-ai/dsh-llm-retry`：普通和始终重试策略；工具箱不修改服务商的重试配置。

## 验证

包内 `pnpm test` 覆盖字段、超长代码、分片、并发、用户取消、卸载、重试及设置界面。运行前先构建。原始日志仅在用户本机离线回放，不纳入包或仓库。

可选的 `tests/ptc.host.cjs` 在独立进程中运行安装版 Cordis、AgentLoop、内存会话、PTC 根注册表和重试插件。模型流由本地适配器模拟，不执行 PTC 程序。先确认 `DSH_NODE_EXECUTABLE` 是宿主支持 Node 模式的可执行文件，再从仓库根目录执行：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE packages/dsh-plugin-toolbox/tests/ptc.host.cjs
```

该检查不启动 Desktop、不访问模型服务。普通和始终重试策略下均验证正常请求只发一次、网络错误仍走宿主重试、复读后可以恢复成功、连续复读三次重试后以结构化错误停止。断言没有执行残缺调用，也没有注入工具箱提示。实际设置保存和界面提示仍需在授权的隔离 profile 中验证。
