# DSH 工具箱

包名：`@caiqy/dsh-plugin-toolbox`。在 DSH 的设置侧栏增加独立的 **DSH 工具箱** 菜单，实用功能集中在这里管理，设置自动保存。悬停、聚焦或点击问号可查看说明。

## 当前功能

### 0.5.0 升级说明

新增 `session_read`，默认关闭。需要接续其他会话时，在「会话历史」开启「按 ID 读取会话」。仅完全访问权限可跨工作区读取。

### 0.4.1 升级说明

已开启自动重试的用户升级后，每轮重试上限从 1 次变为 3 次，可在「参数防复读」下调整为 1–5 次。重试时显示进度并提示模型改写异常字段，停止时显示原因和已重试次数。关闭或中止模式不会自动开启重试。

### 0.4.0 升级说明

- 声明支持的宿主范围为 `engines.dsh: ^0.3.0-rc.5`，以安装版 DSH 0.3.0-rc.5 做离线组件验证。较旧宿主请使用 `@caiqy/dsh-plugin-toolbox@0.3.0`，不要绕过版本检查。
- 移除 VS Code 启动补丁与开关，不再代理 `child_process.spawn`。新版宿主已清理相关环境变量；仍需此补丁的旧宿主可继续使用工具箱 0.3.0。旧字段 `fixVsCodeLaunch` 不再生效。
- 移除思考强度兼容和运行诊断。旧配置中的 `fixReasoningEffort` 和 `reasoningEndpoints` 不再生效，不包装全局 `fetch`。试用版的 `ptcGuard: observe` 按关闭处理。
- 强制关闭默认关闭。升级不会自动重置已保存的选择，请检查旧配置。重启前请保存工作并确认后台任务已完成；提示不代表已检测到任务，也不会等待任务结束。

### 1. 重启 DSH Desktop（优雅重启 + 超时兜底）

适用于 Windows DSH Desktop。在侧栏“更多”菜单提供「重启 DSH Desktop」快捷入口，保留“设置 → DSH 工具箱”的「立即重启」按钮。两个入口共用宿主确认弹窗和同一条重启请求，确认后才执行；「超时后强制关闭」沿用工具箱中已保存的选项。同一宿主在握手和等待结果期间拒绝重复提交（HTTP 409）。每次重启有独立编号，确认窗口只接受本次编号的结果，失败后可重试。

“更多”入口使用宿主公开的 `sidebar.panellist.actions` 插槽，弹窗使用 `shell.overlay`、`Modal`；不修改宿主菜单或安装文件。较旧宿主未提供“更多”插槽时保留设置页入口。该菜单入口自 `0.3.0` 起提供。

- **静默无黑框**：通过 WMI 独立进程创建并指定 `ShowWindow = 0 (SW_HIDE)` 及 `windowsHide`，彻底避免启动辅助程序时的黑框闪烁。
- **优雅关闭**：通过 Windows Restart Manager (`RmShutdown`) 触发 Desktop 正常退出，等待主进程与 Host 优雅关闭释放所有端口和文件锁。
- **超时兜底**：提供「超时后强制关闭」开关（默认关闭）。当优雅退出超过 10 秒未响应时，若开启该选项则强制结束残留进程，未保存的内容可能丢失。
- **纯净环境拉起**：辅助程序在确认旧实例彻底退出后，清理继承的 Node 模式环境变量（`ELECTRON_RUN_AS_NODE`），拉起全新的 `DeepSeek Harness.exe`，并进行启动存活自检与失败重试。
- **零官方文件修改**：完全在外部完成进程编排与状态维护，不修改任何官方安装文件或代码。

### 2. PTC 工具调用（默认关闭）

- **精简工具描述**：仅在可使用 `run_code` 时提示模型用一种语言写一句操作摘要，不重复、不翻译，必要时简短说明授权理由。不修改用户预设，也不保证模型一定遵循。
- **参数防复读**：关闭 / 中止 / 自动重试。只检查 `run_code` 顶层的 `description`（超过 256 个 Unicode 码点）和 `justification`（超过 512 个码点），两个字段也会检测 8–40 个码点的短语连续重复 6 次。代码、嵌套字段、正文及思考内容不受限制。
- **自动重试**：由宿主重新生成当前步骤，不补全或执行残缺调用。下一次请求会收到针对出错字段和原因的改写提示，不包含复读原文。该提示不依赖「精简工具描述」开关。
- **每轮最多重试**：选择自动重试后可设为 1–5 次，默认 3 次，原请求不计入。已使用 `ptcGuard: retry` 的旧配置也按 3 次处理；想保留旧行为可选 1 次。每轮的所有步骤共用次数，调整上限从下一轮生效。重试会额外请求模型，可能产生费用，不改变服务商的网络错误重试策略。
- **进度与停止原因**：会话中显示宿主原生的“正在重试模型请求（1/3）”，展开可看具体字段、原因和本轮次数。用完次数后再命中会停止并显示已重试次数，可手动发送“继续”。

只处理能确认身份的主循环请求。缺少宿主标记、无法确认工具身份或没有参数增量时，不提前拦截。详见[实现与验证](docs/ptc-stream-guard.md)。

### 3. 按 ID 读取会话（默认关闭）

在 **设置 → DSH 工具箱 → 会话历史** 开启后，Agent 可以使用 `session_read`。只给出完整会话 ID 即可读取最近的对话，不需要工作区路径。只读和工作区写入权限下，目标会话与调用者的创建目录必须完全一致；仅完全访问（Full Access）可跨工作区。权限以调用会话为准，不能通过工具参数提升。关闭后，新步骤不再声明该工具，旧引用也不能继续读取。

| 参数 | 含义 |
| --- | --- |
| `sessionId` | 唯一必填项。宿主工作区已登记的其他会话 ID，包括已归档会话。不接受文件路径。 |
| `view` | `conversation`（默认）只看用户和助手可见消息；`user` 只看用户原话；`timeline` 在对话中增加工具调用摘要、成败和异常结束原因代码。 |
| `limit` | 每页最多 1–100 条，默认 20。按条目而非轮次计数。 |
| `cursor` | 省略或 `end` 从最新内容向前读；`start` 从头读；`from:N` 从事件序号 N 开始（含），`before:N` 读 N 之前（不含）。翻页时保持会话和视图不变，直接传回 `older` 或 `newer`。 |

```ts
const sessionId = 'session-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
const page = await tools.session_read({ sessionId })
inspect(page.entries)
if (page.older) inspect(await tools.session_read({ sessionId, cursor: page.older }))
inspect(await tools.session_read({ sessionId, view: 'user', cursor: 'start', limit: 5 }))
```

结果包含 `sessionId`、`workspaceId`、`archived`、`view` 和按时间正序排列的 `entries`（`seq` 为事件序号，`time` 为 Unix 毫秒，`kind` 为类别，`text` 为内容）。每页 JSON 不超过 24 KiB。长消息分段返回，同一 `seq` 按 `part`（从 0 开始）拼接，共 `parts` 段。缺少对应游标表示该方向没有更多可见内容。

工具不列举、搜索、激活或恢复会话。使用宿主工作区索引定位会话；活动会话读取内存快照，其他会话通过宿主只读句柄读取。分页限制返回量，不保证存储后端只解码一页。不可访问与不存在的 ID 使用相同提示。

不返回系统提示、注入上下文、模型推理、工具原始参数和结果正文。附件只显示类型占位；`timeline` 可包含 `run_code` 的操作描述。对话原文和操作描述仍可能包含隐私信息，开启前请确认允许将这些内容提供给当前模型。历史消息仅作参考，不代表本轮授权。

## 发布与安装

发布使用仓库的 `publish-toolbox.yml` 工作流和 npm Trusted Publishing（OIDC）；Windows runner 先验证 PowerShell 辅助程序，Linux runner 再构建、测试并打包，包内必须含 `res/restart-worker.ps1`。首次发布 `0.2.2` 用于初始化 npm 包；后续版本由 GitHub Actions 发布，不向 CI 复制本机凭据。

`0.2.3` 已通过 [GitHub Actions OIDC 发布](https://github.com/caiqy/dsh-plugins/actions/runs/39527126991)，附带 SLSA provenance，公开 tarball 与 CI 产物的 SHA-512 校验一致。

从 npm 安装公开版本：

```sh
dsh plugin --profile desktop add @caiqy/dsh-plugin-toolbox@dsh
```

```sh
pnpm release toolbox 0.5.0 --check  # 只构建、测试、打包
pnpm release toolbox 0.5.0          # 发布已提交并推送的版本
```

在仓库根目录构建与验证：

```sh
pnpm --filter @caiqy/dsh-plugin-toolbox typecheck
pnpm --filter @caiqy/dsh-plugin-toolbox build
pnpm --filter @caiqy/dsh-plugin-toolbox test
```

安装到日常 Desktop 前可以先在隔离 profile 验证：

```sh
dsh plugin --profile plugins-dev add link:./packages/dsh-plugin-toolbox
```

打包安装使用实际生成的 tarball 路径：

```sh
pnpm -C packages/dsh-plugin-toolbox pack --pack-destination ../../.tmp/toolbox-dist
dsh plugin --profile desktop add ./.tmp/toolbox-dist/caiqy-dsh-plugin-toolbox-0.5.0.tgz
```

安装后在 **设置 → DSH 工具箱** 中管理功能。

手动配置对应 entry id / namespace 为 `toolbox`：

```yaml
- id: toolbox
  name: '@caiqy/dsh-plugin-toolbox'
  config:
    allowForceRestart: false
    sessionRead: false
    ptcPrompt: false
    ptcGuard: 'off'  # off / stop / retry
    ptcMaxRetries: 3  # 1–5，仅在 retry 模式下生效
```

## 开发约定

`tests/session-read.host.cjs` 使用安装版 DSH 的 Node 运行环境和临时 JSONL 存储，验证原生工具执行、PTC 声明与卸载。工作区和权限使用测试替身，不访问日常会话。在 Desktop 的 PowerShell 环境中从仓库根目录执行：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE (Resolve-Path packages/dsh-plugin-toolbox/tests/session-read.host.cjs).Path | Out-String
```

后端在 `src/index.ts` 的 `Config` 增加字段，默认值明确，必须声明 `.volatile()`，否则宿主不会向设置页面暴露字段。动态配置由 Cordis 原地更新，除每轮重试上限外，下一次组装提示词或发起请求时读取最新设置。

独立辅助程序位于 `res/restart-worker.ps1`，打包时包含在 npm 包的 `res` 目录中。宿主通过 `/api/toolbox/restart` 端点响应前端请求，执行身份与环境校验、创建临时运行区并向辅助程序发出握手信号。客户端在 `src/client.tsx` 注册设置页、“更多”菜单项及共享确认弹窗；两个入口复用同一份重启状态，确认时读取最新配置。重启请求被接受后，客户端每 3 秒通过 `GET /api/toolbox/restart/status?restartId=…` 查询本次结果，最多等待 2 分钟。缺少编号时拒绝查询；结果未知时不自动重试。临时目录按 `profileContext.dir` 隔离，目录被清理或没有稳定的 profile 标识时，重载后可能无法恢复记录。检测到新进程存活不等于宿主服务、插件或会话已恢复。

Windows PowerShell 5.1 中 `FILETIME` 必须使用 `System.Runtime.InteropServices.ComTypes.FILETIME` 全名；其 `Set-Content -Encoding UTF8` 会产生 BOM，读取 `result.json` 时需要移除 BOM，才能及时显示真实错误。`tests/restart-worker.test.mjs` 在实际 Windows PowerShell 下编译随包接口并执行辅助程序的 `-ValidateOnly` 模式，覆盖就绪握手及错误解析；该模式在就绪后退出，不发出关闭请求或拉起应用。宿主调度函数也支持 `initiateRestart({ validateOnly: true })`，用于验证完整 WMI 启动链路。只读验证通过不代表完整关闭再拉起已通过。
