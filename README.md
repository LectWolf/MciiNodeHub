# MCII 节点共享 · 桌面本地版

新版包含 Electron 客户端和中心 API。提供者与使用者都在桌面端用 Mihomo 测速。中心保存账号、来源版本、统计和订阅链接，只在用户主动刷新时重新拉取上游。

## 在本机启动

本机已有 Node.js 24、Electron 和 Windows Redis。工作目录为 `MciiNodeHub`，用两个 PowerShell 终端分别运行：

```powershell
npm run local
```

终端显示 `MCII local desktop API http://127.0.0.1:8764` 后，在另一个终端运行：

```powershell
npm run desktop
```

标题栏右侧的图标可打开外观菜单，切换跟随系统、浅色或深色。选择会保留到下次启动。

原生本地栈也提供同一个 [本地网页版](http://127.0.0.1:8764/)。网页可登录、查看详情、组合及导出。Mihomo 测速和发布在桌面版操作。

注册两个本地账号，即可分别走提供者和使用者流程。第一次使用 Mihomo 时，客户端会下载并校验固定版本的 ZIP。侧栏也可以手动安装。退出桌面端后，在服务终端按 Ctrl+C 结束本地栈。

- 原生栈仅支持 Windows x64，使用独立的本机 PostgreSQL 和 Redis，所有服务监听 127.0.0.1。
- PostgreSQL 端口为 55432，本地数据目录为 `%LOCALAPPDATA%\MCII-Next-Local\postgres`。Redis 端口为 56379，仅用作临时缓存。
- 在新机器上先运行 `npm ci`，并把 Windows Redis 解压到 `.local/tools/redis/<发行包目录>/`，或设置 `MCII_REDIS_EXE` 指向 `redis-server.exe`。
- Docker 可用时，也可运行 `docker compose up -d --wait`，再用 `Copy-Item .env.example .env`、`npm run server` 和 `npm run desktop`。Compose 使用 PostgreSQL 18，Windows 原生测试栈使用嵌入式 PostgreSQL 19 测试版。
- 本地 API 默认把测试请求判为中国大陆，用于在本机走完发布和回报流程。正常地区判定按请求 IP 查本项目内的 APNIC 地址段快照，数据库只保存国家代码。

## 使用流程

1. 提供者输入公网 HTTPS 订阅链接或粘贴节点列表。客户端读取、解析并逐个调用 Mihomo 自测。至少一个节点通过后可以发布整份来源。目录卡片显示节点总数、提供者通过数和最近七天的使用者回报。
2. 在目录点击来源名称或「查看节点」，可以查看逐个节点的提供者自测、使用者平均延迟及近七天回报地区。桌面版可单测某一节点；测试反馈按国家或地区汇总，前端不收到回报者的 IP 或账号。使用者也可以多选来源，导入全部节点。工作台显示上游拉取时间和本机导入时间。可手动剔除节点或完成本机测速后一次移除失败及超时的节点。
3. 链接来源距离上次成功拉取满十分钟后，可以要求中心重新拉取。拉取失败时仍可下载上次成功的版本。工作台同步时用 ETag 避免重复下载未变更的正文。
4. 组合可以在本机导出为 Mihomo YAML，也可以保存成订阅链接。覆盖同一条订阅会保留链接。订阅链接提供的是最近一次保存的组合。
5. 国内网络回报会区分提供者自测和不同使用者实测。自测凭证用于绑定账号、版本与地区。通过率仍来自客户端上报，适合用来筛选来源。

Mihomo 固定为 `v1.19.35`。安装时依次尝试官方 GitHub Releases、`ghfast.top` 和 `gh-proxy.com`，三个来源都按同一个固定 SHA-256 校验。x64 官方下载已实测。备用镜像的国内连通性与 Windows ARM64 安装待实测。

## 验证与后续迁移

```powershell
npm test
npm run test:integration
npm run test:desktop
```

接口集成测试使用真实 PostgreSQL 和 Redis。桌面测试启动真实 Electron 与 Mihomo，使用本机受控测试端点，不依赖公网代理是否在线。桌面测试默认从 `.local/test-profile/mihomo` 读取已安装的 Mihomo 文件，也可用 `MCII_E2E_MIHOMO` 指向已校验的核心安装目录。

新版实现了旧版密码摘要和 `/sub/{token}` 的兼容。上线时需做一次数据迁移，并保留原有域名和订阅 token。旧账号、旧订阅和线上容器本轮未迁移。
