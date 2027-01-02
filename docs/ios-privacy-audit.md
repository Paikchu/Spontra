# Spontra iOS 隐私清单与 App Store Connect 核对清单

本文档记录 `ios/SpontraApp/PrivacyInfo.xcprivacy`、`web/public/spontra-ios/index.html` 与线上代码数据流的对齐结论，供发版前在 App Store Connect 同步更新「App 隐私」问卷时核对。

## 1. Google `avatar_url` 分类审计结论

- **数据来源与存储位置**：`src/foundation/auth/google.ts` 在验证 Google OIDC ID Token 时读取 `payload.picture` 并校验为合法 HTTPS URL；`src/foundation/auth/session.ts` 将其持久化到 D1 表 `auth_identities.avatar_url`（定义于 `migrations/0106_google_auth.sql`）。
- **Manifest 分类结论**：不需要在 `PrivacyInfo.xcprivacy` 中新增 `NSPrivacyCollectedDataTypePhotosorVideos`。
  - Spontra iOS 不申请设备相册或相机权限，不采集、上传或存储用户的照片/视频文件，也不下载保存头像图片二进制。
  - `avatar_url` 仅是 Google OIDC 身份声明附带的公开头像链接字符串，作为已关联账号的身份元数据由现有的 `NSPrivacyCollectedDataTypeUserID` 和 `NSPrivacyCollectedDataTypeOtherUserContent`（`Linked = true`）覆盖，并已在 `web/public/spontra-ios/index.html` 的「账号与跨设备同步」中明确披露。

## 2. `PrivacyInfo.xcprivacy` 与 App Store Connect 问卷映射

以下项目均不用于跨应用跟踪（`NSPrivacyTracking = false`，各项 `NSPrivacyCollectedDataTypeTracking = false`），用途均为 `NSPrivacyCollectedDataTypePurposeAppFunctionality`：

| Privacy Manifest 数据类型 | Linked | Tracking | 覆盖的实际数据流 |
| --- | --- | --- | --- |
| `NSPrivacyCollectedDataTypeDeviceID` | `true` | `false` | 安装标识与 APNs 设备推送令牌 |
| `NSPrivacyCollectedDataTypeProductInteraction` | `true` | `false` | 已登录用户的交互记录、简报已读回执、目录搜索请求 |
| `NSPrivacyCollectedDataTypeOtherDiagnosticData` | `true` | `false` | 与登录会话关联的请求日志与排障诊断记录 |
| `NSPrivacyCollectedDataTypeEmailAddress` | `true` | `false` | Google OIDC 已验证邮箱 |
| `NSPrivacyCollectedDataTypeName` | `true` | `false` | Google 账号及用户设置的显示名称 |
| `NSPrivacyCollectedDataTypeUserID` | `true` | `false` | `app_profiles.id`、Google `provider_subject`、会话与 OIDC 元数据（含 `avatar_url`） |
| `NSPrivacyCollectedDataTypeOtherUserContent` | `true` | `false` | 个人对话内容、自选股、投资偏好与风控红线文本 |
| `NSPrivacyCollectedDataTypeOtherFinancialInfo` | `true` | `false` | 持仓快照同步、风控规则（guardrails）与调仓模拟（rebalance simulations） |

## 3. 发版前人工核对项

1. 在 App Store Connect → Spontra → App 隐私中，确保所有已收集数据类型及「已关联用户身份（Linked）」状态与上表一致。
2. 确认 App Store Connect 的隐私政策链接指向 `https://businessview.info/spontra-ios/`，且已随 Worker 部署发布最新版本。
3. 运行 `npm run check:privacy-parity`（已包含在 `npm run check` 中）确认清单、策略页与源码保持一致。
