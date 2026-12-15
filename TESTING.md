# 2.0.0 验证记录

2026-12-15，Windows，Node.js 24.22.3，DeepSeek Harness 0.3.0-rc.2。

- 构建客户端与宿主，运行完整测试。4,249 项中 4,233 项通过，16 项跳过，0 项失败。另行运行 multiple-connect.test.mjs，31 项全部通过，已计入总数。
- 运行 scripts/verify-package.mjs 检查打包产物和宿主依赖。配置、凭据与收件箱未改动存储格式。
- 独立 Web Profile 安装 MultipleConnect 与 PTCWork 2.0.0，主机成功启动，初始化连接数据库和主动任务目录。定时任务、路由和权限通过测试夹具验证。
- 未使用真实机器人凭据，未进行线上收发、现有生产 Profile 原地升级、Electron 桌面操作或真实定时推送。

运行 npm ci 和 npm run check 可复现自动化检查。兼容性工作流每日检查最新 DSH 发布版及独立 Web Profile 的安装和配置合成。
