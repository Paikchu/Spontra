# SpontraApp

Spontra 的原生 iOS 客户端，位于 `Spontra` 单仓的 `ios/` 目录。打开 `ios/SpontraApp.xcodeproj`，选中 `SpontraApp` scheme，即可在 Xcode 中构建和运行（如需根据 `project.yml` 重新生成工程，在 `ios/` 目录执行 `xcodegen generate`）。

宏观分析通过首页对话、信号卡和推送详情提供。侧边栏不设独立宏观页，旧消息中的 `macro_stage` 只作为兼容数据读取。

Web 与 API 后端在同一仓库根目录维护：
- **Cloudflare Workers Builds**：监听仓库根目录并排除 `ios/*`，负责后端与 Web 自动构建部署。
- **Xcode Cloud** 的 `iOS Tag to TestFlight` 工作流只监听以 `ios-v1.0.` 开头的标签。推送到 `main` 不会自动分发。归档后仍分发给「Spontra 内部测试」组。

## 在 Mac 上预览完整 App

1. 安装并打开 Xcode 26 或更新版本，在 **Settings → Components** 中安装 iOS 18 或更新版本的模拟器。首次构建需要联网下载项目锁定的 Swift 依赖。
2. 在访达中双击 [preview.command](preview.command)，或在仓库根目录运行 `./ios/preview.command`。如果 Xcode 要求确认插件，打开 `SpontraApp.xcodeproj`，核对并允许 `A2UISchemaGeneratorPlugin` 后重试。
3. 脚本用 Debug 配置构建原生 App，打开专用的 **Spontra Preview** 模拟器，进入深色 MSFT 动态页。可以轻点标题检查是否停留在当前页，再长按检查解读菜单。再次运行会保留模拟器数据。脚本不归档、不分发。

这个入口用于交互预览。正式页面验收仍按 [UI-TESTING.md](UI-TESTING.md) 从首页开始。Linux 上的 SwiftUI 网页预览缺少 `Security` 和项目的 `A2UICore` 依赖，完整 App 请用 Xcode 构建。

## Xcode Cloud 日常测试

先将本次脚本合入 GitHub 的 main，再在 [App Store Connect](https://appstoreconnect.apple.com/) 中打开 Spontra → Xcode Cloud → Workflows。工作流保存在苹果后台，合入脚本本身不会创建工作流。以下两种方式任选一种。

### 在网页创建

1. 新建空白工作流，名称必须为 `iOS Main Tests`。保留现有 `iOS Tag to TestFlight`。选择同一个仓库、`ios/SpontraApp.xcodeproj` 和相同的 Xcode、macOS 版本。
2. Start Conditions 选择 Branch Changes，分支精确匹配 `main`。Files and Folders 指定 `ios` 文件夹中的任意改动，开启 Auto-cancel。这里使用提交触发，无定时任务。
3. Actions 只保留 Test，选择 iOS、`SpontraApp`、Use Scheme Settings 和一台 iOS 18 或更新版本的 iPhone 模拟器，要求测试通过。Test 会先编译 App 和测试包。不要添加 Archive、TestFlight 或分发操作。
4. 保存并启用。首次在该工作流选择 Start Build，分支选 main。检查日志中有 `Testing main without changing MARKETING_VERSION`，测试报告包含 `SpontraAppTests` 和 [6 条访客页面测试](UI-TESTING.md)，两组均通过，无归档或分发。若需暂停，单独停用此工作流。

### 通过苹果 API 创建

在已安全配置短期 App Store Connect API 令牌 `ASC_TOKEN` 的环境中，从仓库根目录运行以下命令。不要把令牌写入仓库或聊天记录。

```sh
python3 ios/setup_cloud_tests.py
python3 ios/setup_cloud_tests.py --create
```

第一条只读并打印配置。第二条创建并启用测试工作流，已存在同名工作流时会停止。脚本按 `com.spontra.ios` 查找 App，复用发布工作流的仓库和构建环境，从苹果返回的可用设备中选取系统版本最高的 iPhone 模拟器。创建后按上方第 4 步验收。

### 本地回归检查

运行 `python3 -B ios/test_cloud.py` 验证工作流配置、归档限制、标签校验及 A2UI 插件信任逻辑。测试使用临时副本，不访问苹果服务。工作流名称用于识别日常测试，改名需要同步修改脚本。其他工作流仍要求有效的发布标签。

## 发布到 TestFlight

在仓库根目录执行 `python3 ios/release.py` 预览下一版。确认要发布时，在与远端 main 一致的干净工作区执行 `python3 ios/release.py --push`。它只推送一个新标签。不要移动或删除已发布的标签。

首版为 `ios-v1.0.1`。脚本取远端最大补丁号加一，`1.0.9` 之后是 `1.0.10`。除非明确要求，保持主版本和次版本不变。请使用脚本发布，手动打标签会绕过递增检查。

`ci_scripts/ci_post_clone.sh` 校验标签并在云端构建副本中设置 MARKETING_VERSION。例如 `ios-v1.0.10` 对应 TestFlight 版本 `1.0.10`。构建号由 Xcode Cloud 继续分配。重试同一标签不增加版本号。

## 模拟用户操作验收

在仓库根目录运行 `./ios/run-ui-tests.sh`，或在 Xcode 选择 SpontraUI 和全新 iPhone 模拟器按 ⌘U。详见[新需求验收和回归清单](UI-TESTING.md)。下面的模拟服务仅用于开发调试，不计入这套验收。

## 只读图表的本地验收

SpontraApp 的消息列表和输入框使用 SwiftUI。新图表在只读的 WKWebView 中使用 A2UI React 和项目的 shadcn/ui 组件。应用随包提供离线文件，Xcode 构建不依赖网络上的前端资源。已有 SwiftUI 图表记录仍由固定版本的 Swift SDK 校验。首次构建时可在 Xcode 检查并允许依赖的 A2UISchemaGeneratorPlugin。

Xcode Cloud 通过 `ci_scripts/ci_post_clone.sh` 仅信任已审核版本的 A2UISchemaGeneratorPlugin。升级 Swift SDK 时需检查生成器和插件代码，并同步更新 `project.yml`、Xcode 工程、`Package.resolved` 和脚本内的提交指纹。

1. 在仓库根目录运行 `npm ci` 和 `npm run test:chat-research -- --serve-a2ui`。模拟服务只监听 127.0.0.1:8789，使用隔离的 Miniflare、模拟资料和可复现的模型回复。
2. 使用独立的 Debug 安装，设置启动环境变量 SPONTRA_PROFILE_ORIGIN=http://127.0.0.1:8789 和 SPONTRA_DEBUG_BEARER=local-simulator-only。不要加 -agentPreview，它会绕过本地 Agent。可用 -agentAutoSend 加一条完整问题，在聊天框自动提交一次。
3. 查看下面的问题，验证流式更新、深色模式和重新打开后的显示。用 Ctrl+C 停止服务。重启会创建全新的数据库，使用全新的测试安装避免串用本地缓存。

检查卡顿时，可以在同一次本地 Debug 启动中重复传入 `-agentAutoSend`，每个参数后跟一条完整问题。应用等上一条回答完成再发送下一条。连续录制整个过程，确认正文先显示、图表就绪后展开，滚回历史时不抢滚动位置。另做一次不带自动提问参数的冷启动，确认最后一条消息无需触摸即可出现。

| 用模拟服务发送的问题 | 固定测试回复对应的布局 |
| --- | --- |
| 对比 DEMO 和 PEER 最近八个季度的毛利率走势，再列最近四季的准确数字。 | 双折线，随后补四行明细 |
| 先列 DEMO 和 PEER 最近四季的毛利率明细，再比较最近八季的差距。 | 先表格，再显示差值柱状图 |
| 我的持仓和现金是怎么分布的？ | 份额能核对为百分之百才可选环形图 |
| 比较一下不同压力情景下的组合损失。 | 有正负方向的柱条和明细 |
| 过去三个月美债十年期收益率怎么变的？ | 面积图和首尾读数 |
| DEMO 减仓 25% 后风险怎么变？ | 调仓前后对比和压力情景 |
| 零售行业的提价能力是否可持续？ | 下一次同步后显示深研简报、图表和独立报告入口 |
| 只用文字总结我的持仓分布。 | 只显示文字 |

要验证本机推理，可先启动支持流式响应和工具调用的 OpenAI 兼容服务，在启动模拟服务时设置 SPONTRA_A2UI_LOCAL_PORT 和 SPONTRA_A2UI_LOCAL_MODEL。范围判断、聊天和布局请求会发往对应的 127.0.0.1 端口。此选项只在本地模拟模式生效，不转发任何凭据。研究证据和深研模型仍用预设样本。测试空头与负现金可以使用 SPONTRA_DEMO_LEVERAGED=1。

### 更新离线资源

修改 ChatVisuals、共享组件或数据协议后，在根目录运行 `npm run build:chat-ui`。提交源码时一并保留 SpontraApp/Resources/ChatVisuals.deflate。`npm run check:chat-ui` 会检查类型和资源是否与源码一致。`npm run test:chat-research` 验证后端、实际读数、重放和旧客户端。ComposedSurfaceTests 验证离线资源、增量替换和异常消息。详见[架构说明](../docs/architecture/chat-visuals.md)。
