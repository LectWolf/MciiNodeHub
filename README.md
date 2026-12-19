# MCII 节点共享 · 社区实测与订阅组合平台

新版桌面端采用 **Tauri 2（Rust + Windows WebView2）**，与网页门户共用 `ui/` 界面与原创 MCII Logo 资产。提供者与使用者都在客户端内用 Mihomo 本机测速，中心保存账号、来源版本、统计与托管订阅链接。

> **关于客户端定位与透明性**：桌面客户端的核心职责是在本机实测节点延迟与出口状态、向社区反馈真实可用度并管理组合订阅。软件**默认不开启系统代理与虚拟网卡**，不强制作为代理软件使用；用户可随时导出 Clash / V2Ray 配置文件或订阅链接，在自己惯用的 Clash / FlClash / v2rayN 等第三方客户端中直接使用。

## 在本机启动

本机已有 Node.js 24、Rust 工具链、系统 WebView2 和 Windows Redis。工作目录为 `MciiNodeHub`，用两个 PowerShell 终端分别运行：

```powershell
npm run local
```

终端显示 `MCII local desktop API http://127.0.0.1:8764` 后，在另一个终端运行：

```powershell
npm run desktop
```

标题栏右侧的图标可打开外观菜单，切换跟随系统、浅色或深色。选择会保留到下次启动。

原生本地栈还提供 [网站门户](http://127.0.0.1:8764/) 和 [管理后台](http://127.0.0.1:8764/admin)。登录、节点发现、组合以及测速在桌面端操作。

注册两个本地账号，即可分别走提供者和使用者流程。第一次使用 Mihomo 时，客户端会下载并校验固定版本的 ZIP。侧栏也可以手动安装。退出桌面端后，在服务终端按 Ctrl+C 结束本地栈。

- 原生栈仅支持 Windows x64，使用独立的本机 PostgreSQL 和 Redis，所有服务监听 127.0.0.1。
- PostgreSQL 端口为 55432，本地数据目录为 `%LOCALAPPDATA%\MCII-Next-Local\postgres`。Redis 端口为 56379，仅用作临时缓存。
- 在新机器上先运行 `npm ci`，并把 Windows Redis 解压到 `.local/tools/redis/<发行包目录>/`，或设置 `MCII_REDIS_EXE` 指向 `redis-server.exe`。
- Docker 可用时，也可运行 `docker compose up -d --wait`，再用 `Copy-Item .env.example .env`、`npm run server` 和 `npm run desktop`。Compose 使用 PostgreSQL 18，Windows 原生测试栈使用嵌入式 PostgreSQL 19 测试版。
- 本地 API 默认把测试请求判为中国大陆，用于在本机走完发布和回报流程。正常地区判定按请求 IP 查本项目内的 APNIC 地址段快照，数据库只保存国家代码。

### 端口、网页登录授权与管理员

桌面窗口通过 Tauri IPC 与 Rust 通信。开发用 API 默认监听 8764，端口冲突时可在服务终端设置 `$env:MCII_PORT='18764'`，在桌面终端设置 `$env:MCII_API_URL='http://127.0.0.1:18764'` 后分别启动。Mihomo 的混合代理端口可固定或设为 0 自动分配。固定端口冲突时改用临时空闲端口，代理界面显示本次实际端口。

管理员入口为 `/admin`。在服务端设置 `MCII_ADMIN_PASSWORD` 后重启以初始化 `MCII_ADMIN_USERNAME`（默认 `admin`），账号和权限保存在 PostgreSQL。迁移旧站时应保留原有管理员标识和第三方身份关联，并维持原订阅域名和 token。

在服务端设置 `MCII_OAUTH_GITHUB_CLIENT_ID`、`MCII_OAUTH_GITHUB_CLIENT_SECRET`、`MCII_OAUTH_LINUXDO_CLIENT_ID` 和 `MCII_OAUTH_LINUXDO_CLIENT_SECRET`。已配置的平台会出现在桌面登录页。线上将 `MCII_PUBLIC_ORIGIN` 设为客户端使用的 HTTPS 服务根地址，并在两家平台分别登记以下回调。本机可登记 `http://127.0.0.1:8764` 开头的相同路径，具体以平台登记规则为准。

- GitHub 回调路径为 `/api/auth/oauth/github/callback`
- LINUX DO 回调路径为 `/api/auth/oauth/linuxdo/callback`

桌面端打开默认浏览器。用户输入桌面端显示的六位验证码后，在平台完成授权，桌面端自动接续登录。已有 MCII 账号可在「账号与客户端设置」中绑定身份。

## Logo 与图标资产

- `ui/assets/mcii-logo-mark.svg`：原创 MCII 汇聚图标（可编辑 SVG）
- `ui/assets/mcii-logo-lockup.svg`：MCII 图标 + 字标横向组合（可编辑 SVG）
- `ui/favicon.svg`、`ui/favicon.ico`：同源导出的网页 Favicon
- `src-tauri/icons/`：同源导出的 Windows 窗口图标与打包图标（`icon.ico`、`icon.png` 等）

## 使用流程

1. 提供者输入公网 HTTPS 订阅链接或粘贴节点列表。客户端读取、解析并逐个调用 Mihomo 自测。至少一个节点通过后可以发布整份来源。目录卡片显示节点总数、提供者通过数和最近七天的使用者回报。
2. 在目录点击来源卡片即可查看紧凑来源头部与多列节点卡片，包括真实出口国旗（仅在具备可信出口验证时展示，否则显示中性「地区未知」图标）、提供者自测延迟、使用者平均延迟及样本数和本机测速结果。桌面版可单测某一节点，并返回发现页时保留原有滚动位置与多选状态；测试反馈按国家或地区汇总，前端不收到回报者的 IP 或账号。使用者也可以多选来源，导入全部节点。工作台显示上游拉取时间和本机导入时间。可手动剔除节点或完成本机测速后一次移除失败及超时的节点。
3. 链接来源距离上次成功拉取满十分钟后，可以要求中心重新拉取。拉取失败时仍可下载上次成功的版本。工作台同步时用 ETag 避免重复下载未变更的正文。
4. 组合可以在本机导出为 Mihomo YAML，也可以保存成订阅链接。覆盖同一条订阅会保留链接。订阅链接提供的是最近一次保存的组合。
5. 国内网络回报会区分提供者自测和不同使用者实测。自测凭证用于绑定账号、版本与地区。通过率仍来自客户端上报，适合用来筛选来源。

Mihomo 固定为 `v1.19.35`。安装时依次尝试官方 GitHub Releases、`ghfast.top` 和 `gh-proxy.com`，三个来源都按同一个固定 SHA-256 校验。x64 官方下载已实测。备用镜像的国内连通性与 Windows ARM64 安装待实测。

## 验证与构建

```powershell
npm test
npm run test:rust
npm run test:integration
npm run test:web
npm run test:desktop
npm run desktop:build
```

接口集成测试使用真实 PostgreSQL 和 Redis。网页测试验证发现、详情、分页、国旗未知态与浅/深色主题。桌面测试编译并启动真实 Tauri 2（WebView2）与 Mihomo，使用本机受控测试端点，不依赖公网代理是否在线。桌面测试默认从 `.local/test-profile/mihomo` 读取已安装的 Mihomo 文件，也可用 `MCII_E2E_MIHOMO` 指向已校验的核心安装目录。

新版实现了旧版密码摘要和 `/sub/{token}` 的兼容。上线时需做一次数据迁移，并保留原有域名和订阅 token。旧账号、旧订阅和线上容器本轮未迁移。
