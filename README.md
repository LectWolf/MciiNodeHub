# MciiNodeHub

[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=flat-square&logo=windows)](https://github.com/LectWolf/MciiNodeHub/releases)
[![Tauri](https://img.shields.io/badge/Desktop-Tauri%202%20%2B%20Rust-24C8DB?style=flat-square&logo=tauri)](https://tauri.app/)
[![Runtime](https://img.shields.io/badge/Server-Node.js%2022%2B-339933?style=flat-square&logo=node.js)](https://nodejs.org/)
[![Database](https://img.shields.io/badge/DB-PostgreSQL%20%2B%20Redis-4169E1?style=flat-square&logo=postgresql)](https://www.postgresql.org/)

**MCII 节点共享**是一个面向节点共享、本机实测与订阅编排的开源全栈平台。桌面端基于 **Tauri 2（Rust + WebView2）** 与 **Mihomo** 内核构建，服务端采用 **Node.js + PostgreSQL + Redis**，提供只读公开门户、统一 API 网关、托管订阅分发与运维中后台。

> **客户端定位与安全边界**：桌面客户端的核心职责是在本机执行节点测速、校验真实出口地区/质量、向社区异步反馈可用度以及编排个人订阅。客户端**默认不开启系统代理与虚拟网卡（TUN）**，不强制接管用户流量；所有组合均可随时导出为 Clash / Mihomo YAML、V2Ray Base64 或托管订阅链接，在任意第三方客户端中使用。

---

## 架构概览

```mermaid
flowchart LR
    subgraph Desktop["Desktop Client (Tauri 2 + Rust)"]
        UI["Shared Web UI (ui/)"]
        IPC["Tauri IPC / API Client"]
        Core["Mihomo Core (Probing & Optional Proxy)"]
        UI --> IPC
        IPC --> Core
    end

    subgraph Server["API & Portal Server (Node.js)"]
        API["REST API / Subscription Engine"]
        Portal["Public Portal (/) & Admin Console (/admin)"]
        Cache["In-Memory LRU + Redis + Singleflight"]
        API --> Cache
        Portal --> Cache
    end

    subgraph Storage["Persistence & Distribution"]
        PG[("PostgreSQL")]
        RD[("Redis")]
        CDN["Object Storage CDN / Self-Hosted Mirror"]
    end

    IPC -- "HTTPS + gzip + ETag" --> API
    Cache --> PG
    Cache --> RD
    API -. "SHA-256 Verified Releases" .-> CDN
```

---

## 核心工程特性

- **本机实测与隐私保护**：上游订阅链接与节点明细在服务端均使用 **AES-256-GCM** 静态加密存储；原始订阅 URL 永不向订阅者下发；社区回报仅聚合为匿名统计与地区级结果，不暴露回报者 IP 与账号身份。
- **跨来源同节点共识**：通过规范化连接参数生成的确定性指纹（`node_id`）维护独立的 `node_reports` 聚合表，相同节点在不同来源间自动共享近 7 天实测通过率、平均延迟、出口地区与 IP 质量。
- **五维可用度排序引擎**：综合考量 **近期通过率（38%）**、**对数可用节点规模（22%）**、**平均延迟（16%）**、**活跃使用与回报人数（14%）** 及 **出口 IP 质量（10%）**，并对极低通过率来源施加衰减保护；同时支持「最多人订阅」「最新发布」「最近更新」「节点数量」排序。
- **多层缓存与高并发设计**：
  - 服务端：有界 LRU 节点解析缓存（64 源 / 32 MB 预算）、静态资源内存预压缩缓存、头像 LRU 缓存（256 项 / 8 MB + `immutable`）、Redis 分层缓存与 Singleflight 并发合并。
  - 传输层：全量 JSON / YAML / 静态资源自适应 `gzip` 与 `ETag / 304` 协商缓存，公共目录支持 `stale-while-revalidate`。
  - 客户端：冷启动 SWR 快照、`subSelectionCache`、`subYamlCache` 与单节点测速结果复用。
- **自定义无原生 UI 体系**：桌面端、公开门户与 `/admin` 中后台共享一致的设计令牌与原创 SVG Logo，支持浅色 / 深色 / 跟随系统主题，全量使用自绘下拉、开关、滚动条、弹窗、分页器与纯 DOM Markdown 渲染器（零 `innerHTML`）。
- **多通道客户端分发与自动校验**：内置 GitHub Release 同步、Cloudflare R2（SigV4 签名直传）与服务端限速镜像三通道分发，支持 SHA-256 校验、Range 断点续传与客户端自动更新。

---

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/server.js` | HTTP 服务入口、公共门户 API、订阅渲染、多级缓存与后台调度 |
| `src/admin-routes.js` | `/admin` 运维后台 API（概览、分析图表、用户/来源/订阅管理、系统设置） |
| `src/auth-routes.js` | 账号注册/登录、邮箱验证码、密码重置与会话管理 |
| `src/oauth.js` | GitHub / LINUX DO OAuth 授权流与头像抓取 |
| `src/nodes.js` | 节点协议解析（VLESS / VMess / Trojan / SS / SSR / Hysteria2 / TUIC 等）、过滤与指纹生成 |
| `src/profiles.js` | 官方默认规则集、私人规则校验与 Clash / Mihomo YAML 渲染 |
| `src/compositions.js` | 订阅组合、整源跟随与上游刷新对齐（rebase）逻辑 |
| `src/release-dist.js` | 客户端发行版管理、SHA-256 校验与 R2 SigV4 上传 |
| `src/crypto.js` | AES-256-GCM 加解密与密钥封装 |
| `src/schema.sql` | PostgreSQL 表结构、索引与幂等迁移语句 |
| `src-tauri/` | Tauri 2 Rust 宿主、Mihomo 生命周期控制、并发测速引擎与更新器 |
| `ui/` | 跨桌面端与 Web 端复用的前端界面、公开门户、管理后台与 SVG 资产 |
| `test/` | Node 单元测试、集成测试、Web/Admin Playwright 与 Tauri 桌面 E2E 测试 |

---

## 快速开始

### 方式一：Docker Compose（推荐服务端部署）

```bash
cp .env.example .env
# 在 .env 中配置 MCII_DATA_KEY、数据库连接串、MCII_ADMIN_PASSWORD 等必填项

docker compose up -d --wait
npm run server
```

服务默认提供：
- 公开门户：`/`
- 运维管理后台：`/admin`
- 健康检查：`/healthz`
- 托管订阅入口：`/sub/{token}`（按客户端 `User-Agent` 自动识别 Clash YAML 或 V2Ray Base64）

### 方式二：本地全栈开发（Windows x64）

前置依赖：**Node.js 22+**、**Rust stable**、**WebView2** 及本地 PostgreSQL / Redis（或 Docker）。

```powershell
# 1. 安装依赖
npm ci

# 2. 终端 A：启动本地 API 与数据库/缓存栈
npm run local

# 3. 终端 B：启动 Tauri 桌面客户端
npm run desktop
```

---

## 环境变量配置

敏感凭据与站点推广配置均通过环境变量或管理后台「系统设置」写入加密数据库，**严禁提交至代码仓库**。

| 变量名 | 说明 | 默认值 / 示例 |
| --- | --- | --- |
| `MCII_PORT` | HTTP 服务监听端口 | `8764` |
| `MCII_DATABASE_URL` | PostgreSQL 连接字符串 | `postgresql://user:pass@host:5432/db` |
| `MCII_REDIS_URL` | Redis 连接字符串 | `redis://host:6379` |
| `MCII_DATA_KEY` | 静态数据加密主密钥（32 字节 Base64 / Hex） | 必填 |
| `MCII_PUBLIC_ORIGIN` | 对外 HTTPS 根地址（用于订阅链接与 OAuth 回调） | `https://example.com` |
| `MCII_TRUSTED_PROXIES` | 可信反向代理 CIDR 列表 | 可选 |
| `MCII_ADMIN_USERNAME` | 初始化管理员用户名 | `admin` |
| `MCII_ADMIN_PASSWORD` | 初始化管理员密码 | 首次部署必填 |
| `MCII_ADMIN_EMAIL` | 自动提升为管理员的邮箱列表（逗号分隔） | 可选 |
| `MCII_OAUTH_GITHUB_CLIENT_ID` / `_SECRET` | GitHub OAuth 应用凭据 | 可选 |
| `MCII_OAUTH_LINUXDO_CLIENT_ID` / `_SECRET` | LINUX DO OAuth 应用凭据 | 可选 |
| `MCII_PG_POOL_MAX` | PostgreSQL 连接池上限 | `20` |

### OAuth 回调路径

在对应平台登记以下回调地址（以 `MCII_PUBLIC_ORIGIN` 为根）：
- GitHub：`/api/auth/oauth/github/callback`
- LINUX DO：`/api/auth/oauth/linuxdo/callback`

---

## 测试与构建

```powershell
# Node 单元与安全测试
npm test

# Rust 单元测试
npm run test:rust

# 数据库与缓存集成测试
npm run test:integration

# Web 门户与管理后台 Playwright 回归测试
npm run test:web

# Tauri 桌面端端到端测试（真实 WebView2 + Mihomo）
npm run test:desktop

# 构建 Windows 安装包与便携版
npm run desktop:build
```

---

## 版本发布与分发

推送符合 SemVer 的标签（如 `v1.0.3`）将自动触发 `.github/workflows/release-desktop.yml`：
1. 同步 `package.json`、`src-tauri/tauri.conf.json` 与 `src-tauri/Cargo.toml` 版本号。
2. 执行 `npm test` 与 `npm run test:rust`。
3. 构建 Windows x64 NSIS 安装包与便携版可执行文件，并生成 `SHA256SUMS.txt`。
4. 结合仓库根目录 `RELEASE_NOTES.md` 创建 GitHub Release。
5. （可选）配置 R2 Secrets 后自动将主产物推送至 Cloudflare R2 对象存储。

---

## 许可与贡献

欢迎提交 Issue 或 Pull Request。提交前请确认未包含任何密钥、真实订阅链接、私网地址或个人联系方式，并确保本地测试套件通过。
