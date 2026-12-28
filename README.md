# dsh-plugins

DSH（DeepSeek Harness）插件的开发工作区。每个插件是 `packages/` 下一个**互相独立**的 npm 包：独立版本、独立 `package.json`、可单独 `pnpm publish`，只是共用一次 `pnpm install` 和一套 TS 配置。

## 插件发行与市场索引

在 DSH 插件市场添加以下索引源：

```text
https://raw.githubusercontent.com/caiqy/dsh-plugins/main/index.json
```

索引列出公开 npm 包的固定版本：

| 插件 | npm 包 | 版本 |
| --- | --- | --- |
| Web Search | `@caiqy/dsh-plugin-web-search` | `0.1.1` |
| DSH 工具箱 | `@caiqy/dsh-plugin-toolbox` | `0.5.0` |
| 子智能体注册表 | `@caiqy/dsh-subagent-registry` | `0.17.0-dsh.6` |

BrowserSkill 增强版 `0.4.1-dsh.2` 已从本市场下架，历史 npm 包仍可用。该版本配套官方 CLI/daemon/浏览器扩展 0.4.1、协议 1.8；不能与官方 DSH 插件同时启用。增强仅限 DSH 插件层，不定制浏览器扩展或 bsk。此前兼容扩展候选已撤回，不应加载；[发布回执](artifacts/browserskill-upstream-041/release-0.4.1-dsh.2/RELEASE.md)和[验收及已知限制](artifacts/browserskill-upstream-041/DELIVERY.md)分别记录发行包与原候选证据。

发版使用 GitHub Actions + npm Trusted Publishing（OIDC），不需要在 CI 保存 npm token 或重复浏览器登录。先在对应源码仓库修改版本并推送，再在本仓库选择一个插件发版（版本号为示例）：

```sh
pnpm release web-search 0.1.2
pnpm release toolbox 0.2.3
pnpm release browser-skill 0.3.3-dsh.4
pnpm release subagent-registry 0.17.0-dsh.1

# 使用现有版本验证 Actions 构建、测试与打包，不发布。
pnpm release web-search 0.1.1 --check
pnpm release toolbox 0.2.3 --check
pnpm release browser-skill 0.3.3-dsh.3 --check
pnpm release subagent-registry 0.17.0-dsh.1 --check
```

本机需已登录 GitHub CLI；可用 `--ref <branch-or-tag>` 指定已推送的候选。各插件在自己的源码仓库运行发布工作流，只发布所选包。也可推送 `web-search-v<version>` / `toolbox-v<version>` / `caiqy-dsh-plugin-v<version>` tag 触发，或在对应仓库 Actions 手动运行。npm 发布仍需先为每个包配置 Trusted Publisher；新连接需在页面给出的期限内（通常 48 小时）完成一次真实 OIDC 发布来激活，检查模式不能激活连接。BrowserSkill 和注册表手动运行须选择增强分支 `dsh/enhanced`，不要使用跟随上游的 `main` 发布。

工作流会类型检查、构建、测试、打包并验证真实公开 npm 包。市场索引在 Web Search / Toolbox 工作流成功后及每小时第 17、47 分钟同步已收录的插件，不会自动恢复已下架的条目。也可以立即手动同步指定插件：

```sh
gh workflow run sync-market-index.yml --repo caiqy/dsh-plugins -f plugin=subagent-registry
```

索引只有在公开包可下载且哈希校验通过后才更新，保留历史版本。GitHub 定时调度可能延迟，DSH 默认另缓存索引 10 分钟。认证字段、检查模式、失败重试及子模块维护要点见 [AGENTS.md 的发版说明](AGENTS.md#按插件发版github-actions)。根 workspace 不发布，BrowserSkill 保持自己的构建流程。

## 结构

```
packages/
  dsh-plugin-example/     ← 最小可运行样例，新插件直接复制这个目录
    src/index.ts          插件主体：export name / inject / apply
    cordis.patch.yml      注册入口（dsh.bundle.patch 指向它）
    test/smoke.test.mjs   冒烟测试：不启动 DSH 也能验证 apply 的注册行为
    tsconfig.json
tsconfig.base.json        NodeNext + strict，产物 ESM 到 lib/
pnpm-workspace.yaml       packages/* + 依赖版本 catalog
```

## 常用命令

```bash
pnpm install          # 一次装全部插件
pnpm build            # 全部构建（tsc → lib/）
pnpm typecheck        # 全部类型检查
pnpm test             # 全部冒烟测试（node --test，无框架）
```

## DSH 工具箱

[DSH 工具箱](packages/dsh-plugin-toolbox/README.md)（`@caiqy/dsh-plugin-toolbox`）源码版 0.7.1 面向 DSH `^0.4.0-rc.1`，设置分为「常用 / 搜索 / 生图」。常用包含 PTC 参数防复读和限次重试、Windows Desktop 重启、按 ID 只读查询会话（跨工作区需要完全访问权限）。搜索提供 OpenAI Alpha Search；生图支持多供应商、参考图编辑和会话预览。升级前请[停用同名独立插件并核对配置](packages/dsh-plugin-toolbox/README.md#从独立插件迁移)。

```sh
pnpm --filter @caiqy/dsh-plugin-toolbox typecheck
pnpm --filter @caiqy/dsh-plugin-toolbox build
pnpm --filter @caiqy/dsh-plugin-toolbox test
```

## 子代理注册表子仓库

[注册表](packages/dsh-subagent-registry/README.md)个人发行准备使用 `@caiqy/dsh-subagent-registry@0.17.0-dsh.1`，基于上游 v0.17.0（`36b4acf`）。fork 远端为 `fork`（caiqy），`origin` 为上游 fan56；`main` 保留上游，长期个人分支为 `dsh/enhanced`。发布入口 `pnpm release subagent-registry <version>` 自动指定个人仓库、分支和工作流。个人 tag 前缀为 `caiqy-subagent-registry-v`。真实发布并校验后才加入上方市场索引；不能与上游包同时启用。作者、许可证与上游发行记录保持原样。

## BrowserSkill 子仓库

已发行 `0.4.1-dsh.2` 移除 DSH 实时观察侧栏、浮窗、画中画、实时订阅和后台自动截图，保留六个 `bsk_*` 工具及主动截图的附件预览。源码提交为 `fb6f69ca51ed1a6e983c39ccf2553c580d1cd7a6`，通过 [Actions OIDC](https://github.com/caiqy/BrowserSkill/actions/runs/45344429599) 发布；[发布回执](artifacts/browserskill-upstream-041/release-0.4.1-dsh.2/RELEASE.md)记录公开包与 CI artifact 的校验。此次未安装插件或重启在用 DSH；下文 `0.4.1-dsh.1` 的发行及验收记录保留为历史基线。

`packages/browser-skill/` 是 Git submodule，fork 为 <https://github.com/caiqy/BrowserSkill>（`origin`），官方上游为 <https://github.com/Tencent/BrowserSkill>（`upstream`）。长期增强分支为 `dsh/enhanced`，不绑定上游版本号。旧分支 `dsh/plugin-parity-0.3.3` 保留为迁移前历史，新版本从 `dsh/enhanced` 发布。历史版本 `0.4.1-dsh.1` 通过 Actions OIDC 发布，源码提交为 `3859a15a8af9ef382c9dc441a006cdd5b02f22db`，在已验收的 `8558a89fbc1eb2cc303ef17b9845c81615f4de11` 上仅更新分支说明与包主页。旧版 `0.3.3-dsh.3` 对应 `19232997c523ec7e8e95b724feb99cb0f50d2ed0`。交付证据见本节链接。此前 `0.3.3-dsh.2` 保留 tag `caiqy-dsh-plugin-v0.3.3-dsh.2` / `91fae956183d45e3ec2de197e22cdb27f1866382`。早期本地增强版本 `0.3.3-dsh.1` 保留在 tag `dsh-plugin-v0.3.3-dsh.1` / `cb389bb4a31cfa200ba179e9279e2f6a347509d4`；官方初始基线为 `dsh-plugin-v0.3.3` / `d9a78aed47874459ae1e44523a597e42dd9acf99`。历史发行提交和旧版本 tag 保持不变，新版本继续使用 `dsh/enhanced`。

它保留自己的 pnpm workspace、依赖和构建流程，显式排除在根 workspace 之外。DSH 插件源码位于 `packages/browser-skill/packages/dsh-plugin-browserskill/`。增强方案只能修改 DSH 插件层；浏览器扩展和 bsk CLI/daemon 保持官方原版，本次 0.4.1 合并也不例外。插件层无法等效实现的行为须说明差异并交用户选择，不能转而给其他组件打补丁。配套与验收状态以[本次合并记录](artifacts/browserskill-upstream-041/DELIVERY.md)为准。

新 checkout 获取源码并配置官方远端：

```sh
git submodule update --init packages/browser-skill
git -C packages/browser-skill remote add upstream https://github.com/Tencent/BrowserSkill.git
```

维护时切换到上述长期增强分支，复用现有实现、测试和打包流程。子仓库 `main` 保持官方代码；官方发布新稳定 tag 后，将对应 tag 合入增强分支，处理实际冲突，并移除已被官方吸收的本地增强。完成类型检查、测试、构建、包检查和需要的 Chrome/Edge 冒烟后，提高版本并提交推送，选择统一命令或版本 tag 其中一种方式触发发版。手动发版后不要再推送会触发相同版本发布的 tag；源提交由子模块指针及 npm provenance 固定，已有 tag 不移动。无需为每次升级重新开发或新建维护分支。

先推送子仓库增强分支（若选择 tag 发版，再推送对应 tag），再提交父仓库的子模块指针，确保其他机器能获取对应提交。父仓库固定验收过的提交，不自动跟随分支更新。现有安装包、实测证据和回退入口见 [交付记录](artifacts/browserskill-dsh-enhancement/DELIVERY.md)；其中链接的候选期文档保留当时记录，分支维护方式以本节为准。

## 新建一个插件

1. `cp -r packages/dsh-plugin-example packages/dsh-plugin-<名字>`
2. 改四处：`package.json` 的 `name`、`cordis.patch.yml` 的 `id` 和 `name`、`src/index.ts` 的 `export const name`、根 `package.json` 无需改（`packages/*` 自动纳入）
3. `pnpm install && pnpm build && pnpm test`
4. 按需在 `package.json` 里补 `@deepseek-ai/dsh-*` 依赖（host 提供的服务放 `peerDependencies`，同时放一份到 `devDependencies` 供编译用）

## 本地联调

本机已建好一个隔离的测试 profile `plugins-dev`（从 web 模板复制，不动 `desktop`/`web` 两个日常 profile）：

```bash
pnpm build
dsh plugin --profile plugins-dev add link:./packages/dsh-plugin-example
dsh --profile plugins-dev --dump-config | Select-String example   # 确认条目进了 loader 树
dsh --profile plugins-dev                                          # 启动（占用 web 端口，先停掉日常 GUI 或加 --port）
```

`link:` 是软链，改完 `pnpm build` 重启 profile 即生效，不用重新 add。卸载：`dsh plugin --profile plugins-dev remove dsh-plugin-example`；整个测试 profile 直接删目录 `~/.dsh/profiles/plugins-dev`。

## 三条硬规则

1. **`peerDependencies` 必须写真正的 semver 范围**，不能写 `catalog:` 或 `workspace:`。`dsh plugin add` 会读它并对着当前 dsh 版本做兼容性门禁，看不懂的范围直接拒绝安装（`catalog:` 会被判为不兼容）。
2. **`catalog:` 只用在 `devDependencies`**（见 `pnpm-workspace.yaml`），升级 DSH 宿主版本只改那一处。
3. **`@deepseek-ai/*` 不能依赖 npm 的 `latest` 标签**——部分包的 `latest` 停留在远古版本（`@deepseek-ai/dsh-tools` 的 `latest` 是 `0.0.1-rc.1`，真正在用的是 `next`/`0.2.0-rc.2`）。catalog 里写死版本号。
