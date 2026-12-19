# MciiNodeHub 前端交接 · 核心安装、订阅组合与发现

项目目录

```text
F:\开发\02-站点与服务\MCII-日本主节点\MciiNodeHub
```

这里使用共享 HTML、CSS、JavaScript 的网页与 Tauri 2 桌面端。请在 `ui/` 完成界面、组件和适配层。HTTP 接口定义在 `src/server.js`，Tauri 命令定义在 `src-tauri/src/lib.rs`。先读同目录的《MCII 界面与 Logo 改版需求》和分页参考图。以下内容更新其中与安装、工作台、发布和发现有关的要求。

开发用 `npm run local` 启动本地服务，浏览器打开 `http://127.0.0.1:8764/`。另开终端用 `npm run desktop` 启动 Tauri。用本地数据验收。

## Mihomo 安装弹窗

- 从状态区点击安装图标打开自绘弹窗。弹窗打开后自动对预置镜像测速，按响应表现排序，标记首选项。列出 GitHub 官方及备用镜像的实际域名、首字节时间和小文件采样耗时。镜像名称表示下载站，只有确知 CDN 地区时才展示地区。
- 默认选中测速第一的可用源，允许用户改选。用户点下载后再安装。用字节数和百分比显示进度；没有 Content-Length 时展示已下载字节和不定进度。校验、成功或失败都在弹窗内显示。失败时能改镜像并重试。
- 任何测速入口先检查核心。后端返回 `ENGINE_NOT_INSTALLED` 时弹出自绘 toast「请先安装 Mihomo 才能测速」，附「安装」入口。用户关闭 toast 后保留当前节点、选择和页面位置。
- 本机测速统一先热身一次，再取第二次请求的延迟和成功状态。提供者自测、单节点测速和工作台批测采用同一逻辑。可选出口地区探测只提交国家或地区码。

| 调用 | 数据 |
| --- | --- |
| `mcii_engine_status` | `installed, version, mirror` |
| `mcii_engine_mirrors` | 已排序列表 `id, firstByteMs, elapsedMs`，失败为 null。镜像 ID 为 `official`、`ghfast`、`gh-proxy` |
| `mcii_engine_install({ mirror })` | 传镜像 ID 仅尝试该源。旧调用省略时使用自动排序及回退 |
| `mcii:engine-install-progress` | `mirror, phase, received, total`。先注册事件再调用安装，阶段 `connecting`、`downloading`、`verifying`、`complete` |
| `mcii_test({ nodes, mode, detectExit })` | 原有字段 `id, outcome, delay`，可选 `exitCountry`。`detectExit` 缺省为 false |
| `mcii:progress` | 节点测速进度 `mode, completed, total` |

## 发现订阅

- 来源详情回发现页只保留自绘返回箭头。视觉上只显示图标，悬浮和无障碍名称使用「返回发现订阅」。返回后恢复筛选、排序、滚动和已选状态。
- 目录有出口国家／地区、测试地区、提供者、仅看收藏筛选；把出口地区和回报地区分别标注。提供者可通过图标收藏。默认按可用度排，支持按更新时间和节点数排序。更改筛选后清空旧游标。
- 有来源配额时展示剩余流量、总流量或到期时间。缺哪个字段就省略该项。用户选择来源时仍展示原有用户数和限额。
- 从详情按节点勾选，再加入工作台。多选来源导入时需要有明确的节点选择。卡片仅在确认采集到出口地区时展示国旗。自测地区不用于推断节点国旗。

| HTTP 接口 | 说明 |
| --- | --- |
| `GET /api/catalog?country=JP&testRegion=CN&provider=123&favorites=1&sort=availability` | 所有筛选可选。排序支持 `availability / updated / nodes`，使用原 `next / after` 游标。Tauri 用 `mcii_catalog({ mine, after, filters })` |
| `GET /api/providers?q=名称&favorites=1` | 返回公开显示名、ID、收藏状态。Tauri 用 `mcii_providers({ query, favorites })` |
| `PUT/DELETE /api/providers/{id}/favorite` | Tauri 用 `mcii_provider_favorite({ id, favorite })`，提供者 ID 用字符串 |
| 来源目录与详情 `quota` | 可为 null，字段 `remainingBytes, totalBytes, expiresAt` 可分别缺省。到期时间为 Unix 秒 |
| 来源详情 `nodes[].exitRegion` | `{country, verifiedAt, method: "desktop-egress"}` 或 null，来源于提供者的桌面出口实测。使用者回报仍只展示地区汇总 |

## 组合工作台

- 默认用来源卡片分组。同一个来源一张主卡，显示**已选**节点数及已测、通过、失败、失效统计；悬浮或聚焦看所选节点与结果。测试完成后所选节点保留，及时更新卡片数字和悬浮内容。
- 提供「按来源」「全部已选节点」切换。全节点视图指这份组合已选的全部节点，未选择的节点只在来源详情显示。支持多个来源，支持保存订阅链接与下载 YAML。
- 已保存组合打开或刷新时读选择状态。展示可用、新版本匹配、匹配不上、同名或同凭据歧义、提供者下架。失效项保留在标明原因的区域，必须让用户看到。活跃来源提供跳回来源详情的操作，下架来源保留原名称和提供者信息。用户明确移除时，才从组合记录删掉。失效项自动排除出 YAML 和公开订阅链接。
- 匹配顺序为同来源精确指纹、新旧版本中都唯一的同协议凭据、同来源唯一名称。CLI 或网络错误与真正的下架要使用不同提示。
- 组合按来源提交时 `sources: [{ id, version, selected: [指纹] }]`，`profileId` 可选。保留失效项时提交其 `originalId`，接纳已匹配的新节点时用返回的 `id`。某来源所有节点明确移除后即可省略该来源。多个来源含相同节点时，卡片按来源保留关联，导出自动去重。

| HTTP 接口 | 说明 |
| --- | --- |
| `GET /api/subscriptions/{id}/selection` | 返回 `sources, profileId, available`。每个来源的 `nodes` 只包含该组合已选节点。Tauri 用 `mcii_subscription_selection({ id })` |
| `GET /api/subscriptions/{id}/yaml` | 下载已保存组合的当前可用 YAML。Tauri 用 `mcii_subscription_yaml({ id })` |
| `POST /api/compositions/yaml` | 用与保存相同的选择结构导出当前草稿，生成 YAML，不创建订阅。Tauri 用 `mcii_composition_yaml({ input })` |
| 选择状态 | 来源 `current / changed / source_unavailable / legacy`；节点 `available / missing / ambiguous / source_unavailable`。匹配来源为 `via: id / credentials / name` |

早期测试组合只有 YAML 快照，接口返回 `legacy`。引导用户重新从来源选节点并保存，同一条既有订阅链接可以保留。

## 发布来源

- 「高级」折叠默认关键词编辑。首次用 `GET /api/source-options` 或 `mcii_source_options` 获取默认词。提供重置默认与清空。恢复默认时省略关键词，显式清空时传 `keywords: []`。
- 读取链接或粘贴配置后，先展示过滤结果及节点列表预览。分别显示去重数、过滤数和无法解析数。测完后在同一张卡片上显示第二次延迟或失败。完整自测且至少一项通过后才能提交整份来源。
- Tauri `mcii_preview({ input })` 接受 `kind, url, body, keywords`，返回 `nodes, skipped, duplicates, filtered, draft`。把整个 `draft` 对象原样交给现有发布测试凭证接口，刷新时中心会复用发布采用的关键词。检测出口地区时向测试命令传 `detectExit: true`，发布时把测试结果原样提交。
- 配额来自上游标准 `Subscription-Userinfo`；无需从节点名猜测流量或到期日期。

## 规则配置

- 提供可预览的官方默认规则。通过「复制为私人规则」新建后可编辑 DNS、分流规则、手动／测速／回退组、自动国家分组和组引用。可新建多个私人规则、选择组合绑定的配置。引用中的规则删除失败时给出原因。
- 通过 `GET/POST /api/rule-profiles` 列表与创建，通过 `GET/PUT/DELETE /api/rule-profiles/{id}` 读取、改动与删除。官方规则 ID 为 0。Tauri 分别用 `mcii_rule_profiles({ id })`、`mcii_rule_profile_save({ id, input })` 和 `mcii_rule_profile_delete({ id })`。详情响应可作为复制初稿，保存只需设置字段。
- 配置字段 `name, routingEnabled, dnsEnabled, dnsServers, rules, groups`。组字段 `name, type, includeAll, groups, countries, countryGroups, interval, tolerance`。主组名为 `NodePool`。国家分组只包含本次导出中的已选且已知出口地区的节点。

## 客户端演进

本轮界面围绕发现、发布、测速、组合和导出。常驻代理客户端作为后续阶段：先支持从所选组合手动启动本机代理、切换策略组和停止，系统代理与 TUN 分开作为默认关闭的开关。开启由用户主动发起，必要时走 Windows 权限提示，退出及恢复时还原应用修改过的系统代理设置。本轮的测速核心生命周期与系统代理无关。

## 验收清单

1. 未安装核心时点任一测速入口，看到 toast。打开安装弹窗可自动测速、选源、看进度、验证失败后重试。
2. 提供者粘贴带流量信息行的订阅，能看到默认过滤、清空、节点预览、自测、发布及配额展示。导入已有来源不会误改筛选条件。
3. 从两份来源只选几个节点，分别验收来源卡片、全节点切换、回发现、测速和下载。改变来源的节点地址、凭据及名称，分别检查匹配和失效状态。下架一个来源后另一份仍可导出。
4. 验收浅色、深色、跟随系统、窄窗口、键盘焦点和无原生样式的交互。沿用分页参考图，省略号可点击跳 5 页。交付改动文件与网页、桌面截图。

