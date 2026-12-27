# 前台小妹 · Telegram 双向客服机器人

用户在 Telegram 私聊里按顺序点两个图标，通过后首条咨询自动转到客服群的独立话题。管理员在话题里直接回复，机器人把回复发回用户。可疑咨询由管理员私聊发送 `/review` 处理。

**新部署只填 3 个值：机器人令牌、个人 ID、客服群 ID。** 在 Cloudflare 网页连接 GitHub 后，云端部署工具自动创建 D1 数据库，机器人自动建表。无需手动执行 SQL、配置验证域名或安装本地开发工具。

[① 准备机器人](#tg) · [② 连接 GitHub](#git) · [③ 填三项配置](#env) · [④ 绑定 Webhook](#hook) · [⑤ 测试](#test) · [排错](#faq)

```mermaid
flowchart LR
 A[原 TG 机器人] --> B[网页查两个 ID]
 B --> C[Cloudflare 导入 GitHub]
 C --> D[自动绑定 D1]
 D --> E[填入三项密钥并部署]
 E --> F[网页确认 Webhook]
 F --> G[普通账号私聊测试]
```

> **如果你已部署过上一版**，先在 Worker → Bindings 记下旧 DB 对应的 Database ID。在自己的 GitHub 副本中保留原 `[[d1_databases]]` 下的 `database_id`，以便继续使用同一数据库。旧表和已验证用户可以沿用。更新生产版本后，使用新版接入网页重新绑定一次，哪怕地址相同也要更新请求密钥。旧验证按钮请通过 `/start` 换新。确认新消息正常后，可以删除旧的 SITE_KEY、TURNSTILE_SECRET 和 WEBHOOK_SECRET。新装直接从第 1 步开始。

<a id="tg"></a>
## 1. 准备原 TG 机器人和客服群

### 1.1 拿到令牌，开启群话题

1. 打开 Telegram 官方 [@BotFather](https://t.me/BotFather)，发送 `/mybots`，点原机器人 → **API Token**，复制令牌。保留原来的 @用户名。
2. 建议建专用客服超级群，进入群设置 → 管理群组或编辑 → 开启 **话题（Topics）**。把机器人加为管理员，打开 **管理话题** 并允许发送消息。你自己的账号也要是群主或管理员，回复时关闭匿名身份。群内成员可以查看咨询内容。
3. 电脑浏览器打开 [telegram.html 文件页](./telegram.html)，点右上角 **Download raw file（下载原始文件）**。双击下载的 `telegram.html`，在浏览器里打开。地址栏应以 `file://` 开头。GitHub 的代码预览页只显示源码。整个过程无需命令行。
4. 在本地网页填入 **BOT_TOKEN**，点 **查看机器人与 Webhook**，确认显示的 @用户名。页面直接请求 Telegram 官方接口，令牌仅填在自己的本地页面和 Cloudflare 的 Secret 里。保持这个标签页打开，稍后还要回来绑定。

### 1.2 获取个人 ID 和超级群 ID

```mermaid
flowchart TD
 A[查看机器人与 Webhook] --> B{当前主机}
 B -->|未绑定| C[管理员私聊发送 /start]
 B -->|仍指向已删除的旧服务| D[解除旧绑定并核对旧主机名]
 D --> C
 C --> E[在客服群发送 /id@机器人用户名]
 E --> F[点读取最近消息 ID]
 F --> G[填入两个 ID 并检查群权限]
```

- **如果显示旧主机**，删除旧 Cloudflare 项目并不会自动清除 Telegram 的绑定。确认旧服务已停用，点击 **解除旧绑定**，按提示手动输入旧主机名并二次确认。需要保留现有线上服务且已知两个 ID 时，可把解绑推迟到第 4 步。暂停期间停止接待，工具会保留待投递消息。
- **如果显示未绑定**，管理员先私聊机器人发 `/start`，再到群里发送 `/id@你的机器人用户名`，例如 `/id@mydeskbot`。点 **读取最近消息 ID**。尚未接入时，聊天里没有回复属正常现象。若有旧程序在轮询，先停掉它。

| 网页显示示例 | 填入哪个框 |
|---|---|
| private 小明 · 群或私聊 ID 123456789 · 发送者 123456789 | `ADMIN_ID` 填本人数字 ID **123456789** |
| supergroup 客服群 · 群或私聊 ID -1001234567890 · 发送者 123456789 | `ADMIN_GROUP_ID` 填 **-1001234567890**，保留负号 |

点 **检查群权限**，确认机器人、群名、管理员 ID 都正确。工具最多读取前 100 条积压消息。若找不到群 ID，可复制私有超级群里的消息链接，如 `https://t.me/c/1234567890/42/88`，使用 `c/` 后第一段数字，前面加上 `-100`。注意区分话题编号和群 ID。

<a id="git"></a>
## 2. Cloudflare 网页连接 GitHub，自动创建 D1

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，选定账号 → **Workers & Pages → Create application（创建应用）→ Import a repository / Connect to GitHub**。选择 **Worker**，项目使用 Worker 的消息接口和定时任务。
2. 第一次连接时，按提示安装 Cloudflare GitHub App，选择 **Only select repositories**，授权 `0xdabiaoge/qiantaixiaomei`。如果用自己的 GitHub 账号部署他人的仓库，先在 GitHub 点 **Fork**，再选自己的副本。
3. 按下表检查后点击 **Deploy**。首次使用 Workers 时，按提示注册账号的 workers.dev 子域。

| 部署页面 | 怎么填 |
|---|---|
| Worker name | `qiantaixiaomei`，和 [wrangler.toml](./wrangler.toml) 中的 name 一致 |
| Production branch | `main` |
| Root directory | 默认仓库根目录 |
| Build command | 留空 |
| Deploy command | 保留页面默认的 `npx wrangler deploy`，由 Cloudflare 云端执行 |
| Build variables | 留空，下一步进入 Worker 的运行时设置 |

### 怎样确认 D1 已经接好？

```mermaid
flowchart LR
 A["仓库配置：binding = DB"] --> B[Cloudflare 首次部署]
 B --> C[自动创建 D1 数据库]
 C --> D[Worker → Bindings → DB]
 D --> E[第一条有效更新或定时任务]
 E --> F[(users · updates · delivered)]
```

部署成功后，打开 **Workers & Pages → qiantaixiaomei → Bindings（绑定）**。看到名为 **DB** 的 D1 绑定，点进去记下实际数据库名和 UUID。新库暂时空白也正常，收到第一条合法更新或运行定时任务后才建表。重复初始化会保留已有数据。

Cloudflare 从 GitHub 部署时不会把新库的 UUID 写回仓库。建议在首次部署后，特别是准备重建 Worker、改名或换账号时，在自己仓库的 [wrangler.toml](./wrangler.toml) 用铅笔编辑，在 `binding = "DB"` 下一行写入 `database_id = "实际数据库UUID"` 并提交。这样后续部署明确指向该库。首次新装可以跳过此步。

**自动建库失败时的网页备用步骤**：在同一账号搜索 **D1 SQL Database → Create database**，创建一个库，或选择已有的正确数据库。在 Overview 复制 Database ID，按上段填入自己的 GitHub 仓库并提交，等待重新部署。若日志提示权限不足，请在 Worker 的 Builds 设置中检查部署令牌是否有该账号的 D1 编辑权限。完成后再次检查绑定名称为大写 `DB`。

<a id="env"></a>
## 3. 只填三个运行时密钥

打开 **Workers & Pages → qiantaixiaomei → Settings（设置）→ Variables and Secrets（变量和密钥）→ Add**。选择生产环境，类型选 **Secret**，逐个添加并点击 **Deploy** 使更改生效。

| 变量名 | 值 | 常见错误 |
|---|---|---|
| `BOT_TOKEN` | BotFather 给原机器人的完整令牌 | 手动多加了 bot 前缀，或复制了旧令牌 |
| `ADMIN_ID` | 第 1 步的个人正整数 ID | 填成 @用户名或机器人的 ID |
| `ADMIN_GROUP_ID` | 第 1 步的超级群 ID | 漏了负号，或填了某个话题的编号 |

值直接粘贴，不加引号。三个值都填在 **Worker 设置**，不要写进 GitHub。数据库在 Bindings 中已配置。然后进入 **Settings → Domains & Routes（域名和路由）**，启用并复制生产地址，例如 `https://qiantaixiaomei.example.workers.dev`。请换成你自己的完整网址。浏览器访问根地址显示 404 属正常现象，消息入口只接受 POST。

<a id="hook"></a>
## 4. 在浏览器绑定原机器人的 Webhook

回到第 1 步的本地接入网页。页面关闭过就重新打开，填回同一个令牌和两个 ID。

```mermaid
sequenceDiagram
 participant U as 你的接入网页
 participant T as Telegram
 participant W as Cloudflare Worker
 U->>T: 查询原机器人与当前地址
 U->>T: 核对群话题和权限
 U->>T: 确认后绑定生产地址 /telegram
 T->>W: 推送用户私聊和按钮点击
 W->>W: 校验请求密钥并初始化 D1
 W->>T: 发送随机图标题
```

1. 在 **Worker 根地址** 粘贴完整生产地址，保留 `https://`，末尾无需添加 `/telegram`。工具会自动添加路径。
2. 点 **查看机器人与 Webhook**，确认用户名和当前主机。如果仍绑定其他服务，核对旧主机并按第 1 步解除旧绑定。目标相同可以直接更新。
3. 点 **检查群权限**，再点 **绑定或更新 Webhook**。确认框会显示机器人、客服群和完整目标网址。核对域名确实归你管理，再确认。
4. 显示 **目标地址匹配 是** 后，用普通账号发一条新消息。再次查看机器人与 Webhook，观察积压数和最近错误。目标地址匹配只代表 Telegram 记住了地址，实际收发还要看下一步。

接入网页与 Worker 根据相同 BOT_TOKEN 独立计算请求密钥，无需复制第四项。更换令牌后要先更新 Worker 的 BOT_TOKEN 并部署，再用新令牌点一次绑定。关闭本地页面后，机器人继续在 Cloudflare 运行。需要暂时停止接待时，填入相同根地址，点 **暂停当前地址**。恢复时重新绑定。积压消息会保留，Telegram 最多保存 24 小时。

<a id="test"></a>
## 5. 验收随机验证和双向聊天

使用普通账号私聊原机器人，例如发“昨天购买的机器还没开通”。下面是聊天示意，实际按钮每次随机排列。

```text
请依次点击「雨伞」和「苹果」
本题有效期 2 分钟。已暂存咨询，验证后按顺序检查并转交。

  [ 🍎 ]        [ 🚲 ]        [ 🌙 ]
  [ 🐟 ]        [ ☂️ ]        [ 🌻 ]
  [ 换一题 ]     [ 申请人工接入 ]
```

先点 ☂️，提示第二步后再点 🍎。首次咨询通过检查后应进入群里的专属话题。**主管理员在该话题用个人身份发言，会直接转给访客**。其他成员的发言不会转交。验证和人工审核期间可以直接补发文字、订单号及图片。

| 再试一次 | 预期结果 |
|---|---|
| 用新账号只发 `/start`，完成两步 | 提示发送咨询，发送前不会创建空话题 |
| 点换题、重复点上一步或使用旧题 | 只接受本人当前题目的当前步骤。两分钟到期后点击会换题 |
| 答错三次，中间重新发 `/start` | 换题不清零错误次数。第三次错误冷却 15 分钟，仍可申请人工接入 |
| 点击申请人工接入，或发送“日赚100 联系 @sales123” | 管理员私聊机器人发 `/review` 查看申请。放行会转交暂存内容，封禁会阻止联系，忽略会清除申请 |
| 客服回复后再发正常咨询 | 沿用原话题，无需重复答题 |
| 回到 D1 查看 Tables | 应有 `users`、`updates`、`delivered`、`inbox` 四张表 |

随机按钮主要拦截固定答案脚本，能读取题面和按钮的自动化程序仍可能通过。机器人还会检查广告话术、链接、媒体说明、短时间跨账号重复文案和发送速度。

### 审核期间怎样补发和放行

```mermaid
flowchart TD
 A[访客申请人工接入或触发审核] --> B[首条和补充内容按账号分别暂存]
 B --> C[管理员私聊发送 /review]
 C --> D{点放行时内容有变化吗}
 D -->|新增或编辑| E[返回最新卡片供管理员复核]
 E --> D
 D -->|保持一致| F[从最早一条开始转交到同一话题]
 F --> G{全部成功吗}
 G -->|是| H[清空已转交内容]
 G -->|中途失败| I[未完成的内容留在审核列表]
 I --> C
```

- **访客**可以在等待时补发消息，机器人会显示已暂存的条数。每人最多 20 条。15 秒窗口从第 12 条开始限速，触发时会提示本条未保存，请暂停 15 秒再重发。文本和媒体说明保存快照，图片、文件等按 Telegram 消息编号复制。请保留原媒体直至转交成功。相册按单条处理。
- **管理员**私聊机器人发送 `/review`。每页最多 6 位，卡片按消息顺序列出各条摘要，每条最多 85 个字符，媒体会显示说明或占位。内容更新后旧卡片失效，核对新卡片再决定。放行会将本次暂存内容全部转交。忽略和封禁均清除该用户的暂存内容，封禁另会阻止后续咨询。
- **部分转交失败**时，在 `/review` 查看剩余内容，检查群话题权限后重新放行。已确认转交并写入 D1 的条目会跳过。若媒体已删除或 Telegram 不允许复制，请先核对剩余消息，再决定是否忽略并请用户重发。若 Worker 意外中断，等约 90 秒再刷新 `/review`。Telegram 已接收但尚未写回数据库时中断，重试可能产生重复消息。
- **保留时间**按最后一次补充计算。超过 7 天未更新的暂存内容会由每日定时任务清理。升级时继续使用原 D1，Worker 自动将上一版仍存在的首条咨询迁入 `inbox`。升级前未保存的补发内容需要访客重新发送。请重新发送 `/review` 获取新版卡片。

<a id="faq"></a>
## 6. 常见问题

| 现象 | 排查顺序 |
|---|---|
| GitHub 看不到仓库 | 检查 GitHub App 的仓库授权、账号和生产分支。接入 Worker 项目时选择仓库根目录。 |
| 接入网页只有代码 | 点击 GitHub 文件右上角下载原始文件，确认扩展名为 .html，在本机浏览器打开。 |
| 收不到消息，最近错误 403 | 核对两边令牌一致、生产密钥已部署，下载最新版接入网页重新绑定。 |
| 最近错误 404 或 503 | 404 检查生产主机和路径。503 先查 Worker → Observability → Logs、DB 绑定、三项运行时密钥与机器人权限。 |
| 按钮没反应 | 用最新接入网页重新绑定以订阅 callback_query，再发 /start。旧按钮、已处理或封禁账号不会重复放行。 |
| 验证后群里没有消息 | 先确认发过咨询，再检查管理员私聊 /review、群话题开关和机器人管理话题权限。 |
| 管理员回复没转交 | 核对 ADMIN_ID，在机器人创建的对应话题用个人身份发送。确认访客没有屏蔽机器人。 |
| 已有用户突然要重验 | 检查 Bindings 中 DB 是否仍指向原数据库 UUID。更换数据库会失去旧话题映射，先核对再继续接待。 |

### 官方说明

- [Cloudflare 自动创建 D1 等资源](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning) · [GitHub 云端构建选项](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) · [Worker 运行时密钥](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Telegram Webhook 和积压更新](https://core.telegram.org/bots/api#getting-updates) · [聊天内按钮](https://core.telegram.org/bots/api#inlinekeyboardbutton)
