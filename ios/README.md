# SpontraApp

Spontra 的原生 iOS 客户端，位于 `Spontra` 单仓的 `ios/` 目录。打开 `ios/SpontraApp.xcodeproj`，选中 `SpontraApp` scheme，即可在 Xcode 中构建和运行（如需根据 `project.yml` 重新生成工程，在 `ios/` 目录执行 `xcodegen generate`）。

宏观分析通过首页对话、信号卡和推送详情提供。侧边栏不设独立宏观页，旧消息中的 `macro_stage` 只作为兼容数据读取。

Web 与 API 后端在同一仓库根目录维护：
- **Cloudflare Workers Builds**：监听仓库根目录并排除 `ios/*`，负责后端与 Web 自动构建部署。
- **Xcode Cloud**：归档 `ios/SpontraApp.xcodeproj`（监听 `main` 分支的 `ios/` 目录变更），并分发到 TestFlight 的「Spontra 内部测试」组。
