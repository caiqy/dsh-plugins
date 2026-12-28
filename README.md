# dsh-plugins

DSH（DeepSeek Harness）插件开发工作区。工具箱与子代理注册表共用 pnpm workspace，分别构建、测试和发布。注册表是 Git 子模块，有独立的源码仓库和 TypeScript 配置。

## 插件发行与市场索引

在 DSH 插件市场添加以下索引源：

```text
https://raw.githubusercontent.com/caiqy/dsh-plugins/main/index.json
```

索引列出公开 npm 包的固定版本：

| 插件 | npm 包 | 版本 |
| --- | --- | --- |
| Web Search（仅保留历史版本） | `@caiqy/dsh-plugin-web-search` | `0.1.1` |
| DSH 工具箱 | `@caiqy/dsh-plugin-toolbox` | `0.7.1` |
| 子智能体注册表 | `@caiqy/dsh-subagent-registry` | `0.17.0-dsh.9` |

独立 Web Search 不再维护，DSH 0.4 用户请迁移到[工具箱搜索](packages/dsh-plugin-toolbox/README.md#从独立插件迁移)。BrowserSkill 增强版已下架，保留[历史发布记录](artifacts/browserskill-upstream-041/release-0.4.1-dsh.2/RELEASE.md)。

发版使用 GitHub Actions + npm Trusted Publishing（OIDC），不需要在 CI 保存 npm token 或重复浏览器登录。先在对应源码仓库修改版本并推送，再在本仓库选择一个插件发版（版本号为示例）：

```sh
pnpm release toolbox 0.7.2
pnpm release subagent-registry 0.17.0-dsh.1

# 使用现有版本验证 Actions 构建、测试与打包，不发布。
pnpm release toolbox 0.7.1 --check
pnpm release subagent-registry 0.17.0-dsh.1 --check
```

本机需已登录 GitHub CLI；可用 `--ref <branch-or-tag>` 指定已推送的候选。各插件在自己的源码仓库运行发布工作流，只发布所选包。也可推送 `toolbox-v<version>` / `caiqy-subagent-registry-v<version>` tag 触发，或在对应仓库 Actions 手动运行。npm 发布仍需先为每个包配置 Trusted Publisher；新连接需在页面给出的期限内（通常 48 小时）完成一次真实 OIDC 发布来激活，检查模式不能激活连接。注册表手动运行须选择增强分支 `dsh/enhanced`，不要使用跟随上游的 `main` 发布。

工作流会类型检查、构建、测试、打包并验证真实公开 npm 包。市场索引在 Toolbox 工作流成功后及每小时第 17、47 分钟同步工具箱和注册表，不会自动恢复已下架的条目。也可以立即手动同步指定插件：

```sh
gh workflow run sync-market-index.yml --repo caiqy/dsh-plugins -f plugin=subagent-registry
```

索引只有在公开包可下载且哈希校验通过后才更新，保留历史版本。GitHub 定时调度可能延迟，DSH 默认另缓存索引 10 分钟。认证字段、检查模式、失败重试及子模块维护要点见 [AGENTS.md 的发版说明](AGENTS.md#按插件发版github-actions)。根 workspace 不发布。

## 结构

```
packages/
  dsh-plugin-toolbox/      工具箱（常用、搜索、生图）
  dsh-subagent-registry/   子代理注册表（Git 子模块）
tsconfig.base.json        NodeNext + strict，产物 ESM 到 lib/
pnpm-workspace.yaml       packages/* + 依赖版本 catalog
```

## 常用命令

```bash
git submodule update --init packages/dsh-subagent-registry  # 新克隆后执行
pnpm install
pnpm typecheck         # 工具箱
pnpm -C packages/dsh-subagent-registry check
pnpm build             # 两个插件
pnpm test              # 先构建再测试
pnpm test:release      # 发版和索引回归检查
```

## DSH 工具箱

[DSH 工具箱](packages/dsh-plugin-toolbox/README.md)（`@caiqy/dsh-plugin-toolbox`）0.7.1 面向 DSH `^0.4.0-rc.1`，设置分为「常用 / 搜索 / 生图」。常用包含 PTC 参数防复读和限次重试、Windows Desktop 重启、按 ID 只读查询会话（跨工作区需要完全访问权限）。搜索提供 OpenAI Alpha Search；生图支持多供应商、参考图编辑和会话预览。升级前请[停用同名独立插件并核对配置](packages/dsh-plugin-toolbox/README.md#从独立插件迁移)。

```sh
pnpm --filter @caiqy/dsh-plugin-toolbox typecheck
pnpm --filter @caiqy/dsh-plugin-toolbox build
pnpm --filter @caiqy/dsh-plugin-toolbox test
```

## 子代理注册表子仓库

[注册表](packages/dsh-subagent-registry/README.md)的个人发行包为 `@caiqy/dsh-subagent-registry`，不能与上游包同时启用。`main` 保留上游，增强分支为 `dsh/enhanced`。发布入口 `pnpm release subagent-registry <version>` 自动指定个人仓库、分支和工作流。先推送子仓库，再在父仓库固定已验收的子模块提交。

## 本地联调

本机已建好一个隔离的测试 profile `plugins-dev`（从 web 模板复制，不动 `desktop`/`web` 两个日常 profile）：

```bash
pnpm --filter @caiqy/dsh-plugin-toolbox build
dsh plugin --profile plugins-dev add link:./packages/dsh-plugin-toolbox
dsh --profile plugins-dev --dump-config | Select-String toolbox
dsh --profile plugins-dev                                          # 启动（占用 web 端口，先停掉日常 GUI 或加 --port）
```

`link:` 是软链，重新构建后重启测试 profile 即可生效。卸载：`dsh plugin --profile plugins-dev remove @caiqy/dsh-plugin-toolbox`。

## 三条硬规则

1. **`peerDependencies` 必须写真正的 semver 范围**，不能写 `catalog:` 或 `workspace:`。`dsh plugin add` 会读它并对着当前 dsh 版本做兼容性门禁，看不懂的范围直接拒绝安装（`catalog:` 会被判为不兼容）。
2. **`catalog:` 只用在 `devDependencies`**（见 `pnpm-workspace.yaml`）。注册表单独管理 SDK 版本。
3. **`@deepseek-ai/*` 不能依赖 npm 的 `latest` 标签**——部分包的 `latest` 停留在远古版本（`@deepseek-ai/dsh-tools` 的 `latest` 是 `0.0.1-rc.1`，真正在用的是 `next`/`0.2.0-rc.2`）。catalog 里写死版本号。
