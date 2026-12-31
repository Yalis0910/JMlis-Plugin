# JMlis 插件开发指南（`apiVersion: 1`）

本文档与 **JMlis Flutter 客户端源码** 1:1 对齐，说明如何编写、调试、校验和提交漫画（`comic`）、小说（`novel`）、视频（`video`）与混合源（`mixed`）插件。

> 完整机器可读类型契约见仓库根目录 [`jmlis.d.ts`](jmlis.d.ts)。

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
| `minAppVersion` | 是 | 最低兼容 JMlis 版本，如 `3.0.0`（`mixed` 插件建议 `>= '3.1.1'`） |
| `maxAppVersion` | 否 | 最高兼容版本（不含），如 `4.0.0` |
| `type` | 是 | `comic` / `novel` / `video` / `mixed` |
| `mediaTypes` | 条件 | 当 `type: 'mixed'` 时声明支持的具体类型数组（如 `['comic', 'novel', 'video']`）；省略则按已实现方法自动推导 |
| `category` | 否 | 细分类别，客户端识别以下 14 个值：`doujin`（同人）/ `gallery`（图集）/ `illustration`（插画）/ `novel`（小说）/ `anime`（动漫）/ `jav`（JAV）/ `adult`（综合）/ `shortvideo`（短视频）/ `aiDrama`（AI短剧）/ `recording`（录播）/ `live`（直播）/ `asmr`（ASMR）/ `feed`（吃瓜图文）/ `other`（其他）；其中 `live`、`asmr`、`feed` 会触发专属界面交互 |
| `language` | 否 | 任意字符串（如 `zh` / `zh-Hans` / `zh-Hant` / `en` / `ja` / `ko` / `multi`）。客户端目前**无枚举限制**，缺省 `'multi'`，UI 当前不展示也不筛选该字段 |
| `color` | 否 | 主题强调色（十六进制） |
| `description` | 否 | 简短介绍 |
| `homepage` | 否 | 站点首页（公网 `https://`、443 端口、命中 `domains`）。**过盾 WebView 默认打开此地址**（为空则回退 `https://${domains[0]}`） |
| `domains` | 是 | **公网域名白名单**（至少一个；禁止 IP、`localhost`、`.local`、`.internal`、`.home.arpa`）。匹配规则为**父域后缀匹配**（见第 2.1 节） |
| `network` | 否 | `{ mode?: 'native' \| 'auto' \| 'browser', vpnHint?: boolean, headers?: Record<string, string> }`（客户端**不读取** `network.origin`，也**不读取**顶层 `media`） |
| `imageHeaders` | 否 | 图片请求默认附加请求头（如 `Referer`） |
| `imageDecrypt` | 否 | `{ type: 'xor' \| 'aes-cbc', keyBase64, ivBase64?, offset?, maxBytes? }`（必须使用 Base64 编码，`aes-cbc` 的 key 为 16/24/32 字节、iv 为 16 字节） |
| `account` | 否 | Cookie 登录：`{ type: 'cookies', loginUrl?, cookieUrl?, requiredCookies? }`；账号密码登录：`{ type: 'password', fields?: string[] }`。**注意**：客户端密码登录 UI 目前固定渲染用户名/密码两个输入框，并固定调用 `login({ username, password })`（忽略自定义 `fields` 对象数组） |
| `settings` | 否 | 插件设置项数组，支持 `type: 'select' \| 'switch' \| 'text'` |
| `defaultFeed` | 否 | 默认展示的 feed key |
| `feeds` | 否 | 列表入口定义 `[{ key, label, mediaType?, layout?, pagination?, detailLayout?, options? }]`（`layout` 支持 `'grid' \| 'list' \| 'timeline' \| 'shortVideo' \| 'masonry'`；`options` 支持 `dynamic: true` 与 `dependsOn: ['parentKey']`，**不支持 `type: 'text'`**） |
| `searchHint` | 否 | 搜索框提示语 |
| `searchFilters` | 否 | 搜索筛选项定义（同样仅支持离散 `options[]`、`dynamic: true` 与 `dependsOn: ['parentKey']`；**不支持 `type: 'text'` 或滑块输入**） |
| `layout` | 否 | 新版语义初始默认布局（`'grid' \| 'list' \| 'timeline' \| 'shortVideo' \| 'masonry'`，用户在客户端内仍可自由切换；建议同时保留 `browseLayout: 'grid' \| 'list'` 以兼容旧版客户端） |
| `pagination` | 否 | 分页模式（`'paged' \| 'infinite'`，缺省按 `layout` 自动推导：`grid`/`list` 默认 `paged`，`timeline`/`shortVideo`/`masonry` 默认 `infinite`） |
| `detailLayout` | 否 | 详情页模板（`'standard' \| 'post' \| 'gallery' \| 'article'`，缺省按 `layout` 推导；也可在单条 `WorkItem`/`WorkDetail` 上覆写以支持混排搜索精准路由；`article` 配合 `blocks[]` 渲染图文视频混排长文） |
| `browseLayout` | 否 | 旧版客户端兼容回退布局（`'grid'` 或 `'list'`） |
| `linkPatterns` | 否 | 链接直达正则数组 |
| `idPattern` | 否 | ID 直达正则 |

### 2.1 `PluginUrlGuard` 与 `domains` 白名单校验矩阵

域名匹配规则：`PluginUrlGuard.matchesDomain()` 将域名转小写并去除前导 `.` 后执行**父域后缀匹配**：`host === domain || host.endsWith('.' + domain)`（例如 `phncdn.com` 放行 `ei.phncdn.com`、`hv-h.phncdn.com`）。

各通道的实际校验规则如下：

| 通道 | 校验 `manifest.domains`？ | 校验 HTTPS / 443 / 禁 IP / SSRF？ | Cookie/UA 自动注入范围 |
| --- | --- | --- | --- |
| JS `this.http.*`（含每次重定向） | **是** | **是** | 仅命中 `manifest.domains` |
| 交互式过盾 / 登录 WebView | **是**（额外放行子 frame `challenges.cloudflare.com`） | **是** | WebView 自身持久化 |
| 封面图 / 章节图 / `resolveImage` / 离线漫画 | **否** | **是**（注意：封面图会自动将 `http://` 升级为 `https://`，章节图不会） | 仅命中 `manifest.domains` |
| `videos()` 播放地址、HLS 分片/Key、`fallbackHosts`、离线视频 | **否** | **是** | 仅命中 `manifest.domains` |
| `webVideo()` 的 `url` 与页内跳转 | **不查 `manifest.domains`**，改为校验其返回的 `navigationDomains` | **是** | WebView 自身持久化 |

> **重要**：由于图片与视频通道仍强制要求 **HTTPS + 标准 443 端口 + 非裸 IP 公网域名**，像 `ehentai` 的 H@H 非标端口节点或裸 IP 地址即使写入 `domains` 也会被 `PluginUrlGuard` 拦截。

## 3. 核心接口方法与宿主能力

插件运行在隔离的 **QuickJS** 沙箱中，**没有全局 `fetch`、`window`、`document`**（`URL` / `URLSearchParams` 由 `jmlis_runtime.js` 提供 polyfill）。

方法内通过 `this` 访问宿主注入的隔离上下文：
- `this.http.get/post/put/patch/delete/del/head/text/json/ensureOk`（`POST`/`PUT`/`PATCH`/`DELETE` 视为非幂等写操作，宿主不自动重试）
- `this.store.get/set/remove/flush`（普通键写入单插件 2 MiB 硬配额的 `kv.json`；以 `__auth_` 开头且匹配 `/^__auth_[A-Za-z0-9_-]{1,64}$/` 的键自动路由至加密 `PluginSecureStorage`，值上限 64 KiB，导出自动剥离、退出登录自动清空）
- `this.cookies.get/set/remove/clear`（仅限命中 `manifest.domains` 的域名）
- `this.settings`（当前用户保存的插件设置快照）
- `this.log(level, payload)`（自动脱敏日志）

通用全局辅助对象：
- `await Jmlis.html.parse(html)` → **异步返回 Promise**（必须 `await`），返回包裹后的 AST 节点，支持 `select` / `selectFirst` / `text` / `rawText` / `attr` / `innerHtml`（不支持 `+`、`~`、`:has()`、`:contains()`）。
- `Jmlis.html.paragraphs(doc, selector)` → 传入 `doc` 节点时同步返回段落数组，传入 HTML 字符串时返回 Promise（按 `<p>`、`<br>` 及 `<pre>` 换行切分）。
- `Jmlis.crypto` → **全部为异步方法（必须 `await`）**：`md5` / `sha256` / `hmacSha256` / `aesCbcDecrypt` / `aesCbcEncrypt` / `aesEcbDecrypt` / `xor` / `base64Encode` / `base64Decode`（AES/XOR 输入与输出均为 Base64 字符串）。
- `Jmlis.url.parse(raw, base?)` / `Jmlis.url.resolve(base, rel)` / `Jmlis.url.buildQuery(params)`（`parse` 仅接收 2 个参数）。
- `Jmlis.utils.collapseWhitespace` / `Jmlis.utils.parseCount` / `Jmlis.utils.lruMap` / `Jmlis.utils.mapLimit`。
- `Jmlis.error(code, message, extra?)`。

### 标准错误码
`CLOUDFLARE`、`CONFIRM_REQUIRED`、`LOGIN_REQUIRED`、`NOT_FOUND`、`BLOCKED`、`NETWORK`、`TIMEOUT`、`HTTP`、`PARSE`、`CONFIG`、`UNSUPPORTED`、`INTERNAL`

### 按类型需要实现的方法
- **通用**：`feed(feedKey, req)`、`search(req)`、`detail(workId)`；可选 `init()`、`onSettingsChanged()`、`filterOptions(req)`、`searchSuggestions(keyword)`、`related(workId, req)`、`comments(workId, req)`
- **漫画 (`comic`)**：`chapter(workId, chapterId)`、`resolveImage(req)`
- **小说 (`novel`)**：`textChapter(workId, chapterId)`
- **视频 (`video`)**：
  - `videos(workId, episodeId)`（带时效 token 的地址请每次现取，勿长期缓存；可标记 `preferred: true` 指定默认清晰度）
  - 可选扩展字段：
    - `fallbackHosts: string[]` — 备用公网域名数组（如 `['cdn2.example.com']`）。**请勿传对象映射**（如 `{ 'host': ['backup'] }`）。
    - `hls: { manifest, keys }` — 内存级 AES-128 HLS 密钥信封（`manifest` 须以 `#EXTM3U` 开头且 ≤ 4 MiB，`keys` 为 `{ [keyUri]: base64Key }` 且 ≤ 64 项、单项 ≤ 4 KiB；本地回环代理自动重写 `#EXT-X-KEY` 至 `/s/<token>/key?k=...` 并以 `no-store` 下发，会话销毁即清理，永不落盘）。
    - 纯音频格式：`format` 支持 `'mp3' | 'm4a' | 'wav' | 'flac' | 'ogg' | 'aac'`。
  - `webVideo(workId, episodeId)` — 返回 `{ url, navigationDomains? }`；无 `videos` 时直接网页播放，与 `videos` 共存时作为兜底。
  - **特殊分类专属交互**：
    - `category: 'live'`（直播）：详情主按钮显示「进入直播间」、隐藏下载；播放器进入直播模式（`● LIVE`、禁用进度条/快进/倍速、提供「刷新流」、不存进度）。
    - `category: 'asmr'`（音声）：详情主按钮显示「开始收听 / 继续收听」，章节标题显示「音轨 / 分集」。
- **混合源 (`mixed`)**：按 `mediaTypes` 同时实现对应方法，并建议：
  1. `minAppVersion` 设为 `'3.1.1'` 或更高版本；
  2. 为 `workId` 添加类型前缀（如 `comic:123`、`novel:123`、`video:123`），避免 ID 碰撞；
  3. 在 `WorkItem`、`WorkDetail`（及可选 `Chapter`）上返回 `mediaType: 'comic' | 'novel' | 'video'`（兼容旧字段 `mediaKind`）；
  4. `search(req)` 会收到可选的 `req.mediaType`；
  5. `description` 含换行或长度 ≥ 140 字符时自动渲染为可复制多段正文卡片（超 600 字符可展开/收起）。

### 可选扩展数据字段
- **列表卡片 `WorkItem`**：`coverAspect`（>1.15 自动横版布局）、`duration`、`views`、`likes`、`uploaded`、`subtitle`、`badge`、`tags`、`detailLayout`（Item 级详情模板覆写）、`author`（`{ name, handle?, avatar?, search? }`）、`content`（信息流正文）、`publishedAt`、`community`、`communitySearch`（点击圈子胶囊跳转筛选）、`media`（`[{ type: 'image' \| 'video', url?, preview?, aspect?, duration?, chapterId?, blurred? }]` 内联多图/视频混排附件）、`stats`（`{ views?, likes?, comments?, reposts?, bookmarks? }`）、`isLiked`、`isFavorited`、`topComment`（可选神评外露）、`locked`、`isLive`（直播间标识）
- **详情页 `WorkDetail`**：支持上述全部富字段，另含 `subtitle`、`coverAspect`、`uploader`、`category`、`views`、`uploaded`、`likes`、`authorSearch`（`{ keyword, filters? }`）、`seriesTitle`、`series`、`related`（为空时自动调用 `related()`）、`tags`（兼容分组 `[{ namespace, label, tags }]`、扁平 `[{ name, keyword }]` 与纯字符串数组，可携带 `filters` 且允许 `keyword: ''`）、`blocks`（`[{ type: 'text' \| 'image' \| 'video', text?, heading?, url?, preview?, aspect?, caption?, duration?, chapterId?, title? }]` 有序图文视频混排长文块，支持AES解密与灯箱连看）、`isLiked`、`isFavorited`、`favoriteFolderId`、`isSubscribed`、`isLive`
- **评论 `comments(workId, { page, cursor?, parentId? })`**：`{ items, page?, cursor?, total?, hasNext }`；支持 `author: { name, avatar? }`、`body`、`date`、`likes`、`replyCount`、`repliesAvailable`、`replies`
- **互动 `interaction(workId, { type, value, folder? })`**：支持 `'like' | 'favorite' | 'subscribe'`，返回 `{ ok?, liked?, favorited?, subscribed?, message? }`
- **搜索联想 `searchSuggestions(keyword)`**：`string[]` 或 `[{ text / keyword / name / label }]`（最多展示 12 项）
- **独立推荐 `related(workId, { page, cursor? })`**：返回 `WorkPage`

### 可选：原站账号、书架/收藏与互动接口
- `login({ username, password })` → 账号密码登录（凭据/token 请写入 `__auth_*` 加密键）
- `checkAccount()` → `{ loggedIn: boolean, username?: string }`
- `logout()` → 清理远端会话与 `__auth_*` 凭据（宿主退出时也会自动清空 Cookie 与全部 `__auth_*` 键）
- `favoriteFolders()` → `[{ id, name, count? }]`（或 `{ folders / items: [...] }`）
- `favorites({ folder?, page, cursor? })` → `{ items, page, totalPages?, hasNext, cursor? }`；未登录请抛出 `LOGIN_REQUIRED`
- `interaction(workId, { type, value, folder? })` → `{ ok?: boolean, favorited?: boolean, subscribed?: boolean, message?: string }`

## 4. 客户端行为与常见误区（硬约束）

1. **`Jmlis.html.parse()` 后 `<script>` 节点的 `.text()` / `.rawText()` 恒为空串**
   - 运行时的 `nodeText()` 会跳过 `script`、`style`、`noscript`、`template`、`svg`。
   - 提取内嵌 JSON / 变量时，请**直接对原始 HTML `res.body` 做正则匹配**，或读取 `node.__raw.c` 自行拼接文本子节点。
2. **`detail(workId)` 只会收到 1 个参数 `[workId]`**
   - Flutter 客户端不会传入第二个参数 `preview`（插件侧恒为 `undefined`）。
3. **`fallbackHosts` 必须是 `string[]`**
   - 不要传 `{ 'host': ['backup1', 'backup2'] }` 对象映射（客户端新版虽做了防御性兼容，但规范要求与老版本兼容性均为 `string[]`）。
4. **筛选器不支持 `type: 'text'`**
   - `feeds[].options` 与 `searchFilters` 仅渲染离散选项列表 `options[]`；若设为 `type: 'text'` 且无 `options`，客户端胶囊会置灰不可点击。
5. **账号密码登录固定传 `{ username, password }`**
   - `account.fields` 仅接受字符串数组（当前 UI 也固定展示用户名/密码两个框），`login(values)` 请兼容 `values.username`（例如 `values.email || values.username`）。
6. **`network.mode: 'browser'` 不会把 `this.http.*` 切到 WebView**
   - Flutter 客户端所有 `this.http.*` 请求一律走 Dart Dio；过盾流程是弹出可见交互式 WebView（打开 `manifest.homepage` 或 `https://${domains[0]}`），完成后把 Cookie 与 `navigator.userAgent` 同步回 `PluginHostBridge` 并自动注入。
   - **避免**在 `this.http.*` 中硬编码 `User-Agent` 或 `Cookie`，否则会覆盖/抑制同步来的过盾凭据。
   - 在内置浏览器登录模式（`BrowserSessionMode.login`）完成且页面域名命中 `domains` 时，客户端还会自动同步 `localStorage` 中的 `access_token` / `refresh_token` 到 `__auth_access_token` / `__auth_refresh_token`。
7. **严禁**在插件内编写绕过验证码、伪造验证凭证或硬编码个人 Cookie/Token 的代码。

## 5. 本地校验与联调命令

`tools/test_plugin.mjs` 已对齐 Flutter 宿主的 `PluginUrlGuard`、domain Cookie jar、9 个 `crypto` 原语、QuickJS 沙箱（无全局 `fetch`/`URL`）及返回值 Schema 校验；`tools/publish_plugins.mjs` 内置静态契约检查。

```bash
# 1. 校验全部插件和模板（不改写 index.json；默认打印契约警告，--strict 将警告升为失败）
node tools/publish_plugins.mjs --dry-run --check-templates
node tools/publish_plugins.mjs --dry-run --strict --plugin <pluginKey>

# 2. 重新生成 index.json（自动计算 sha256）
node tools/publish_plugins.mjs --check-templates

# 3. 确认 index.json 无漂移
node tools/publish_plugins.mjs --check

# 4. 使用真机等价模拟器联调单个插件或模板
node tools/test_plugin.mjs <pluginKey>
node tools/test_plugin.mjs templates/mixed_template.js
```

## 6. PR 提交检查清单

- [ ] 插件目录与 `key` 一致且符合命名规范
- [ ] `domains` 仅包含必需的公网域名，无 IP 或内网域名，且覆盖 `homepage`、`loginUrl` 与所有 `this.http.*` 请求目标
- [ ] 无硬编码 Cookie、Token、密钥或账号凭据；登录态 token 写入 `__auth_*`
- [ ] 已通过 `node tools/publish_plugins.mjs --dry-run --strict --plugin <pluginKey>`（无错误与契约警告）
- [ ] 已通过 `node tools/test_plugin.mjs <pluginKey>`（真机等价 Schema 与 URL 校验）
- [ ] 已运行 `node tools/publish_plugins.mjs --check-templates` 更新 `index.json`
- [ ] 仅涉及 `comic` / `novel` / `video` 三类内容源（或其 `mixed` 混合组合）
