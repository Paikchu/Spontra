# SnapTrade Personal 持仓风控接入说明

本模块遵循 SnapTrade 官方 [Build Your Personal Investing App with AI](https://docs.snaptrade.com/docs/build-with-ai.md) 指南，在 Spontra 中以**纯只读模式**接入你的 SnapTrade Personal 账户，并通过 **D1 快照缓存 + SWR + iOS 本地加密缓存**降低读取延迟。

## 1. 架构、缓存与安全边界
- **仅服务端调用 SDK**：`src/foundation/brokerage/snaptrade.ts` 通过官方 `snaptrade-typescript-sdk`（`SnaptradeAuth.personalApiKey`）初始化客户端；浏览器与 iOS App 永远不会接触 `SNAPTRADE_CLIENT_ID` 或 `SNAPTRADE_CONSUMER_KEY`。
- **纯只读与个人模式**：不调用 `registerSnapTradeUser`，不传入 `userId` / `userSecret`，不包含任何下单、改单或撤单接口。
- **D1 分层快照缓存（SWR + 单飞租约 + 定时预热）**：
  - `migrations/0077_portfolio_snaptrade.sql` 定义 AI 风控诊断表 `portfolio_diagnoses`。
  - `migrations/0079_portfolio_cache.sql` 定义组合快照缓存表 `portfolio_cache`，缓存归一化后的组合快照（TTL：非空正常组合 5 分钟，空账户或部分接口失败 1 分钟；单飞并发锁 45 秒）；AI 诊断与宏观与流动性上下文在读取时动态合并。
  - 缓存过期时先秒返旧快照，并通过 `ctx.waitUntil` 后台异步向 SnapTrade 同步；`src/worker.ts` 的 `scheduled` 定时任务按 15 分钟最小间隔预热缓存；当上游同步遭遇全量故障时触发 Stale-if-error 保护，保留已有非空快照并记录 `last_sync_error`。
- **条件请求与端侧缓存**：
  - `/api/profile/v1/portfolio` 返回 `ETag` 与 `X-Portfolio-Refreshing` 响应头，支持 `If-None-Match` 返回 `304 Not Modified`，传 `?refresh=1` 可强制实时向 SnapTrade 拉取。
  - iOS 端使用带文件保护且排除 iCloud 备份的 `LocalDiskCache.privateAccount` 存储快照与 `ETag`，实现冷启动秒开、登出/过期即删与后台静默刷新。
- **响应与日志安全**：所有 `/admin/portfolio/*` 与 `/api/profile/v1/portfolio*` 端点均返回 `Cache-Control: private, no-store`；服务端不打印完整财务响应。

## 2. 本地开发配置
1. 将你的 SnapTrade Personal 凭证写入本地 `.dev.vars`（该文件已在 `.gitignore` 中被忽略，切勿提交）：
   ```dotenv
   SNAPTRADE_CLIENT_ID=your-personal-client-id
   SNAPTRADE_CONSUMER_KEY=your-personal-consumer-key
   # 必填：限制 account.businessview.info 的持仓访问仅允许本人受邀邮箱（未配置将返回 403）
   PORTFOLIO_OWNER_EMAIL=you@example.com
   ```
2. 执行本地 D1 迁移并启动 Worker：
   ```bash
   npx wrangler d1 migrations apply DB --local --config wrangler.jsonc
   npm run dev
   ```
3. 访问 `/admin/portfolio` 即可查看「持仓风控」工作台。

## 3. 生产环境部署
通过 Wrangler Secret 注入凭证（不要写入 `wrangler.jsonc`）：
```bash
npx wrangler secret put SNAPTRADE_CLIENT_ID
npx wrangler secret put SNAPTRADE_CONSUMER_KEY
# 必填：绑定本人受邀邮箱（未配置时 /api/profile/v1/portfolio 将返回 403）
npx wrangler secret put PORTFOLIO_OWNER_EMAIL
```

## 4. 故障排查
- **部分账户失败**：各账户及子端点使用 `Promise.allSettled` 并发拉取，单个券商报错会显示在页面顶部 `partialFailures` 提示条中，其余账户数据正常显示；若全量同步失败且已有缓存快照，会展示最近缓存并附带 `lastSyncError` 提示。
- **连接显示已禁用**：若 SnapTrade 返回 `disabled: true`，说明券商侧授权已过期，请前往 SnapTrade Dashboard 重新验证该券商连接。
- **数据更新延迟**：页面会分别展示「快照同步时间（`cache.syncedAt` / `retrievedAt`）」与「券商上报时间（`data_freshness.as_of`）」，若超过 24 小时会提示陈旧数据提醒；点击「刷新实时数据」或下拉刷新可通过 `?refresh=1` 触发即时同步。
