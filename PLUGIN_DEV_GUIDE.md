# JMlis 插件开发指南（`apiVersion: 1`）

本文档说明如何为 **JMlis** 编写、调试和提交漫画（`comic`）、小说（`novel`）和视频（`video`）插件。

## 1. 目录规范

每个插件放在独立的子目录下，入口文件固定为 `main.js`：

```text
plugins/
└── <pluginKey>/
    └── main.js
```

- `<pluginKey>` 必须匹配 `/^[a-z0-9][a-z0-9_-]{1,31}$/`，且**与 `Jmlis.register({ key })` 完全一致**。
- 禁止使用保留名：`jm`、`local`、`system`、`builtin`、`default` 及 Windows 保留设备名（`con`/`prn`/`aux`/`nul`/`com1-9`/`lpt1-9`）。

仓库根目录 `templates/` 提供四类可直接复制的模板：
- [`templates/comic_template.js`](templates/comic_template.js) — 漫画源模板
- [`templates/novel_template.js`](templates/novel_template.js) — 小说源模板
- [`templates/video_template.js`](templates/video_template.js) — 视频源模板
- [`templates/mixed_template.js`](templates/mixed_template.js) — 综合/混合源模板（漫画 + 小说 + 视频）

## 2. Manifest 清单字段（`Jmlis.register(...)`）

插件脚本加载时必须在同步阶段调用 `Jmlis.register({...})`，且**不能在顶层发起网络请求**。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `apiVersion` | 是 | 固定为 `1` |
| `key` | 是 | 插件唯一标识（须与目录名相同） |
| `name` | 是 | 展示名称 |
| `version` | 是 | SemVer 版本号，如 `1.0.0` |
| `minAppVersion` | 是 | 最低兼容 JMlis 版本，如 `3.0.0` |
| `maxAppVersion` | 否 | 最高兼容版本（不含），如 `4.0.0` |
| `type` | 是 | `comic` / `novel` / `video` / `mixed` |
| `mediaTypes` | 条件 | 当 `type: 'mixed'` 时声明支持的具体类型数组（如 `['comic', 'novel', 'video']`）；省略则按已实现方法自动推导 |
| `category` | 否 | 细分类别，如 `doujin` / `novel` / `anime` |
| `language` | 否 | `zh` / `en` / `ja` / `multi` |
| `color` | 否 | 主题强调色（十六进制） |
| `description` | 否 | 简短介绍 |
| `homepage` | 否 | 站点首页 |
| `domains` | 是 | **公网域名白名单**（至少一个；禁止 IP、`localhost`、`.local`） |
| `network` | 否 | `{ mode: 'native' \| 'browser', origin?, vpnHint?, headers? }` |
| `imageHeaders` | 否 | 图片请求默认附加请求头（如 `Referer`） |
| `imageDecrypt` | 否 | `{ type: 'xor' \| 'aes-cbc', keyBase64, ivBase64? }` |
| `media` | 否 | 视频播放配置 `{ mode: 'native', scope: 'session', origin }` |
| `account` | 否 | `{ type: 'cookies', title, required, loginUrl, cookieUrl, requiredCookies }` |
| `settings` | 否 | 插件设置项数组（支持 `select` 等） |
| `defaultFeed` | 否 | 默认展示的 feed key |
| `feeds` | 否 | 列表入口定义 `[{ key, label, mediaType?, layout?, options? }]`（混合源可按 Feed 指定 `mediaType` 与 `layout: 'grid' \| 'list'`） |
| `searchHint` | 否 | 搜索框提示语 |
| `searchFilters` | 否 | 搜索筛选项定义 |
| `browseLayout` | 否 | `'grid'` 或 `'list'` |
| `linkPatterns` | 否 | 链接直达正则数组 |
| `idPattern` | 否 | ID 直达正则 |

## 3. 核心接口方法

插件对象的方法内可通过 `this` 访问宿主注入的隔离上下文：
- `this.http.get/post/put/patch/delete/del/head/text/json/ensureOk`（`POST`/`PUT`/`PATCH`/`DELETE` 视为非幂等写操作，宿主绝不自动重试）
- `this.store.get/set/remove/flush`（普通键写入单插件 2 MiB 硬配额的 `kv.json`；以 `__auth_` 开头的键会自动路由至加密 `PluginSecureStorage`，不写入明文 `kv.json`、导出时自动剥离、退出登录时自动清空）
- `this.cookies.get/set/remove/clear`（仅限本插件域名的安全存储）
- `this.settings`（当前用户保存的插件设置快照）
- `this.log(level, payload)`（自动脱敏日志）

通用全局辅助对象：
- `Jmlis.html.parse(html)` → 返回同步 DOM 文档对象，支持 `select` / `selectFirst` / `text` / `rawText` / `attr` / `innerHtml`
- `Jmlis.html.paragraphs(doc, selector)` → 提取小说正文段落数组（已支持 `<p>`、`<br>` 及 `<pre>` 换行切分）
- `Jmlis.crypto` → `md5` / `sha256` / `hmacSha256` / `aesCbcDecrypt` / `aesCbcEncrypt` / `aesEcbDecrypt` / `xor` / `base64Encode` / `base64Decode`
- `Jmlis.url.parse` / `Jmlis.url.resolve` / `Jmlis.url.buildQuery`
- `Jmlis.utils.collapseWhitespace` / `Jmlis.utils.parseCount` / `Jmlis.utils.lruMap` / `Jmlis.utils.mapLimit`
- `Jmlis.error(code, message, extra?)`

### 标准错误码
`CLOUDFLARE`、`CONFIRM_REQUIRED`、`LOGIN_REQUIRED`、`NOT_FOUND`、`BLOCKED`、`NETWORK`、`TIMEOUT`、`HTTP`、`PARSE`、`CONFIG`、`UNSUPPORTED`、`INTERNAL`

### 按类型需要实现的方法
- **通用**：`feed(feedKey, req)`、`search(req)`、`detail(workId)`；可选 `init()`、`filterOptions(req)`、`searchSuggestions(keyword)`、`related(workId, req)`、`comments(workId, req)`
- **漫画 (`comic`)**：`chapter(workId, chapterId)`、`resolveImage(req)`
- **小说 (`novel`)**：`textChapter(workId, chapterId)`
- **视频 (`video`)**：`videos(workId, chapterId)`（带时效 token 的地址请每次现取，勿长期缓存；可标记 `preferred: true` 指定默认清晰度）
- **混合源 (`mixed`)**：按 `mediaTypes` 同时实现对应的 `chapter` / `textChapter` / `videos`（或 `webVideo`），并建议：
  1. `minAppVersion` 设为 `'3.1.1'` 或更高版本；
  2. 为 `workId` 添加类型前缀（如 `comic:123`、`novel:123`、`video:123`），避免不同板块共享数字 ID 时覆盖本地收藏、阅读进度或离线目录；
  3. 在 `WorkItem`、`WorkDetail`（以及可选的混排章节 `Chapter`）上返回 `mediaType: 'comic' | 'novel' | 'video'`（客户端同时兼容旧字段 `mediaKind`）；
  4. `search(req)` 会收到可选的 `req.mediaType`（跨源聚合搜索按分类过滤时传入），可按需在服务端/脚本侧过滤。

### 可选扩展数据字段
客户端会按字段渐进增强展示，全部字段均为可选并向后兼容：
- **列表卡片 `WorkItem`**：`coverAspect`（宽高比，>1.15 自动切换横版封面布局）、`duration`（封面右下角角标）、`views`（整数播放/阅读量）、`likes`（如 `'92%'`）、`uploaded`
- **详情页 `WorkDetail`**：`subtitle`、`coverAspect`、`uploader`、`category`、`views`、`uploaded`、`likes`、`authorSearch`（`{ keyword, filters? }`）、`seriesTitle`、`series`（`WorkItem[]`）、`related`（`WorkItem[]`，为空时客户端会尝试调用独立 `related()` 方法）、`tags[].tags[]` 可携带 `filters`（允许 `keyword: ''` 纯筛选跳转）、`isFavorited`、`favoriteFolderId`、`isSubscribed`
- **评论 `comments(workId, { page, parentId? })`**：返回 `{ items, page?, hasNext }`；单条评论支持 `author: { name, avatar? }`、`body`（保留换行）、`date`、`likes`、`replyCount`、`repliesAvailable`、`replies`（支持内联与多级懒加载）
- **搜索联想 `searchSuggestions(keyword)`**：返回 `string[]` 或 `[{ text / keyword / name / label }]`（客户端自动防抖并最多展示 12 项）
- **独立推荐 `related(workId, { page, cursor? })`**：返回 `WorkPage`，支持「加载更多推荐」

### 可选：原站账号、书架/收藏与互动接口
实现以下方法后，JMlis 客户端会自动点亮对应入口（未实现则自动隐藏）：
- `checkAccount()` → `{ loggedIn: boolean, username?: string }`
- `logout()` → 清理远端会话与插件侧 `__auth_*` 凭据（宿主退出时也会自动清空 Cookie 与全部 `__auth_*` 安全存储键）
- `favoriteFolders()` → `[{ id, name, count? }]`（或 `{ folders / items: [...] }`）
- `favorites({ folder?, page, cursor? })` → `{ items, page, totalPages?, hasNext, cursor? }`；未登录请抛出 `LOGIN_REQUIRED`
- `interaction(workId, { type, value, folder? })` → `{ ok: boolean, favorited?: boolean, subscribed?: boolean, message?: string }`（`type` 支持 `'favorite'` / `'subscribe'`；写操作，宿主不自动重试、不绑定取消令牌）
- `detail(workId)` 可选返回 `isFavorited?: boolean | null`、`favoriteFolderId?: string | null` 与 `isSubscribed?: boolean | null`，用于详情页初始状态回显（`isSubscribed` 为 `null` 时隐藏订阅按钮）

## 4. 浏览器模式与登录态约定

- 若站点在 Cloudflare 后，将 `network.mode` 设为 `'browser'`。JMlis 客户端会在需要时弹出**可见、可交互**的 WebView 供用户手动完成验证或登录，并将 Cookie 与匹配 User-Agent 同步到该插件的独立沙箱中。
- 在内置浏览器登录模式（`BrowserSessionMode.login`）完成且当前页面域名命中插件 `domains` 白名单时，JMlis 还会自动同步 SPA `localStorage` 中的 `access_token` / `refresh_token` 到加密存储键 `__auth_access_token` / `__auth_refresh_token`（退出登录时自动清空）。
- **严禁**在插件内编写绕过验证码、伪造验证凭证或硬编码个人 Cookie/Token 的代码。

## 5. 本地校验与提交流程

```bash
# 1. 校验全部插件和模板（不改写 index.json）
node tools/publish_plugins.mjs --dry-run --check-templates

# 2. 重新生成 index.json（自动计算 sha256）
node tools/publish_plugins.mjs --check-templates

# 3. 确认 index.json 无漂移
node tools/publish_plugins.mjs --check

# 4. 命令行联调单个插件（需要本机网络可访问目标站点）
node tools/test_plugin.mjs cool18
node tools/test_plugin.mjs wnacg
```

## 6. PR 提交检查清单

- [ ] 插件目录与 `key` 一致且符合命名规范
- [ ] `domains` 仅包含必需的公网域名，无 IP 或内网域名
- [ ] 无硬编码 Cookie、Token、密钥或账号凭据
- [ ] 已运行 `node tools/publish_plugins.mjs --check-templates` 更新 `index.json`
- [ ] 仅涉及 `comic` / `novel` / `video` 三类内容源（或其 `mixed` 混合组合）
