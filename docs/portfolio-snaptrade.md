# 持仓、风控和 SnapTrade

[个人助手架构图](architecture/user-agent.excalidraw.svg) · [工具和权限](architecture/README.md#useragent) · [返回项目总览](../README.md)

Spontra 通过 [SnapTrade Personal 客户端](../src/foundation/brokerage/snaptrade.ts) 在服务端读取账户、余额、持仓、近期订单与交易记录。用户可以模拟调整仓位、设置风险提醒。券商连接不提供下单、改单或撤单工具。

## 谁能看到持仓

| 入口 | 检查 | 代码 |
| --- | --- | --- |
| iOS 的 `/api/profile/v1/portfolio` 和 `/api/profile/v1/portfolio/diagnose` | 验证账户身份，再比对 `PORTFOLIO_OWNER_EMAIL`。没有配置或邮箱不匹配时返回 403 | [账户路由](../src/interface/http/profile-router.ts) |
| UserAgent 对话和主动提醒 | 持仓快照及调仓模拟检查 `hasPortfolioAccess`。事件分发会重新核对订阅者的邮箱 | [对话工具](../src/agents/user/chat/tools.ts) · [事件分发](../src/agents/user/chat/events.ts) |
| 后台的 `/admin/portfolio/dashboard` 和 `/admin/portfolio/diagnose` | 校验管理员会话。浏览器通过 `/api/admin/portfolio/*` 网关进入 | [后台网关](../src/api/admin/gateway.ts) · [持仓后台](../src/api/admin/portfolio.ts) |

持仓汇总按 USD 估算，单个账户和头寸保留原币种。[行情与研究关联](../src/agents/user/portfolio-risk/enrichment.ts) 补充汇率、行情、最新申报和站内研究覆盖情况。持仓页的公司入口打开「财报与动态」。个人风控规则保存在用户实例的 SQLite 中，和券商账户分开。

## 快照多久更新

[持仓服务](../src/agents/user/portfolio-risk/service.ts) 在 D1 的 [portfolio_cache](../migrations/0079_portfolio_cache.sql) 保存快照，在 [portfolio_diagnoses](../migrations/0077_portfolio_snaptrade.sql) 保存诊断。读取时合并宏观信息和所选诊断。

- 正常快照可复用 5 分钟。空账户或部分读取失败时缩短到 1 分钟。并发同步使用 45 秒租约。
- 有旧快照且支持后台刷新时，先显示旧数据，再异步更新。上游整体失败时，服务保留已有的非空快照，并记录 `lastSyncError`。部分失败可查 `partialFailures`。
- [Worker](../src/worker.ts) 每 10 分钟检查一次。距离上次同步不足 15 分钟时跳过预热，实际间隔受调度时间和刷新结果影响。
- 账户 API 支持 `ETag` 和 `If-None-Match`，内容未变时可返回 304。请求 `?refresh=1` 会尝试强制刷新。可通过 `X-Portfolio-Refreshing` 判断是否正在后台更新。
- [iOS 私有缓存](../ios/SpontraApp/Services/LocalDiskCache.swift) 使用系统文件保护并排除设备备份。[退出账户](../ios/SpontraApp/Store/SpontraAccount.swift) 时清理持仓和助手状态。快照更新时间与券商实际数据时间可能不同。

## 本地配置与排查

只在本地 `.dev.vars` 填写个人凭证。生产环境通过 Worker Secret 设置同名配置，禁止把凭证写入客户端或提交到 Git。

```dotenv
SNAPTRADE_CLIENT_ID=
SNAPTRADE_CONSUMER_KEY=
PORTFOLIO_OWNER_EMAIL=
```

管理入口还需 `REPORT_ADMIN_PASSWORD`。账户入口需可验证的 Access 身份和对应的 `PROFILE_ACCESS_AUD`。可参考 [配置示例](../.dev.vars.example) 和 [Worker 绑定](../wrangler.jsonc)。

```sh
npm ci
npx wrangler d1 migrations apply DB --local --config wrangler.jsonc
npm run dev
```

如果持仓页显示授权已停用，先检查 SnapTrade 中的券商连接。数据陈旧时，对照 `cache.syncedAt`、`retrievedAt` 和券商的时间戳，再检查同步错误。调用诊断会使用配置的模型，单纯执行[缓存测试](../src/agents/user/portfolio-risk/cache.test.ts) 不需要真实券商连接。
