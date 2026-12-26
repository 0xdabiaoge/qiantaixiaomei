# 前台小妹

Node 26，npm ci 后运行 node --test。生产服务全部在 Cloudflare。

1. 在本目录运行 npx.cmd wrangler login。复制 .dev.vars.example 到 .dev.vars，填写原机器人 BOT_TOKEN、个人数字 ADMIN_ID、话题超级群 ADMIN_GROUP_ID。机器人需要管理话题权限，管理员先私聊机器人。运行 node connect.js 核对身份和权限。
2. npx.cmd wrangler d1 create qiantaixiaomei，把返回的 database_id 填入 wrangler.toml。执行 npx.cmd wrangler d1 execute qiantaixiaomei --remote --file schema.sql。
3. 在 Workers 控制台确认 workers.dev 子域，创建 Managed Turnstile，允许 qiantaixiaomei.<子域>.workers.dev。将 SITE_KEY 和 TURNSTILE_SECRET 填到 .dev.vars。WEBHOOK_SECRET 用独立随机 32 字节十六进制值。保密保存本机配置。
4. 运行 npx.cmd wrangler deploy，然后 npx.cmd wrangler secret bulk .dev.vars 。文件只放模板六项，Cloudflare API 凭据单独保管。检查生产绑定和验证页。
5. 运行 node connect.js https://qiantaixiaomei.<子域>.workers.dev 切换。保留积压更新。紧急暂停可通过 Telegram deleteWebhook 保留积压。
6. 普通账号发咨询，验证后在群内对应话题由指定管理员直接回复。测试图片、广告、编辑、封禁和解封。管理员私聊 /review 看待审。人工放行会转交暂存消息。忽略清掉申请。审核仅展示前 240 字，媒体显示说明或占位，放行前注意核对。
7. 每天 UTC 03:20 清理过期申请（7天）、更新编号（2天）和编辑映射（30天）。话题和封禁长期保留。
