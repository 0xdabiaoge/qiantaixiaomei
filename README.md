# 前台小妹｜Telegram 双向客服机器人

用户私聊原来的 Telegram 机器人，完成验证后把咨询交给客服。客服在超级群里按话题回复。可疑消息先进入管理员私聊的 `/review` 列表。

这份教程按**沿用原机器人、全新 D1、一个主管理员、使用 workers.dev 域名**编写。全程用 Cloudflare 控制台、GitHub 网页和浏览器。无需安装 Node.js、Git 或 Wrangler。图为操作示意，Cloudflare 中英文界面的菜单名称可能略有差异。

[准备 Telegram](#tg) · [创建 D1](#db) · [连接 GitHub](#git) · [配置 Turnstile](#ts) · [填写密钥](#env) · [切换 Webhook](#hook) · [验收与排错](#test)

```mermaid
flowchart LR
  A[原 Telegram 机器人] -->|POST /telegram| B[Cloudflare Worker]
  B <-->|用户状态与话题映射| C[(D1)]
  B -->|私聊验证按钮| D[Telegram 内验证页]
  D -->|POST /verify| B
  B <-->|核验令牌| E[Turnstile]
  B -->|正常咨询| F[客服群话题]
  B -->|可疑咨询| G[管理员私聊待审]
  F -->|指定管理员回复| B
  B -->|私聊发回| A
```

> **最后再绑定 Webhook。** 删除旧 Cloudflare 项目后，Telegram 仍可能保留旧地址。切换前先确认机器人用户名和客服群。绑定时会保留 Telegram 尚未投递的更新，旧消息可能随新消息一起送达。

<a id="tg"></a>
## 1. 准备原机器人和客服群

1. 在 Telegram 找到官方 [@BotFather](https://t.me/BotFather)，发送 `/mybots`，选中原机器人，进入 **API Token**，复制当前令牌。沿用原机器人无需再创建一个。若令牌已经泄露，先在 BotFather 重新签发。
2. 建议使用专用客服超级群。进入群设置 → 编辑或管理群组 → 开启 **话题（Topics）**。把机器人加为管理员，允许管理话题和发送消息。你的个人账号也应是群主或管理员。群里能看到话题的人也能看到咨询内容。
3. 在电脑浏览器打开 [telegram.html 文件页](./telegram.html)，点文件右上角 **Download raw file（下载原始文件）**。确认文件名为 `telegram.html`，双击在浏览器打开，地址栏应以 `file://` 开头。GitHub 的代码预览页不会运行按钮。此工具直接请求 Telegram Bot API，凭据只填在自己的本地页面。
4. 在工具填入 **BOT_TOKEN**，点 **查看机器人与 Webhook**。核对显示的 @用户名。若已有旧地址，先记录旧服务配置。已知个人和群 ID 时可直接进行权限检查，保留旧绑定到第 6 步。若需要读取消息 ID，先按下方说明处理旧地址。

```mermaid
flowchart TD
  A[查看机器人与 Webhook] --> B{当前主机}
  B -->|未绑定| C[私聊发送 /start]
  B -->|已绑定且知道 ID| D[填写个人和群 ID]
  B -->|已绑定且缺 ID| E[核对旧服务并暂停旧地址]
  E --> C
  C --> F[群里发送 /id@机器人用户名]
  F --> G[读取最近消息 ID]
  G --> D
  D --> H[检查群权限]
```

**如何查两个 ID**：确认没有其他程序在轮询这个机器人。用你的管理员号私聊机器人发送 `/start`，再到客服群发 `/id@你的机器人用户名`（例如 `/id@mydeskbot`）。回到工具点 **读取最近消息 ID**。此时机器人尚未接入，聊天里没有回复是正常的。

| 工具里看到的示例 | 要填的值 |
|---|---|
| private 小明 · 群或私聊 ID 123456789 · 发送者 123456789 | `ADMIN_ID` 填你自己的正整数 `123456789` |
| supergroup 客服 · 群或私聊 ID -1001234567890 · 发送者 123456789 | `ADMIN_GROUP_ID` 填完整的 `-1001234567890`，保留负号 |

填好后点 **检查群权限**，确认群名、机器人和管理员 ID 正确。工具只读取最早一批最多 100 条待处理更新。积压太多时，可从 Telegram 桌面版复制该私有超级群内的消息链接，形如 `https://t.me/c/1234567890/42/88`，在 `c/` 后第一段数字前加 `-100` 得到群 ID。个人 ID 也可用 Telegram Desktop 导出自己的账号资料查看。

**旧地址仍存在时**：确认旧服务已停用，暂停期间机器人会停止接待。若旧地址是本项目格式的 `https://旧主机.workers.dev/telegram`，填写旧根地址，点 **暂停当前地址**。其他路径请用原服务解绑，或点击本地工具的“解除旧绑定”，输入旧主机名并二次确认。Telegram 不会返回旧的 secret_token，恢复旧服务需要重新设置原来的密钥。不要把 Token 发送到群、在线调试网站或 GitHub。

<a id="db"></a>
## 2. 创建 D1 并初始化三张表

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，选定账号。进入 **Storage & databases → D1 SQL Database**，也可在控制台搜索 D1。点击 **Create database**，名字填 `qiantaixiaomei`，默认位置即可。后面的 Worker 和 Turnstile 也在同一账号创建。
2. 打开新库，在 **Overview（概览）** 找到 **Database ID**，复制整串 UUID。注意区分 Cloudflare Account ID。
3. 打开仓库的 [schema.sql](./schema.sql)，点击右上角复制原始内容。回到数据库 **Console（控制台）**，粘贴整份 SQL 并点 **Execute / Run**。若界面一次只接受一条，按分号拆为 5 次，按文件顺序执行。每个 CREATE TABLE 必须从 CREATE 到末尾分号完整复制。对相同新库重复执行使用了 IF NOT EXISTS 的建表语句是安全的。
4. 在同一个 Console 单独运行下面的查询。应得到 3 张表和 2 个手动创建的索引。

```sql
SELECT type, name FROM sqlite_master
WHERE name IN ('users','updates','delivered','pending_review','recent')
ORDER BY type, name;
```

```mermaid
flowchart LR
 A[D1 → qiantaixiaomei] --> B[Overview → Database ID]
 B --> C[GitHub → wrangler.toml]
 A --> D[Console → 执行 schema.sql]
 D --> E[users · updates · delivered]
 C --> F[Worker 绑定名 DB]
 E --> F
```

5. 在自己有写权限的 GitHub 仓库中打开 [wrangler.toml](./wrangler.toml)，点铅笔 **Edit this file**。只把全零 UUID 改为刚复制的 Database ID，保留英文引号，点 **Commit changes** 提交到 `main`。如使用他人的仓库，先 Fork 到自己的账号。数据库 ID 是资源标识，数据库访问凭据和机器人令牌请留在 Cloudflare。

```toml
[[d1_databases]]
binding = "DB"
database_name = "qiantaixiaomei"
database_id = "在这里替换成实际的数据库 UUID"
```

代码使用 `env.DB`，所以绑定名必须大写。后续 Git 部署会读取仓库配置，直接在网页临时加一个同名绑定无法修复仓库里的全零 ID。部署成功后在 Worker 的 **Bindings** 检查 `DB → qiantaixiaomei`。

<a id="git"></a>
## 3. 在 Cloudflare 网页连接 GitHub

进入 **Workers & Pages → Create application → Import a repository / Connect to GitHub**，选择创建 **Worker**。若界面提示安装 Cloudflare GitHub App，选择 Only select repositories，授权包含代码的仓库。选中 `0xdabiaoge/qiantaixiaomei` 或你自己的副本。首次使用 Workers 时按提示注册账号的 workers.dev 子域。

| 网页字段 | 本项目填写方式 |
|---|---|
| Project / Worker name | `qiantaixiaomei`，与 wrangler.toml 的 name 一致 |
| Production branch | `main` |
| Root directory | 默认仓库根目录 |
| Build command | 留空，项目直接使用 JavaScript |
| Deploy command | 保留网页默认的 `npx wrangler deploy`，由 Cloudflare 云端执行 |
| Build variables | 留空，机器人密钥在第 5 步填入运行时 |

点击 **Save and Deploy / Deploy**。等待部署日志显示成功。到 **Settings → Domains & Routes** 找到生产地址，确保 workers.dev 已启用。复制完整的 `https://qiantaixiaomei.你的子域.workers.dev`。请使用实际生产域名，避免使用预览版本 URL。根路径显示 404 是预期行为，实际入口见下图。

```mermaid
flowchart LR
 A[GitHub main] --> B[Workers Builds]
 B --> C[生产 workers.dev 主机]
 C --> D["GET /check/申请编号 · 验证页面"]
 C --> E["POST /verify · 验证结果"]
 C --> F["POST /telegram · Telegram 更新"]
```

<a id="ts"></a>
## 4. 配置 Cloudflare Turnstile

进入 Cloudflare 账号下的 **Turnstile → Add widget**。如果找不到，用控制台搜索 Turnstile。

| 表单项 | 示例或选项 |
|---|---|
| Widget name | `qiantaixiaomei-contact` |
| Hostname Management → Add Hostnames | `qiantaixiaomei.你的子域.workers.dev`，添加后确认出现在列表中 |
| Widget Mode | **Managed**，由 Cloudflare 决定是否要求互动 |
| Pre-clearance | 保持关闭 |

主机名只填域名部分，去掉 `https://`、末尾斜杠和路径。保存后复制同一组件的 **Site Key** 和 **Secret Key**，分别用于下一步的两个变量。

```mermaid
flowchart LR
 A[同一个 Turnstile 组件] --> B[Site Key]
 A --> C[Secret Key]
 B --> D[SITE_KEY · 验证页显示组件]
 C --> E[TURNSTILE_SECRET · Worker 校验]
 D --> F[hostname 必须等于生产主机名]
 E --> F
```

页面必须通过机器人发出的按钮打开，手动拼接地址缺少 Telegram 签名和本次申请编号。更换域名时，同步调整 Turnstile 主机名和 Telegram Webhook，并从聊天重新申请验证。

<a id="env"></a>
## 5. 填写 Worker 运行时配置

回到第 1 步的本地工具，点一次 **生成并复制新密钥**。它生成 64 位十六进制字符串。保存到密码管理器，稍后绑定时沿用同一个值。如果浏览器拒绝剪贴板权限，点击密钥框，全选复制。

在 **Workers & Pages → qiantaixiaomei → Settings → Variables and Secrets → Add** 添加以下 6 项。每项输入变量名和值，点保存，最后 **Deploy** 使生产版本生效。值直接粘贴，无需引号或 `变量名=` 前缀。全部用 **Secret** 也可以，尤其是经 Git 部署时可避免普通文本变量被仓库配置覆盖。

| 名称（区分大小写） | 类型 | 从哪里取 |
|---|---|---|
| `BOT_TOKEN` | Secret | BotFather 原机器人令牌，去掉任何额外的 bot 前缀 |
| `ADMIN_ID` | Secret | 主管理员个人数字 ID |
| `ADMIN_GROUP_ID` | Secret | 开启话题的超级群 ID，含负号 |
| `SITE_KEY` | Secret | Turnstile Site Key，会随网页公开 |
| `TURNSTILE_SECRET` | Secret | 同一组件的 Secret Key，仅供后端使用 |
| `WEBHOOK_SECRET` | Secret | 刚在接入工具生成的随机值，供 Telegram 与 Worker 核对请求来源 |

`DB` 是数据库绑定，单独在 Bindings 检查。仓库的 [.dev.vars.example](./.dev.vars.example) 仅用于核对名称，保持空白。确认最新生产部署已生效后再继续。

<a id="hook"></a>
## 6. 把原 TG 机器人切到新 Worker

1. 回到本地 `telegram.html`，确认令牌和两个 ID 仍是第 1 步核对过的值。在 **Worker 根地址** 填入第 3 步的 HTTPS 地址，路径由工具自动补上。**WEBHOOK_SECRET** 必须与第 5 步保存的内容逐字一致。
2. 点 **查看机器人与 Webhook**，核对用户名、当前主机和积压数。若显示其他地址，先按第 1 步处理旧绑定。若已经是目标地址，可以重新绑定以同步密钥。
3. 点 **检查群权限**，确认显示正确群名。点 **绑定或更新 Webhook**，在确认框逐字核对目标域名。地址必须由你自己控制，填错会把消息发送给其他人。
4. 确认后，工具通过 POST 调用 Telegram 的 `setWebhook`，然后调用 `getWebhookInfo` 检查。看到 **目标地址匹配 是** 后，立即用普通账号发一条新消息，再点查看，检查积压是否下降及是否有新的错误。地址匹配只能证明 Telegram 接受了 URL，不能证明密钥和业务逻辑已通过验证。

```mermaid
sequenceDiagram
  participant P as 本地接入网页
  participant T as Telegram
  participant W as 生产 Worker
  P->>T: getMe / getWebhookInfo / 群权限检查
  P->>T: setWebhook，地址末尾为 /telegram
  P->>T: getWebhookInfo 核对地址
  T->>W: POST 更新，附带密钥请求头
  W-->>T: HTTP 200
  W->>T: 发送验证按钮或客服回复
```

工具将并发连接设为 1，订阅普通消息、编辑和按钮回调，保留待处理更新。连接成功后可关闭本地页面，机器人由 Cloudflare 持续运行。**暂停当前地址** 会调用 deleteWebhook，保留积压，恢复时重新绑定。Telegram 最多保留未投递更新 24 小时。不要把含令牌的 API 地址贴进浏览器地址栏、工单或截图。

<a id="test"></a>
## 7. 验收与排错

| 操作 | 应观察到的结果 |
|---|---|
| 普通账号私聊发送“机器还没开通” | 出现验证按钮。通过后客服群创建话题并收到首条咨询。验证前仅暂存第一条，请先等它转交。 |
| 主管理员在该话题直接回复 | 用户收到私聊回复。其他群成员的发言不会转交。 |
| 另一个新账号发送“日赚100 联系 @sales123” | 群里没有新增广告话题。管理员私聊机器人发送 `/review` 查看申请。 |
| 新用户点申请人工接入 | 管理员用 `/review` 查看。放行会转交暂存消息，忽略清除申请，封禁阻止后续联系。摘要最多 240 字，媒体仅显示说明或占位。 |

| 问题 | 先查哪里 |
|---|---|
| GitHub 列表没有仓库 | GitHub → Settings → Applications → Installed GitHub Apps，确认 Cloudflare 能读该仓库，并检查选中的账号。 |
| 首次构建提示 D1 找不到 | 核对生产分支的 wrangler.toml、数据库 UUID、Cloudflare 账号及构建日志。修正后重新部署。 |
| 机器人没回应 | 先在工具看绑定主机和最近错误，再看 Worker → Observability → Logs。403 查 WEBHOOK_SECRET，404 查 /telegram 和域名，503 查 D1 表、BOT_TOKEN 和 Telegram API。浏览器直接 GET /telegram 无法测试密钥。 |
| Turnstile 空白或失败 | 核对 SITE_KEY、配套密钥、允许的主机名。重新从 TG 申请，检查设备网络和 Telegram 内置浏览器。无法加载可申请人工接入。 |
| 群内无法建话题或回复 | 重新检查权限、话题开关、两个 ID。管理员需在对应话题中以个人身份回复，关闭匿名管理员身份。 |
| 旧绑定显示对，但持续 403 | getWebhookInfo 无法读取密钥。重新生成，更新生产 WEBHOOK_SECRET 并部署，再用相同值重新绑定。 |

后续推送到生产分支通常会触发自动部署。域名和 Webhook 密钥不变时无需重复绑定。更新 schema.sql 后仍须按实际变更在 D1 执行迁移。每天 UTC 03:20 定时清理超过 7 天的待处理内容、2 天的更新编号及 30 天的编辑映射。

### 官方参考

- [Cloudflare Workers Git 构建配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) · [Worker 密钥](https://developers.cloudflare.com/workers/configuration/secrets/)
- [D1 入门](https://developers.cloudflare.com/d1/get-started/) · [Turnstile 控制台](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/)
- [Telegram 获取更新与 Webhook](https://core.telegram.org/bots/api#getting-updates) · [Telegram Mini App 身份校验](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
