# DSH-MultipleConnect

Connect DeepSeek Harness to messaging services. Internal chats share the main conversation and receive replies in the originating chat. External chats collect messages in a persistent inbox. When enabled, notifications identify the source chat and its message count.

Supports DSH Web and Desktop 0.2.2-rc.1 through 0.2.2-rc.5, with continued support for 0.2.1-rc.2. Use the repository URL in the Desktop Plugins page or get the archive from the [GitHub Release](https://github.com/Lin928rain/DSH-MultipleConnect/releases/latest). Build locally with Node.js 22.19 or newer using `npm ci`, `npm run build`, and `npm pack`. On DSH Web, use `dsh plugin --profile web add ./dsh-multiple-connect-1.1.1.tgz` to install the archive. In **Settings → DSH-MultipleConnect → General settings**, **Create main conversation in default workspace** registers the host's default workspace folder if needed and creates the conversation. You can also choose an existing workspace.

The main conversation is created with full access and replaced when archived. Connections start in external mode with tool sending and notifications disabled. Agent-initiated messages require an explicit saved target and the connection owner’s permission. Both connection modes share the same inbox. Use `list_im_conversations` and `read_im_messages` for history, `read_im_resources` for native resources, and `open_im_attachment` for a specific download.

Each connection has defaults for connection mode, external notifications, and the message threshold. Open **Manage chats** to override these defaults for a group, direct chat, channel, or supported topic. New chats inherit defaults, and Telegram forum topics can inherit their group settings. Each chat has its own count.

With [DSH-PTCWork](https://github.com/Lin928rain/DSH-PTCWork/releases) installed in the same profile, each connection has an **Allow PTC script sending** setting. It follows the Agent tool permission by default and can allow or deny scripted `send_im` calls independently. This applies to saved, inline, and scheduled PTC scripts.

Snowluma uses its OneBot v11 WebSocket server. Configure the URL, access token, and allowed QQ users and groups in the Snowluma settings. Each Snowluma connection can choose queue, steer, or interrupt, or inherit the global default. Steer and interrupt apply to active turns started by the same QQ chat. The integrated proactive scheduler supports single and recurring alarms, Cron, schedule files, quiet hours, and archived-main replacement for alarms that follow the current main conversation.

With [PTCWork v0.2.1](https://github.com/Lin928rain/DSH-PTCWork/releases/tag/v0.2.1) or a compatible version active on DSH 0.2.2-rc.5, an alarm can wake an Agent, run a saved script without a model turn, or pass a successful script result to an Agent. The target session preset must use the PTCWork executor for script actions. The same actions are available through `proactive_set`, `proactive_update`, and schedule files with `execution_mode`, `ptc_script`, and optional `ptc_project`. Script-only alarms may omit `prompt`.

Set `run_while_busy: true` on a script-only alarm to run it in an independent PTC environment during an active conversation. Set `important: true` on any alarm to keep it queued until the target Agent is idle. Waiting alarms for the same target run in their original scheduled order. Each recurring alarm keeps one pending occurrence.

Assistant text from alarms, DSH scheduled tasks, and external inbox threshold wakes stays in DSH by default. To notify the user, have the agent call `set_im_reply_delivery({ enabled: true })` before writing the update. Each subsequent completed assistant message is sent as it is produced. Call it with `enabled: false` to mute the rest of the turn. Direct IM turns start enabled and keep the originating chat's presentation settings. Reopening delivery only applies to subsequent text.

Choose the proactive recipient under **General settings → Automatic delivery settings**. Automatic selection sends when exactly one internal direct chat is eligible. You can also pin a recipient or keep replies in DSH. Other automated turns, such as restart recovery and webhooks, continue to deliver completed final replies. Alarm delivery outcomes appear in the alarm history.

Replies to inbound internal messages go to the originating IM chat. Use the authorized `send_im` tool for explicit delivery from manual DSH turns or other conversations. Pass `botId`, `targetId`, and either `text` or a file `path` inside the current workspace. Send one attachment per call and optionally select its presentation with `as`. Each attachment is limited to 50 MiB, with lower limits on some platforms. AI Office retains its independent task protocol.

Set separate Host directories for the message database and attachment cache in **General settings → Message and attachment storage**. For OneBot, Feishu, official QQ bots, WeChat iLink and Telegram, original attachments are fetched on demand. The default cache quota is 5 GiB with 30 days of idle retention. The default download limit is 128 MiB per attachment.

[中文文档](README.md) · [dsh-im-humanize](https://github.com/john-walks-slow/dsh-im-humanize) · [dsh-proactive](https://github.com/john-walks-slow/dsh-proactive)
