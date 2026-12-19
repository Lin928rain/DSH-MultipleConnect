# DSH-MultipleConnect

**兼容范围** 从 DSH `0.3.0-rc.2` 起，支持同一 0.3.x 系列的后续 RC、正式版和补丁版。当前验证版本为 `0.3.0-rc.4`。未来版本可能改变接口，请参考 [每日兼容性检查](https://github.com/Lin928rain/DSH-MultipleConnect/actions/workflows/dsh-compatibility.yml)。0.4.0 及其预发布版需要重新验证。

把多个消息平台接入 DeepSeek Harness。内连消息共享一个主对话，外连消息进入持久化收件箱。项目基于 [dsh-im-humanize](https://github.com/john-walks-slow/dsh-im-humanize)，并内置 [dsh-proactive](https://github.com/john-walks-slow/dsh-proactive)。

## 插件市场与更新

在「插件 → 实验性插件」开启「自定义插件索引」，从「发现 → 添加索引源」添加以下地址，三个插件共用一次配置。

```text
https://raw.githubusercontent.com/Lin928rain/DSH-PluginMarket/main/index.json
```

推荐从「发现」安装固定提交的版本。进入「设置 → DSH-MultipleConnect → 通用设置」点击「检查更新」，有兼容新版时核对版本与提交，点击确认后由 DSH 官方插件管理器安装。更新可能中断当前会话，按提示重启。也可直接在「发现」刷新和更新。

本地 tgz、目录及未固定完整提交的 Git 安装需要迁移一次。请先备份 Profile 和数据，确认市场可用后再卸载旧包，从市场重装并核对设置。详见[迁移说明](https://github.com/Lin928rain/DSH-PluginMarket#从旧安装迁移)。

## 构建与安装

2.1.0 支持 DSH Web 和桌面端 `0.3.x`。旧版 DSH 请使用 v1.1.5。桌面端可在插件页用本仓库地址安装，也可从 [GitHub Release](https://github.com/Lin928rain/DSH-MultipleConnect/releases/latest) 下载安装包。

本地构建需要 Node.js 24.22.3（24.x）或 26.13.1 以上。Web 版可使用以下命令安装。

```powershell
npm ci
npm run build
npm pack
dsh plugin --profile web add ./dsh-multiple-connect-2.1.0.tgz
```

重新启动 DSH 后，在「设置 → DSH-MultipleConnect → 通用设置」打开主对话、配置连接模式。若曾安装旧 IM 插件，先在同一 profile 中停用旧插件，避免两个宿主连接同一个机器人。原渠道沿用已有配置及凭据存储，新的连接模式与发送授权独立保存，默认全部外连、禁用工具发送和自动推送。已有 DSH 会话仍可以从原工作区访问。

## 主对话与连接

- 插件首次启动后在 DSH 默认工作区创建主对话，初始化为完全访问权限。若 DSH 尚未注册默认工作区，在「通用设置 → 主对话与连接模式」点击「使用默认工作区创建主对话」，插件会在宿主的文档目录下注册 `deepseek-harness/default-workspace` 并创建会话。也可手动选择一个已注册工作区。设置页可打开或归档尚无聊天记录的主对话。
- 归档后自动创建新主对话。旧会话恢复后继续作为普通会话。
- 内连沿用各渠道的访问规则。获准消息进入主对话，直接回复只回到本轮的来源聊天。内连聊天共享同一份上下文。
- 每个连接可保存默认模式、外连自动提醒开关和累计条数。在渠道页打开「聊天与连接模式 → 管理聊天」，可按群聊、私聊、频道或该渠道可识别的话题单独设置。新聊天和未单独配置的聊天继承默认配置，Telegram 群内话题也可继承所在群的配置。
- 内连和外连共用消息库，保存正文、引用、可用的转发结构和附件引用。开启外连提醒后，每个聊天独立累计，提醒只包含来源和数量。更改提醒规则会为受影响的聊天重新计数。
- `list_im_conversations` 列出连接及聊天，`read_im_messages` 分页读取两种模式的历史。两者的 `before` 使用上一页的末尾游标。`read_im_resources` 展开引用、转发或查询平台资源，`open_im_attachment` 按需下载一项附件。
- `send_im` 需要 `botId`、`targetId`，并接受 `text` 或工作区内的 `path`。每次调用发送一条文字或一件附件，可以用 `as` 指定图片、文件等呈现方式。单件主动发送上限为 50 MiB，Snowluma 限 8 MiB，其他平台也可有更低的上限。主对话在内连回合中的原路回复使用独立权限路径。
- 同一 DSH profile 安装 [DSH-PTCWork](https://github.com/Lin928rain/DSH-PTCWork/releases) 后，在各渠道的「聊天与连接模式」可配置每个连接的「允许 PTC 脚本发送」。默认「跟随 Agent」，也可独立允许或禁止。已保存脚本、临时 `run_code` 和定时执行的脚本调用 `send_im` 时都检查这项权限。
- 保留 `message_break`、支持渠道的流式输出和输入中状态。移除了模拟阅读停顿、模拟分段等待和闹钟随机抖动。

## Snowluma

在 Snowluma 为一个 QQ 账号启用 OneBot v11 正向 WebSocket，支持消息段数组和 CQ 码。打开插件的「Snowluma」渠道页，填写 WebSocket URL、Access Token、允许接收消息的 QQ 私聊账号和群号。两种模式均保存白名单群实际收到的消息，内连群聊仍通过 `@机器人` 触发回复。可查询嵌套转发、群文件、相册及平台可见历史。其他 OneBot 实现的扩展能力取决于服务端接口。可以在「投递目标」选择收件人或手动添加 QQ 目标。

Snowluma 支持排队等待、注入纠偏和打断重发。可在 Snowluma 连接中单独选择，未设置时沿用全局设置。纠偏和打断仅作用于同一 QQ 群聊或私聊发起的当前回合，等待确认或审批时会排队。

## 消息与附件存储

在「通用设置 → 消息与附件存储」可以分别选择消息库和附件缓存的目录，也可以手动输入运行 DSH 的机器上的绝对路径。保存设置时开始迁移，可选择迁移成功后清理旧副本。消息历史默认永久保留，附件缓存默认 5 GiB、闲置 30 天清理，单个附件默认最多下载 128 MiB。超过单文件上限的已知大小附件可以在设置中单次放行，总缓存上限仍然生效。

OneBot、飞书、QQ 官方机器人、微信 iLink 和 Telegram 收到附件时只保存引用，可用的平台缩略图按预算缓存。需要原件时调用 `open_im_attachment`。缓存清理后仍可查原消息和附件信息，重新下载取决于平台权限和链接有效期。飞书合并转发中的附件只保留可读元数据。旧版未保存的平台资源 ID 无法从本地记录恢复。

## 主动唤醒

在 DSH「主动唤醒」设置中管理一次性闹钟、周期闹钟、Cron、文件时间表、免打扰和历史。主对话中创建且省略目标的原地唤醒闹钟跟随当前主对话。

在 DSH `0.3.x` 的同一 profile 安装并启用 [PTCWork v2.1.0](https://github.com/Lin928rain/DSH-PTCWork/releases/tag/v2.1.0) 或兼容版本后，闹钟可以选择「唤醒 Agent」「仅运行 PTC 脚本」或「先运行 PTC 脚本，再唤醒 Agent」。脚本模式支持 PTCWork 执行器，也支持加载了 `dsh-ptcwork/native` 的 Native 预设（需要 [PTCWork v2.1.0](https://github.com/Lin928rain/DSH-PTCWork/releases/tag/v2.1.0) 或兼容版本）。脚本使用目标会话的工作目录和工具权限，运行历史记录所用版本、结果摘要或错误。组合任务在脚本成功后才唤醒 Agent。

工具 `proactive_set`、`proactive_update` 和文件时间表支持 `execution_mode`（`agent`、`script` 或 `script_then_agent`）、`ptc_script` 和可选的 `ptc_project`。省略项目时使用目标会话的项目。纯脚本任务可省略 `prompt`。

纯脚本任务可开启「目标会话忙时也运行」（`run_while_busy: true`）。脚本使用独立的 PTC 执行环境，并沿用目标的工作区、预设和沙箱设置。各类闹钟可设为「重要任务」（`important: true`），目标 Agent 忙时持续等待。同一会话的等待任务按原定触发时间执行。周期闹钟每次保留一个待执行轮次。

闹钟、DSH 定时任务和外连消息达到提醒阈值唤醒主对话时，助手正文默认留在 DSH。需要通知时，让 Agent 先成功调用 `set_im_reply_delivery({ enabled: true })`，随后定稿的正文会立即逐段发送。调用 `set_im_reply_delivery({ enabled: false })` 可在本轮恢复静默。平台用户直接发起的对话默认开启，沿用原会话的回复方式。静默期间的正文不会补发。

主动投递收件人在「通用设置 → 主动投递设置」中选择。自动选择仅在恰好有一个符合条件的内连私聊时发送，也可指定收件人或设为仅在 DSH 回复。重启恢复、Webhook 等其他自动回合继续按原规则在完成后发送最终回复。闹钟的即时投递结果写入闹钟历史。

内连消息仍回复到发起它的 IM 聊天。在 DSH 手动输入或在其他会话运行任务时，可以使用已授权的 `send_im` 显式投递。AI Office 保留原有的独立任务协议。

## 开发

```powershell
npm run build
node --test test/multiple-connect.test.mjs
node scripts/verify-package.mjs
```

主对话指针、连接设置、消息库和提醒队列默认保存在 `$DSH_HOME/multiple-connect/connections.sqlite`。闹钟数据保存在默认根目录下的 `proactive` 目录。旧渠道配置继续使用原存储位置。上游授权见 [LICENSE](LICENSE) 和 [dsh-proactive LICENSE](vendor/proactive/LICENSE)。
