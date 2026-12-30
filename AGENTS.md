# Spontra 开发指引

适用于整个仓库。默认用简体中文，先说结果和对用户的影响，再说明验证情况。用简单的语言解释技术选择，主动给出下一步建议。

## 开始任务

- 在现有仓库根目录工作。先运行 `git status -sb` 和 `git log -1 --oneline`，保留用户的改动。涉及最新代码时核对 `origin/main`，不要擅自切换分支、重置或创建额外工作树。
- 先读 [项目说明](README.md) 和任务涉及的模块。纯咨询、只读审查和文档任务无需安装依赖或启动服务。
- 用户要求检查自动初始化时，先记录初始文件、数据库和环境版本，再做恢复。分别报告启动时已有的内容和本次补齐的内容。手动运行成功不能证明平台自动执行过。

## 禁止预写数据解读

- 所有模块都禁止开发者预写面向用户的数据解读，包括原因推断、走势判断、风险结论和操作建议。不得通过固定文案、条件分支、模板拼接或缺省文案输出此类内容。
- 可以展示指标名称、数值、单位、日期、图表、刻度和有明确阈值的简短状态标签。例如可以显示「MFI 11.2 · 超卖」，禁止自动补上「上涨缺少量能配合」或「出现顶背离迹象」。数据缺失时显示「—」或简短的数据状态。
- 需要解读时，由产品已有的 Agent 分析流程基于实际数据生成。传给 Agent 的提问不得预填分析结论，Agent 无结果时不得用预写解读替代。
- 提交前检查本次改动涉及的界面、接口、通知和 Agent 提示词，确认没有新增或重新引入预写解读。

## 云端开发环境

需要构建、测试或运行应用时，主动完成以下检查。即使云端没有加载启动技能，也按此流程执行。

1. 使用 Node.js 22.13 或以上版本和 npm。核对 `package.json`、`package-lock.json` 和 `ios/ChatVisuals/package.json`。使用项目自带的 Wrangler 和 workerd，移除当前开发进程中过时的 `MINIFLARE_WORKERD_PATH` 覆盖。
2. 检查 `node_modules/.spontra-cloud`、本地 Wrangler、Vite、tsc、`dist/admin.html`、`dist/portfolio-news.html`、`.generated/pdfjs-source.txt` 和本地 D1。依赖或产物缺失、输入变更、迁移未完成或状态不确定时，直接运行 `npm run setup:cloud`。若用户要求只读检查，报告缺项并保持现状。
3. [初始化脚本](scripts/setup-cloud.mjs) 会复用有效依赖、构建 Web、校验 iOS 聊天资源并应用本地迁移。先保护用户对生成文件的修改。遇到错误先定位失败步骤，确认依赖损坏后才用 `npm run setup:cloud -- --reinstall`。不要清空数据库或改锁文件来绕过错误。
4. 需要服务时先检查已有进程。若未启动，在保留的终端运行 `npm run dev -- --local --ip 127.0.0.1 --port 8787`。等待构建完成，检查 `/health` 和 `/ready` 均返回 HTTP 200，状态分别为 `ok` 和 `ready`。只有需要 Vite 热更新时才额外运行 `npm run dev:web`。
5. 数据库就绪检查使用下列本地只读命令。若有待执行迁移，运行初始化并复查。不要写死迁移数量。缺少模型密钥时说明真实 AI 联调受限，其余开发可继续。

```sh
npx wrangler d1 migrations list DB --local --config wrangler.jsonc
npx wrangler d1 execute DB --local --config wrangler.jsonc --command "SELECT COUNT(*) FROM d1_migrations"
```

## 修改与验证

- 后端是单个 Cloudflare Worker。`src/index.ts` 导出入口，`src/worker.ts` 处理请求、队列和定时任务。遵循[架构说明](docs/architecture/README.md)，保持公开研究数据与用户私有会话、持仓隔离。券商接入只读。
- 修改行为时补充对应的回归测试。先运行受影响的测试，再按范围扩大验证。保留失败信息，不要删除断言、跳过测试或改写历史基准来获得通过。

| 修改范围 | 优先验证 |
| --- | --- |
| Agent、接口和数据边界 | `npm run test:agents`、`npm run check:architecture`、`npm run check:boundary`，再按功能运行对应的验收脚本 |
| Web 和 TypeScript | `npm run typecheck`、`npm run build`，页面变更还要检查实际交互 |
| D1 和仓库配置 | 只追加迁移，保留已有 SQL。运行 `npm run check:repository` 并验证本地迁移 |
| Web 与后端完整验证 | `npm run check` 和 `npm run lint`。部署预检使用 `npm run deploy:dry-run` |

## iOS

- 先读 [iOS 说明](ios/README.md) 和 [页面测试手册](ios/UI-TESTING.md)。工程是 `ios/SpontraApp.xcodeproj`。修改工程设置或共享方案时同步维护 `ios/project.yml`，避免重新生成时丢失配置。
- 修改聊天图表、共享组件或相关协议后，运行 `npm run build:chat-ui`、`npm run check:chat-ui` 和 `npm run test:chat-research`。核对并随源码提交更新的 `ios/SpontraApp/Resources/ChatVisuals.deflate`。
- 修改云端测试配置后运行 `python3 -B ios/test_cloud.py`。Linux 可做配置和资源检查，原生编译与模拟器测试需要 Xcode。涉及页面行为时补充用户可见的操作和断言。
- 经授权合并涉及 `ios/` 的变更后，按合并提交查看 GitHub Checks 中的 `iOS Main Tests`。在 Xcode Cloud 报告中分别核实单元测试与页面测试。只能看到汇总时明确说明，未运行或跳过的用例不能算通过。

## 数据与发布

- 初始化只使用本地资源。禁止在初始化中使用 `--remote`、调用生产写入或定时任务端点、复制生产数据。不要输出、提交或索取明文密钥。
- 仅在用户授权范围内推送、合并或发布。合并前核对目标仓库 `Paikchu/Spontra`、分支、差异和检查结果。合入 `main` 可能触发 Cloudflare 自动部署。
- 日常 iOS 测试不归档或分发。仅在明确要求发布 TestFlight 时按 iOS 说明使用 `ios/release.py`，不要手工移动或复用发布标签。
