# SpontraApp 邀请登录

公开财报和前台查询使用 `businessview.info`。个人资料和自选股使用同一 Worker 的独立域名 `account.businessview.info`，由 Cloudflare Access 应用 **SpontraApp** 保护。

邀请测试用户时，在 Zero Trust 的可复用策略 **SpontraApp invited emails** 添加具体邮箱。登录方式为邮箱一次性验证码。iOS 客户端通过 Managed OAuth、PKCE 和系统认证会话完成登录，回调地址为 `com.spontra.ios:/oauth/callback`。Worker 校验 App 专用的 audience，以 Access 已验证的用户标识查询 D1。

`GET /api/profile/v1` 返回邮箱、显示名称和自选股。显示名称更新使用 `PATCH`。单个自选股通过 `PUT /api/profile/v1/watchlist/{ticker}` 添加，通过 `DELETE` 移除。App 启动、回到前台或打开个人资料时刷新线上自选。旧版设备列表可由本人在个人资料中选中后导入。

如果 Access 在邮件验证后只跳转到账号域名根路径，旧的 OAuth 请求已无法完成。该路径会将认证窗口返回 App，App 提示重新发起登录。
