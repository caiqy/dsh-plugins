# DSH 工具箱

包名：`@caiqy/dsh-plugin-toolbox`。打开 **设置 → DSH 工具箱**，顶部切换「常用 / 搜索 / 生图」。常用选项自动保存；搜索和生图配置需点击保存，切换标签不会丢弃当前草稿。

## 当前功能

### 0.8.1 升级说明

修复通过兼容网关使用 GPT Image 生成或编辑图片时，首次请求因 `response_format` 参数被拒绝而返回 HTTP 400 的问题。无需修改供应商配置。

### 0.8.0 升级说明

生图和编辑可自定义 `size`。工具声明和设置页会根据当前模型推荐尺寸；仅支持分档的接口会显示实际请求的比例和分辨率。升级后请核对默认尺寸是否适用于当前模型，详见[生图与编辑](#5-生图与编辑)。

### 0.7.1 升级说明

修复 DSH 0.4 上打开搜索、生图设置时的白屏。单个标签渲染失败时可在该页重试，不影响其他标签。

### 0.7.0 升级说明

新增搜索、生图与图片编辑。已有独立插件的用户请先看[迁移说明](#从独立插件迁移)。

### 0.6.0 升级说明

- 适配 DSH `^0.4.0-rc.1`。使用 DSH 0.3 的用户请保留工具箱 0.5.0。
- 移除「精简工具描述」开关和重试改写提示。旧配置 `ptcPrompt` 不再生效。防复读和限次重试不向模型追加提示词。
- 会话读取按宿主登记的工作区归属判断，不再用创建目录代替工作区。

### 0.5.0 升级说明

新增 `session_read`，默认关闭。需要接续其他会话时，在「会话历史」开启「按 ID 读取会话」。仅完全访问权限可跨工作区读取。

### 0.4.1 升级说明

已开启自动重试的用户升级后，每轮重试上限从 1 次变为 3 次，可在「参数防复读」下调整为 1–5 次。重试时显示进度，停止时显示原因和已重试次数。关闭或中止模式不会自动开启重试。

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

- **参数防复读**：关闭 / 中止 / 自动重试。只检查 `run_code` 顶层的 `description`（超过 256 个 Unicode 码点）和 `justification`（超过 512 个码点），两个字段也会检测 8–40 个码点的短语连续重复 6 次。代码、嵌套字段、正文及思考内容不受限制。
- **自动重试**：由宿主重新生成当前步骤，不补全或执行残缺调用。重试不会追加改写指令，可能再次遇到相同问题。
- **每轮最多重试**：选择自动重试后可设为 1–5 次，默认 3 次，原请求不计入。已使用 `ptcGuard: retry` 的旧配置也按 3 次处理；想保留旧行为可选 1 次。每轮的所有步骤共用次数，调整上限从下一轮生效。重试会额外请求模型，可能产生费用，不改变服务商的网络错误重试策略。
- **进度与停止原因**：会话中显示宿主原生的“正在重试模型请求（1/3）”，展开可看具体字段、原因和本轮次数。用完次数后再命中会停止并显示已重试次数，可手动发送“继续”。

只处理能确认身份的主循环请求。缺少宿主标记、无法确认工具身份或没有参数增量时，不提前拦截。详见[实现与验证](docs/ptc-stream-guard.md)。

### 3. 按 ID 读取会话（默认关闭）

在 **设置 → DSH 工具箱 → 会话历史** 开启后，Agent 可以使用 `session_read`。只给出完整会话 ID 即可读取最近的对话，不需要工作区路径。只读和工作区写入权限下，调用方和目标会话必须登记在同一工作区。无法确认归属时拒绝读取，即使两个会话使用相同目录也不例外；仅完全访问（Full Access）可跨工作区。权限以调用会话为准，不能通过工具参数提升。关闭后，新步骤不再声明该工具，旧引用也不能继续读取。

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

### 4. 搜索

在 **设置 → DSH 工具箱 → 搜索** 填写完整接口地址、模型和 API 密钥，点击「保存」，然后点「使用工具箱搜索」。使用的是 OpenAI Alpha Search 协议（默认 `https://api.openai.com/v1/alpha/search`，模型 `gpt-5.6-luna`），不是普通 Chat Completions 接口。优先用可信 HTTPS 地址。

工具箱提供 `web-search-provider`，复用 `DSH_WEB_SEARCH_OPENAI_API_KEY`。它不另建工具，不修改 `web_fetch`；查询分批、结果合并、数量限制仍由宿主处理。切换仅修改 `web.searchProvider`，影响整个 profile；「恢复默认」清除用户层覆盖，回到宿主基础配置或自动选择，不记忆之前手选的第三方提供方。停用工具箱前先恢复默认或另选搜索提供方。

### 5. 生图与编辑

1. 打开 **设置 → DSH 工具箱 → 生图 → 添加供应商**，填写名称、API 格式、Base URL、密钥和一个或多个模型 ID，保存。可编辑或移除供应商、增删模型、设置显示名。
2. 打开「启用生图」，选择一个「当前模型」，设置默认尺寸和质量，保存。没有有效模型或关闭后不提供 `image_generate`；移除当前模型不会自动切换到另一个付费模型。
3. 在可写的本地工作区提出生成或编辑请求。编辑时用 `read_image` 或上次生成结果中的完整附件引用，按顺序传 1–5 张 `referenceImages`。提示词和参考图会发送给所选供应商，可能产生费用。结果原图写入当前会话的 `generate/image/`，对话中显示路径与可放大的缩略图。

**尺寸建议不是白名单。** 设置页可点选当前模型的建议，也可直接输入 `宽x高`（每边 1–5 位正整数，接受 `x`、`X` 或 `×`）。AI 仍只需传一个 `size`，省略时读取已保存的默认尺寸（初始 `1024x1024`），显式 `auto` 则不指定尺寸。`quality` 独立控制质量，不等于分辨率。

```js
await tools.image_generate({ prompt: '海边日落，全景摄影', size: '3840x2160' })
```

接口地址示例：OpenAI `https://api.openai.com/v1`、xAI `https://api.x.ai/v1`、Google `https://generativelanguage.googleapis.com/v1beta`，Chat 使用兼容网关的 `/v1` 地址。

建议来自当前 API 格式和模型 ID，不会联网试探或列出供应商的所有模型。换模型后检查原默认值，尤其是 Imagen 不支持原先的 2:3、3:2。工具返回的 `sizeRequest` 是发出的请求（如 `3840x2160 → 16:9 / 4K`），不是成图测量结果。网关可能忽略或拒绝参数，请以下载的原图为准。

| API 格式与模型 | `size` 的处理方式 |
| --- | --- |
| [OpenAI Images：GPT Image 2、2.5/2.6 Sunburst 和 Flare](https://developers.openai.com/api/reference/resources/images/methods/generate.md) | 生成 `/images/generations` 和[编辑](https://developers.openai.com/api/reference/resources/images/methods/edit.md) `/images/edits` 都按像素提交。直连 `api.openai.com` 时，宽高须为 16 的倍数，最长边 ≤ 3840，长短边比 ≤ 3，总像素 655,360–8,294,400。`3840x2160` 合规，`1920x1080` 不合规，可选 `2560x1440`。2.5/2.6 还可选 `xhigh` 和 `max`。 |
| OpenAI Images：[旧模型](https://github.com/openai/openai-node/blob/v6.20.0/src/resources/images.ts)与兼容网关 | GPT Image 1 系列建议 `1024x1024`、`1536x1024`、`1024x1536`；DALL·E 2/3 仅保留旧尺寸建议，不代表服务仍可用。网关按像素透传，不因模型别名强制套用官方限制。GPT Image（`gpt-image-*`、`chatgpt-image-latest`）无论直连还是经兼容网关，生成和编辑都不发 `response_format`。其他模型仍请求 `b64_json`，若 HTTP 400 或 422 响应提及 `response_format`，仅去掉该字段重试一次。 |
| [xAI Images](https://docs.grok.com/developers/model-capabilities/images/generation.md) | 生成及编辑使用 `aspect_ratio` 和 `resolution`。按生成指南提供 `1k`、`2k`，不把 4K 降成 2K；[REST 枚举](https://docs.grok.com/developers/rest-api-reference/inference/images.md)另列 `1.5k`，本适配不自动选择它。`high` 沿用 `medium` 映射，自动质量不下发。 |
| Gemini：[Nano Banana 3](https://docs.cloud.google.com/gemini/platform/models/capabilities/image-generation.md.txt) | `gemini-nano-banana-3` 在 262,144–4,194,304 像素、比例 1:8–8:1 内直接发 `imageSize: "宽x高"`，不同时发 `aspectRatio`。更大请求按比例和档位提交。官方另有 8K；插件保留单图和响应大小限制，最高请求 4K 档。 |
| Gemini：[其他 Nano Banana 型号](https://firebase.google.com/docs/ai-logic/generate-images-gemini.md) | `:generateContent` 支持参考图。3 Pro Image、3.1 Flash Image、Nano Banana 2.1 支持 `1K/2K/4K`；3.1 Flash Image 和 Flash-Lite Image 可用 `512` 档，Lite 最高 1K。2.5 Flash Image 和未知别名只发比例，按 1K 处理。Gemini 和 Imagen 不发 `quality`。 |
| Gemini：[Imagen](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/imagen/4-0-generate.md) | 旧 `:predict` 接口不接受参考图。Imagen 4 标准版和 Ultra 通过 [`sampleImageSize`](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/model-reference/imagen-api.md) 请求 1K/2K，Fast 按 1K 处理。比例仅 1:1、4:3、3:4、16:9、9:16。 |
| [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create.md) | `/chat/completions` 没有通用生图尺寸字段。非 `auto` 仅在提示词末尾追加尺寸意图，不发 `size` 或 `quality`，需网关本身能返回图片。 |

**分档规则是插件的换算约定，不是供应商的像素承诺。** Gemini 按面积选档：支持 `512` 时不超过 512² 用该档，之后以 1536×1024、3072×2048、4096² 为 1K、2K、4K 的上界；xAI 和 Imagen 按最长边 ≤1536、≤3072 对应 1K、2K。比例按接口支持列表匹配，容许约 2% 的取整偏差，Imagen 官方像素表单独映射。不支持的比例或超过档位上限会在调用前报错，不改成方图，不自动尝试其他收费型号。

仅接受 HTTPS 或本机回环 HTTP 生图接口；不跟随重定向。跨源图片下载限默认端口的公网 HTTPS 域名（IPv4），不携带接口密钥。单图上限 20 MiB，每次响应最多 48 MiB、10 张图。优先使用会话附件预览；旧文件预览接口只接受已认证的本机所有者，并限制到已知工作区内符合生成规则的文件。

### 从独立插件迁移

- 先备份原配置，停用 `dsh-image-generation` 和 `@caiqy/dsh-plugin-web-search`，避免重复注册同名条目、工具或提供方。不要同时启用独立版与集成版。
- 工具箱保留 `image-gen` 和 `web-search-provider` 条目及原字段，不读取或复制旧插件私有文件。原 profile 保留的同名设置和 `IMAGE_GEN_<供应商ID大写>_API_KEY`、`DSH_WEB_SEARCH_OPENAI_API_KEY` 可复用。安装后核对密钥状态、当前模型和搜索路由；未保留的设置需重新填写。
- 密钥写入 DSH 凭据服务，留空不替换。移除供应商不删除密钥。接口地址变更需要确认：配置先于密钥写入，替换完成前或失败时旧密钥仍可用于新地址。不同信任范围的生图网关请新建供应商。

生图功能改编自 `dsh-image-generation@0.1.6`，见 [MIT 许可与署名](THIRD-PARTY-NOTICES.md)。

## 发布与安装

发布使用仓库的 `publish-toolbox.yml` 工作流和 npm Trusted Publishing（OIDC）；Windows runner 先验证 PowerShell 辅助程序，Linux runner 再构建、测试并打包，包内必须含 `res/restart-worker.ps1`。首次发布 `0.2.2` 用于初始化 npm 包；后续版本由 GitHub Actions 发布，不向 CI 复制本机凭据。

`0.2.3` 已通过 [GitHub Actions OIDC 发布](https://github.com/caiqy/dsh-plugins/actions/runs/39527126991)，附带 SLSA provenance，公开 tarball 与 CI 产物的 SHA-512 校验一致。

从 npm 安装公开版本：

```sh
dsh plugin --profile desktop add @caiqy/dsh-plugin-toolbox@dsh
```

```sh
pnpm release toolbox 0.7.1 --check  # 只构建、测试、打包
pnpm release toolbox 0.7.1          # 发布已提交并推送的版本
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
dsh plugin --profile desktop add ./.tmp/toolbox-dist/caiqy-dsh-plugin-toolbox-0.7.1.tgz
```

安装后在 **设置 → DSH 工具箱** 中管理功能。

常用配置的 entry id / namespace 为 `toolbox`。另两个条目由 [bundle 补丁](cordis.patch.yml) 一并注册，勿重复添加。常用配置示例：

```yaml
- id: toolbox
  name: '@caiqy/dsh-plugin-toolbox'
  config:
    allowForceRestart: false
    sessionRead: false
    ptcGuard: 'off'  # off / stop / retry
    ptcMaxRetries: 3  # 1–5，仅在 retry 模式下生效
```

## 开发约定

构建后可用安装版 DSH 0.4 的 Electron 在独立 Node 进程检查补丁装配、搜索提供方和生图服务。请求使用离线替身，不创建或改动 profile，不验证实际 GUI 或收费接口。

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE (Resolve-Path packages/dsh-plugin-toolbox/tests/tabs.test.mjs).Path | Out-String
if ($LASTEXITCODE) { throw '工具箱标签页验证失败' }
foreach ($test in 'bundle','search','image-engine') {
  & $env:DSH_NODE_EXECUTABLE (Resolve-Path "packages/dsh-plugin-toolbox/tests/$test.host.cjs").Path | Out-String
  if ($LASTEXITCODE) { throw "$test failed" }
}
```

`tests/session-read.host.cjs` 使用安装版 DSH 的 Node 运行环境和临时 JSONL 存储，验证原生工具执行、PTC 声明与卸载。工作区和权限使用测试替身，不访问日常会话。在 Desktop 的 PowerShell 环境中从仓库根目录执行：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE (Resolve-Path packages/dsh-plugin-toolbox/tests/session-read.host.cjs).Path | Out-String
```

后端在 `src/index.ts` 的 `Config` 增加字段，默认值明确，必须声明 `.volatile()`，否则宿主不会向设置页面暴露字段。动态配置由 Cordis 原地更新，除每轮重试上限外，后续请求读取最新设置。

独立辅助程序位于 `res/restart-worker.ps1`，打包时包含在 npm 包的 `res` 目录中。宿主通过 `/api/toolbox/restart` 端点响应前端请求，执行身份与环境校验、创建临时运行区并向辅助程序发出握手信号。客户端在 `src/client.tsx` 注册设置页、“更多”菜单项及共享确认弹窗；两个入口复用同一份重启状态，确认时读取最新配置。重启请求被接受后，客户端每 3 秒通过 `GET /api/toolbox/restart/status?restartId=…` 查询本次结果，最多等待 2 分钟。缺少编号时拒绝查询；结果未知时不自动重试。临时目录按 `profileContext.dir` 隔离，目录被清理或没有稳定的 profile 标识时，重载后可能无法恢复记录。检测到新进程存活不等于宿主服务、插件或会话已恢复。

Windows PowerShell 5.1 中 `FILETIME` 必须使用 `System.Runtime.InteropServices.ComTypes.FILETIME` 全名；其 `Set-Content -Encoding UTF8` 会产生 BOM，读取 `result.json` 时需要移除 BOM，才能及时显示真实错误。`tests/restart-worker.test.mjs` 在实际 Windows PowerShell 下编译随包接口并执行辅助程序的 `-ValidateOnly` 模式，覆盖就绪握手及错误解析；该模式在就绪后退出，不发出关闭请求或拉起应用。宿主调度函数也支持 `initiateRestart({ validateOnly: true })`，用于验证完整 WMI 启动链路。只读验证通过不代表完整关闭再拉起已通过。
