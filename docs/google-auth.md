# 自建 Google 登录配置

Spontra 使用 Worker + D1 自建 Google OAuth 2.0 / OIDC 登录体系（[认证模块](../src/foundation/auth/index.ts)），统一覆盖 iOS 客户端、`account.businessview.info` 账户与持仓新闻页，以及 `/admin` 管理后台。

## 1. Google Cloud Console 创建 OAuth 客户端

1. 打开 Google Cloud Console → **APIs & Services** → **OAuth consent screen**（或 Google Auth Platform），配置应用名称与支持邮箱。白名单测试阶段可先保持 Testing 并把你的 Google 账号加入 Test users（或发布为 In production）。
2. 进入 **Credentials** → **Create Credentials** → **OAuth client ID**，应用类型选择 **Web application**。
3. 添加 **Authorized redirect URI**：
   - 生产环境：`https://account.businessview.info/api/auth/google/callback`
   - 本地开发（可选）：`http://127.0.0.1:8787/api/auth/google/callback`
4. 保存生成的 **Client ID** 和 **Client Secret**。iOS 客户端通过系统浏览器（`ASWebAuthenticationSession`）+ PKCE 走同一服务端回调，无需额外创建 iOS Client ID 或引入第三方 SDK。

## 2. 应用 D1 数据库迁移

本地开发：

```sh
npx wrangler d1 migrations apply DB --local --config wrangler.jsonc
```

生产环境由 `main` 分支 Workers Builds 执行 `npm run migrate:ci` 自动应用 [0106_google_auth.sql](../migrations/0106_google_auth.sql)。

## 3. 配置 Worker Secrets / 环境变量

在 Cloudflare Dashboard（Worker → Settings → Variables and Secrets）或本地 `.dev.vars` 中设置：

| 变量名 | 是否必填 | 说明 |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | 是 | Google OAuth Web Client ID |
| `GOOGLE_CLIENT_SECRET` | 是 | Google OAuth Web Client Secret（Secret） |
| `AUTH_SESSION_SECRET` | 是 | 签发 JWT 的高强度随机密钥，可用 `openssl rand -base64url 48` 生成（Secret） |
| `AUTH_ALLOWED_EMAILS` | 闭环白名单模式必填 | 允许登录的 Google 邮箱列表，支持逗号、分号或空格分隔 |
| `ADMIN_ALLOWED_EMAILS` | 可选 | 单独限制可访问 `/admin` 的管理员邮箱；未设置且未开放注册时沿用 `AUTH_ALLOWED_EMAILS`，开放注册时仅回退至 `PORTFOLIO_OWNER_EMAIL` |
| `GOOGLE_REDIRECT_URI` | 可选 | 显式覆盖 Google 回调地址；未设置时 `*.businessview.info` 默认使用 `https://account.businessview.info/api/auth/google/callback` |
| `AUTH_ALLOW_OPEN_SIGNUP` | 可选 | 默认关闭（白名单模式）。后续上线注册页并准备开放公众注册时设为 `true` |

## 4. 移除旧的 Cloudflare Access 策略

自建 Google 登录的请求需要直接到达 Worker，因此在上述 Secret 和迁移就绪并完成部署后：

1. 打开 Cloudflare Zero Trust → **Access** → **Applications**。
2. 移除或 Bypass 针对 `account.businessview.info`（以及如曾配置的 `admin.businessview.info` / `/admin`）的 Cloudflare Access 拦截策略。
3. 确认访问 `https://account.businessview.info/api/auth/session` 返回 `{"configured":true,"googleConfigured":true,"providers":[{"id":"google","enabled":true}],"authenticated":false,"user":null}`。

## 5. 老账号数据衔接

首次使用 Google 登录时，服务端只接受 `email_verified: true` 的 Google 账号：

- 若 `app_profiles` / `user_agent_subscribers` 中已存在唯一匹配的同邮箱历史账号，会自动在 `auth_identities` 中绑定到原 `user_id`，保留已有自选股、投资画像、个人对话与持仓所有者权限。
- 若同邮箱对应多个不同的历史 `user_id`，为避免错配数据会拒绝自动合并并返回 `account_conflict`。
