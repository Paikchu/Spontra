# 宏观预警与持仓新闻的 iOS 锁屏推送

登录后，点侧边栏底部的头像进入「设置」。在「推送通知」里可分别开关「宏观预警推送」「伴投主动提醒」和「持仓新闻推送」。持仓新闻仅对持仓所有者显示，需先开启[持仓新闻监控](portfolio-snaptrade.md#持仓新闻)。三类通知使用同一台设备的 Apple 推送服务（APNs）令牌，各自独立选择。关闭最后一项或退出账号才解除设备登记。

点「设置」里的「投资风格」，用一段话写下投资偏好和风控红线。保存后，个人助手会在后续分析时参考。修改或清空这段话不会变更自动预警规则和设备推送。需要自动监控某个阈值时，请在对话中提出。

分析先写入个人会话和站内简报。宏观提醒保留原有文案。不同媒体的重复报道先合并，ResearchAgent 只核查新的事实。报道和实质进展首次公开的时间须同时在最近 24 小时内，直至提交到 Apple 前仍要满足时效要求。UserAgent 复查持仓并一起分析相关公司的影响后，对已核实的进展、澄清或具体可信的报道提醒一次。报道缺少官方确认时，简报会标明「媒体报道，尚待官方确认」。依据不足、无变化、重复事件及写入失败均不发送。一条报道涉及多只持仓时，锁屏显示合并的股票代码、新闻标题和一句简介。代码较多时折叠为首个代码和总数。点开可在同一条消息逐只查看影响，补充分析沿用原消息且不再次推送。优先使用 ResearchAgent 在同一轮生成的公开预览，缺少预览时从公开调研内容提取，不读取个人简报正文。点按新闻通知后，App 核对账户和订阅，按消息 ID 重新请求获授权的原消息，在首页对话流中定位并高亮，内容可见后才标为已读。

首页点按「跳到未读消息」会定位到本批第一条未读消息的开头，随即收起提示条。只有实际停留查看的那条会标为已读。其余消息可以在首页对话中查看。新的未读消息到达时，提示条会再次出现。点按宏观和伴投通知保留各自的详情入口。

## 运行前配置

1. 按项目现有的 D1 迁移流程应用 `0094_macro_push_devices.sql`、`0097_portfolio_news_push.sql` 和 `0099_news_research.sql`。存量设备只保留原来的宏观订阅。新闻开关默认为关闭。
2. 在 Apple Developer 为 `com.spontra.ios` 开启 Push Notifications，更新签名配置。检查最终签名产物的 `aps-environment`。本项目 Debug 上报 `sandbox`，Release 上报 `production`，分发方式应与实际签名一致。
3. 在 Apple Developer [创建 APNs 签名密钥](https://developer.apple.com/help/account/manage-keys/create-a-private-key/)，限制为需要的应用及环境。按下表将所需值放入 Worker Secrets。如需使用未跟踪的 `.dev.vars` 测试，请在独立的本地配置中把 APNs 所需变量加入 `secrets.required`，以免 Wrangler 过滤。私钥可用完整的多行 `.p8` 文本或将换行写为 `\n`，不要把凭证写入代码、日志或示例文件。

| 变量 | 用途 |
| --- | --- |
| `APNS_TEAM_ID` | Apple Developer 团队的 10 位 Team ID |
| `APNS_KEY_ID`、`APNS_PRIVATE_KEY` | 生产环境的 10 位 Key ID 及其私钥，供 TestFlight 和 App Store 使用 |
| `APNS_SANDBOX_KEY_ID`、`APNS_SANDBOX_PRIVATE_KEY` | 开发环境的 10 位 Key ID 及其私钥，供开发签名设备使用 |

只配置需要的环境。两个环境的密钥独立读取，应用不会尝试用另一环境的凭证重发。服务端采用 [Apple 的令牌认证](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns)，用 ES256 签发 JWT，并在同一 Worker 实例内按环境和密钥复用最多 45 分钟。

## 设备和账号

已通过 Cloudflare Access 登录的客户端使用 `/api/profile/v1/agent/macro-push`。账号取自经过验证的 Access 身份。请求体上限为 4096 字节。

| 请求 | JSON 字段 | 行为 |
| --- | --- | --- |
| PUT | `installationId`（随机 UUID）、`deviceToken`（十六进制字符串）、`environment`（sandbox 或 production）、`topics` | 按安装 ID 和设备令牌更新唯一绑定，同一账号可保留多台设备 |
| DELETE | `installationId` | 只删除当前登录账号与该安装匹配的记录，重复调用安全 |

返回值包括 `ok`、`configured` 和 `accountTag`。登记时 `configured` 表示对应环境有团队 ID、密钥 ID 和私钥配置，未向 Apple 验证密钥或检查实际送达。缺凭证时仍保存用户主动登记的设备，站内简报继续生效。旧账号退出时发出的删除请求不会撤销同一安装在新账号下的绑定。

新版 PUT 的 `topics` 为完整订阅列表，可选 `macro_signal`、`portfolio_news` 和 `companion_alerts`（伴投主动提醒，对所有登录用户开放），至少一项，不得重复。服务端核对持仓权限并回传确认的列表。旧客户端省略该字段时只登记宏观提醒。

APNs 自定义字段仅含 `kind`（与订阅类型一致）、`accountTag`（账号 ID 的 SHA-256 十六进制摘要）、`briefingId` 和 `threadItemId`（`companion_alerts` 使用 `cmp_` 前缀，`portfolio_news` 使用 `news_` 前缀）。账号摘要仅供客户端核对，读取会话仍需登录。设备表保存发送所需的令牌，应限制 D1 访问权限。不要将设备表内容导出到普通日志。

## 网络、追踪和验收

[Apple 的发送协议](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)要求 HTTP/2 和 TLS，且设备令牌必须出现在请求路径。模块使用 Workers `fetch` 发出 alert 请求，不跟随重定向。Cloudflare 的 [workerd 讨论](https://github.com/cloudflare/workerd/issues/4841)记录了部署后可以使用 HTTP/2 的案例，也有定时任务出站失败的反馈。当前 [Workers 的 Node.js 兼容说明](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)将 `node:http2` 列为占位实现。验收时需在部署的 Worker 和目标签名环境检查真实推送，单元测试只验证本地请求构造和响应处理。

**启用真实凭证前应核对追踪数据的访问权限和保留策略。** 应用代码不打印令牌、私钥、请求路径或 APNs 错误原文。该 Worker 已关闭自动追踪并保留运行日志。[Cloudflare 的自动 fetch 属性](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/)包括 `url.path` 和 `url.full`，可能包含设备令牌。当前文档没有提供按单次 `fetch` 关闭自动追踪或改写这些字段的选项。若要恢复其他请求的自动追踪，可先将 APNs 发送移到独立关闭追踪的 Worker，通过私有 [Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) 调用，只在发送端拼接 APNs 路径。当前实现直接从个人 Agent 发送。

运行离线验证可用 `node --experimental-strip-types --test src/agents/user/chat/macro-push.test.ts src/agents/user/chat/portfolio-news-delivery.test.ts src/interface/http/profile-router.macro-push.test.ts`。测试使用内存 SQLite、临时生成的测试密钥和模拟网络响应。持仓新闻发送计数记录在 `portfolio-news-apple-push`，宏观推送使用 `macro-apple-push`。

- 使用已获准的测试账号和真机分别检查开发环境与 TestFlight。确认设备显示已登记。新闻锁屏预览应能读到新闻标题和简介，不附核实状态，不展示个人仓位、成本、持有理由、个人红线或邮箱。点按检查是否定位到原消息，并确认只将对应简报标为已读。切换账号后，再点旧通知应被忽略。
- 查看 `macro-apple-push` 事件的汇总计数。`accepted` 表示 APNs 返回 200，设备可能因离线、通知设置或系统策略未展示。请求设置 `apns-expiration=0`，Apple 不会为离线设备长期保留提醒。
- `removed` 为已清理的失效绑定，清理时核对注册版本，防止迟到响应误删新设备。`failed` 包含签名错误、数据库或网络故障及其他拒收，当前不自动重试。`skipped` 表示环境缺少凭证或发送条件不满足。响应处理参考 [Apple 的错误说明](https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns)。

运行 `npm run test:news-research` 可以在本地 workerd 中使用临时数据库、模拟新闻、模型和公告，测试新闻采集、短任务、查原文、轮次上限、手动隔离、个人简报与去重。测试不会联系真实设备。
