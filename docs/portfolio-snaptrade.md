# SnapTrade Personal 持仓风控接入说明

本模块遵循 SnapTrade 官方 [Build Your Personal Investing App with AI](https://docs.snaptrade.com/docs/build-with-ai.md) 指南，在 Spontra 中以**纯只读、无原始数据落库**的方式接入你的 SnapTrade Personal 账户。

## 1. 架构与安全边界
- **仅服务端调用 SDK**：`src/foundation/brokerage/snaptrade.ts` 通过官方 `snaptrade-typescript-sdk`（`SnaptradeAuth.personalApiKey`）初始化客户端；浏览器与 iOS App 永远不会接触 `SNAPTRADE_CLIENT_ID` 或 `SNAPTRADE_CONSUMER_KEY`。
- **纯只读与个人模式**：不调用 `registerSnapTradeUser`，不传入 `userId` / `userSecret`，不包含任何下单、改单或撤单接口。
- **零原始持仓落库**：账户、余额、持仓、近 24 小时订单与流水均在每次请求时实时拉取并于内存中归一化；D1 数据库（`migrations/0077_portfolio_snaptrade.sql`）仅保存 AI 风控诊断表 `portfolio_diagnoses`。
- **响应与日志安全**：所有 `/admin/portfolio/*` 与 `/api/profile/v1/portfolio*` 端点均返回 `Cache-Control: private, no-store`；服务端不打印完整财务响应。

## 2. 本地开发配置
1. 将你的 SnapTrade Personal 凭证写入本地 `.dev.vars`（该文件已在 `.gitignore` 中被忽略，切勿提交）：
   ```dotenv
   SNAPTRADE_CLIENT_ID=your-personal-client-id
   SNAPTRADE_CONSUMER_KEY=your-personal-consumer-key
   # 可选：限制 account.businessview.info 的持仓访问仅允许本人受邀邮箱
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
# 可选
npx wrangler secret put PORTFOLIO_OWNER_EMAIL
```

## 4. 故障排查
- **部分账户失败**：各账户及子端点使用 `Promise.allSettled` 并发拉取，单个券商报错会显示在页面顶部 `partialFailures` 提示条中，其余账户数据正常显示。
- **连接显示已禁用**：若 SnapTrade 返回 `disabled: true`，说明券商侧授权已过期，请前往 SnapTrade Dashboard 重新验证该券商连接。
- **数据更新延迟**：页面会分别展示「应用拉取时间（`retrievedAt`）」与「券商上报时间（`data_freshness.as_of`）」，若超过 24 小时会提示陈旧数据提醒。
