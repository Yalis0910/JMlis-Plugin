# JMlis-Plugin

**JMlis** 官方/个人扩展插件仓库，提供漫画、小说、视频及混合源插件，支持在客户端内一键订阅、SHA-256 校验安装与版本更新。

## 订阅地址

在 JMlis 客户端 **扩展源 → 添加仓库** 中填入以下任一地址：

- `Yalis0910/JMlis-Plugin`
- `https://github.com/Yalis0910/JMlis-Plugin`
- `https://raw.githubusercontent.com/Yalis0910/JMlis-Plugin/main/index.json`

> 若网络访问 GitHub Raw 较慢，可在客户端插件管理设置中配置 HTTPS 镜像前缀。

## 特性支持概览

- **全品类内容源**：覆盖同人/画廊/插画/图集（`comic`）、中英文小说（`novel`）、动漫/JAV/综合成人/短视频/AI 短剧/录播/直播/ASMR（`video`），以及吃瓜图文与社交混排（`mixed`）。
- **过盾与域名安全**：Cloudflare/WAF 受保护站点采用 `browser` 模式（可见交互式 WebView 过盾后同步 Cookie/UA）；所有插件请求严格受限于各自 `domains` 公网白名单。
- **客户端深度联动**：
  - **级联动态筛选**：支持 `dependsOn` 依赖声明与 `req.values` 传参，父级切换自动重置并重拉子级候选；
  - **视频增强播放**：支持内存级 AES-128 HLS 密钥信封（`hls: { manifest, keys }`，不落盘）、`fallbackHosts` 备用线路切换，以及 `videos()` 不可用时自动/手动回退 `webVideo()` 网页播放；
  - **直播与 ASMR 适配**：`live` 自动启用 `● LIVE` 直播模式（隐藏下载/进度/倍速、支持刷新流）；`asmr` 与纯音频流（`mp3`/`m4a`/`wav`/`flac`/`ogg`/`aac`）自动展示模糊封面音频界面与「音轨 / 分集」目录；
  - **图文与混排体验**：多段/长文 `description` 自动渲染为可复制正文卡片（超长可折叠），混排章节自动汇总类型数量并区分图标；
  - **插件中心检索**：客户端支持中文分类徽标、关键词搜索与分类筛选条，便于管理大量已安装插件。

## 当前已收录插件（共 73 个）

### 混合源 (`mixed`)（7）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **ACFAN** | `acfan` | `mixed` (comic+video) | `native` | — | ACFAN 漫画、里番动漫、视频与社区动态（吃瓜图文/视频）混合源，支持多标签、动态话题与热门UP主筛选、点击作者查看主页动态、全文搜索、漫画阅读、HLS 播放、推荐与评论 |
| **51吃瓜网** | `feed51cg` | `mixed` (comic+video) | `native` | — | 吃瓜图文，支持分类、标签、搜索与视频 |
| **黑料网** | `feedheiliao` | `mixed` (comic+video) | `native` | — | 吃瓜图文，支持分类、标签、搜索与视频 |
| **每日大赛** | `feedmrds` | `mixed` (comic+video) | `browser`（需过盾） | — | 吃瓜图文，支持分类、标签、搜索、视频与评论 |
| **myfans.jp** | `myfans` | `mixed` (comic+video) | `native` | — | myfans.jp 创作者精选、排行榜与搜索，支持公开图片、视频及视频预览播放 |
| **红迪** | `reddit` | `mixed` (comic+video) | `native` | `cookies` | Reddit 推荐、热门、搜索与帖子浏览，支持图文、视频与 RedGifs 嵌入播放（需登录） |
| **推特（X）** | `twitter` | `mixed` (comic+video) | `native` | `cookies` | 推特（X）推荐、图集、视频集与搜索，支持图文、视频、评论及点赞/收藏互动（需登录） |

### 漫画 / 同人 / 插画 / 图集 (`comic`)（13）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **CosplayTele** | `cosplaytele` | `comic` | `native` | — | Cosplay 写真图集，支持热门、角色搜索与整套阅读 |
| **Danbooru** | `danbooru` | `comic` | `native` | — | 二次元图片图集，保留站内安全、擦边与 R18 分级 |
| **E-Hentai** | `ehentai` | `comic` | `native` | `cookies` | 历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai，支持排行榜、标签搜索、原图解析、评论与收藏 |
| **Gelbooru** | `gelbooru` | `comic` | `native` | — | 成人美图画廊，支持评分排序、搜索与原图 |
| **nhentai** | `nhentai` | `comic` | `native` | — | 海量同人志，官方 API，支持标签语法与语言过滤 |
| **NudeCosplay** | `nudecosplay` | `comic` | `native` | — | Cosplay 写真图集，支持总热门、月热门与周热门 |
| **哔咔漫画** | `pica` | `comic` | `native` | `password` | 分区丰富的老牌漫画社区，支持多话连载（需要账号） |
| **PixiBB** | `pixibb` | `comic` | `native` | — | Cosplay 与写真图集，支持推荐、分类与搜索 |
| **Pixiv** | `pixiv` | `comic` | `native` | `cookies` | 插画与漫画社区，支持个性化推荐、排行、搜索和多页原图阅读 |
| **PornPics** | `pornpics` | `comic` | `native` | — | 国际写真图集，支持评分榜、热门、搜索与整套原图阅读 |
| **绅士漫画** | `wnacg` | `comic` | `native` | `cookies` | 汉化漫画与图集，支持 18 分类、多话合集、自动切换线路与原站书架收藏 |
| **秀人网** | `xiuren` | `comic` | `native` | — | 工作室写真图集，支持热门、模特搜索与整套阅读 |
| **yande.re** | `yandere` | `comic` | `native` | — | 成人插画图库，支持评分排序、搜索与原图 |

### 小说 (`novel`)（8）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **爱丽丝书屋** | `alicesw` | `novel` | `native` | `cookies` | 爱丽丝书屋小说源，支持热门、更新、榜单、分类、搜索、正文阅读与原站书架收藏同步 |
| **色文网** | `book18` | `novel` | `native` | — | 中文长篇与短篇小说，支持推荐、搜索、目录和正文阅读 |
| **CA情色小说** | `canovel` | `novel` | `native` | — | 中文短篇与分篇小说，支持搜索和正文阅读 |
| **禁忌书屋** | `cool18` | `novel` | `native` | `cookies` | 禁忌书屋小说版，支持精华、热门、分类、搜索与正文阅读 |
| **Literotica** | `literotica` | `novel` | `browser`（需过盾） | — | 英文小说与系列故事，支持排行、分类、搜索、评论、相关推荐与完整正文分页 |
| **Lush Stories** | `lushstories` | `novel` | `native` | — | 英文小说社区，支持推荐、最新、分类、搜索与正文阅读 |
| **StoriesOnline** | `storiesonline` | `novel` | `native` | `cookies` | 英文长短篇与连载小说，支持推荐、排行、分类、搜索与章节目录；部分正文需要登录 |
| **69成人小说网** | `story69` | `novel` | `native` | — | 中文短篇小说，支持最新与分类阅读；站点无有效搜索 |

### 动漫视频 (`video` / `anime`)（5）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **Hanime.tv** | `hanime` | `video` | `native` | — | 里番目录、排行与搜索；支持应用内多清晰度播放 |
| **Hanime1** | `hanime1` | `video` | `browser`（需过盾） | `cookies` | 里番、泡面番与 3D 动画，支持多清晰度在线播放、评论、相关推荐、订阅内容、喜欢/稍后观看与播放清单（需过盾） |
| **HentaiHaven** | `hentaihaven` | `video` | `browser`（需过盾） | — | 里番热门、搜索与 HLS 播放 |
| **Iwara** | `iwara` | `video` | `browser`（需过盾） | — | 动画与创作视频，支持热门、搜索、评论与多清晰度播放 |
| **Rule34Video** | `rule34video` | `video` | `native` | — | 同人动画与游戏角色短片，支持评分榜、搜索和多清晰度 MP4 |

### JAV (`video` / `jav`)（4）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **123AV** | `av123` | `video` | `browser`（需过盾） | — | JAV 视频，支持推荐、热门、分类范围筛选、搜索与 HLS 播放（需过盾） |
| **JableTV** | `jable` | `video` | `browser`（需过盾） | — | JAV 视频，支持热门榜单、分类筛选、搜索、相关推荐与 HLS 播放（需过盾） |
| **MissAV** | `missav` | `video` | `browser`（需过盾） | `cookies` | 真人成人视频，支持多清晰度 HLS 播放、分类筛选、相关推荐与原站收藏（需过盾） |
| **SupJav** | `supjav` | `video` | `browser`（需过盾） | — | JAV 视频，支持热门、中文字幕、无码分类、搜索与多线路 HLS 播放（需过盾） |

### 综合成人视频 (`video` / `adult`)（10）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **Eporner** | `eporner` | `video` | `native` | — | 成人视频目录、搜索与多清晰度 MP4 |
| **iXXX** | `ixxx` | `video` | `browser`（需过盾） | — | 综合成人视频搜索，常见来源优先原生播放，其他来源使用网页播放 |
| **91视频** | `porn91` | `video` | `browser`（需过盾） | — | 成人视频社区，支持推荐、分类、搜索、评论和原画播放 |
| **Pornhub** | `pornhub` | `video` | `native` | — | 综合成人视频，支持推荐、分类、搜索、评论和多清晰度播放 |
| **肉视频** | `rouvideo` | `video` | `native` | — | 成人视频库，支持分类、搜索与网页播放 |
| **SpankBang** | `spankbang` | `video` | `browser`（需过盾） | — | 综合成人视频，支持推荐、标签分类、搜索、评论与多清晰度 MP4 |
| **Thumbzilla** | `thumbzilla` | `video` | `native` | — | 成人视频，支持热门、搜索和多清晰度 MP4 播放 |
| **TubeSafari** | `tubesafari` | `video` | `native` | — | 综合成人视频搜索，常见来源优先原生播放，其他来源使用网页播放 |
| **xHamster** | `xhamster` | `video` | `native` | — | 综合成人视频，支持推荐、最新、搜索与播放（原生/网页播放兜底） |
| **XVideos** | `xvideos` | `video` | `native` | — | 综合成人视频，支持排行、标签分类、搜索、评论和高清播放 |

### 短视频 (`video` / `shortvideo`)（8）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **Fansly** | `fansly` | `video` | `native` | `cookies` | 匿名可看公开短视频；敏感内容需登录，支持标签搜索、联想、评论与 MP4 播放 |
| **Fyptt** | `fyptt` | `video` | `native` | — | 竖屏短视频，支持连续播放和搜索 |
| **PopkonTV 短视频** | `popkontv_shortvideo` | `video` | `native` | — | 韩国主播短视频，支持推荐、分页、评论与 MP4 播放 |
| **RedGifs** | `redgifs` | `video` | `native` | — | 短视频热门、搜索与 MP4 播放 |
| **Pornhub Shorties** | `shorties` | `video` | `native` | — | 竖屏短视频推荐，上下滑动连续播放 |
| **SOOP 短视频** | `soop_shortvideo` | `video` | `native` | — | 韩国性感舞蹈与比基尼短视频，按原站标签筛选，支持搜索、评论与 HLS 播放 |
| **SWAG 短视频** | `swag_shortvideo` | `video` | `native` | — | 台湾与日本成人短视频，支持推荐流与 AES-128 HLS 原生播放 |
| **Tik.porn** | `tikporn` | `video` | `browser`（需过盾） | — | 竖屏短视频推荐，支持连续播放和搜索 |

### AI 短剧 (`video` / `aiDrama`)（4）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **91短剧** | `drama91` | `video` | `native` | — | AI短剧、漫剧与视频，支持推荐、分类、搜索和分集播放 |
| **黄豆短剧** | `huangdou` | `video` | `native` | — | AI短剧与漫剧，支持分类、排行、搜索和分集播放 |
| **黄果短剧** | `huangguo` | `video` | `native` | — | AI短剧与漫剧，支持分类、排行、搜索和分集播放 |
| **肉视频短剧** | `rouvideo-drama` | `video` | `native` | — | AI短剧，支持推荐、搜索和分集网页播放 |

### 录播 (`video` / `recording`)（4）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **CamwhoresBay 亚洲录播** | `camwhoresbay_recording` | `video` | `native` | — | 韩国、日本与中国主播录播，支持搜索和 MP4 播放 |
| **KoreanBJ.club 录播** | `koreanbj_recording` | `video` | `browser`（需过盾） | — | 韩国主播录播，支持热门、分页、搜索与原生播放 |
| **PopkonTV 录播** | `popkontv_recording` | `video` | `native` | — | 韩国主播录播，支持推荐、分页与 MP4 播放 |
| **SOOP 录播** | `soop_recording` | `video` | `native` | — | 韩国性感舞蹈与比基尼录播，按原站标签筛选 |

### 直播 (`video` / `live`)（5）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **CAM4** | `cam4` | `video` | `native` | — | 公开直播间 |
| **SinParty** | `sinparty` | `video` | `native` | — | 自营公开直播间 |
| **SOOP** | `soop` | `video` | `native` | — | 韩国性感舞蹈与比基尼直播，按原站标签筛选 |
| **Stripchat 亚洲直播** | `stripchat_asia` | `video` | `browser`（需过盾） | — | 中国与亚洲公开直播间 |
| **XloveCam** | `xlovecam` | `video` | `native` | — | 公开直播间 |

### ASMR 音声/视频 (`video` / `asmr`)（5）

| 名称 | Key | 类型 | 网络模式 | 账号 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **ASMRHoney** | `asmrhoney` | `video` | `native` | — | 中文与多语 ASMR 音视频，支持创作者和标签筛选 |
| **EroASMR** | `eroasmr` | `video` | `native` | — | 真人 ASMR 视频，支持浏览和搜索 |
| **Hentai ASMR** | `hentaiasmr` | `video` | `native` | — | 中文配音与汉化同人音声，支持多轨音频播放 |
| **JASMR** | `jasmr` | `video` | `native` | — | 日语同人音声与视频，外挂字幕暂不可用 |
| **Literotica Audio** | `literotica_audio` | `video` | `browser`（需过盾） | — | 英语原创音声与有声故事，支持排行和搜索 |

## 插件开发与模板

欢迎其他作者按协议开发并提交插件！完整说明见 [`PLUGIN_DEV_GUIDE.md`](PLUGIN_DEV_GUIDE.md)。

仓库内置四套标准模板（均已接入 CI 沙箱校验）：

- 漫画源模板：[`templates/comic_template.js`](templates/comic_template.js)
- 小说源模板：[`templates/novel_template.js`](templates/novel_template.js)
- 视频源模板：[`templates/video_template.js`](templates/video_template.js)
- 混合源模板：[`templates/mixed_template.js`](templates/mixed_template.js)

### 混合插件（`type: 'mixed'`）

同一站点同时提供多种内容（如漫画 + 视频）时按混合插件提交，可直接从混合源模板起步：

- Manifest 声明 `type: 'mixed'` 和 `mediaTypes`（如 `['comic', 'video']`），并将 `minAppVersion` 设为 `3.1.1` 或更高；`mediaTypes` 中声明的每个类型都必须实现对应方法（`comic` → `chapter`、`novel` → `textChapter`、`video` → `videos` 或 `webVideo`），否则校验失败。
- `feeds[]` 逐项声明 `mediaType` 与 `layout`，客户端按类型展示入口；`tools/test_plugin.mjs` 会额外遍历这些 feed，对每种类型分别做冒烟测试。
- `feed` / `search` 返回的作品和 `detail` 返回的详情应带 `mediaType`（混排章节的 `Chapter` 也可带）；`workId` 建议加类型前缀（`comic:123` / `novel:123` / `video:123`），避免不同板块 ID 冲突导致收藏、阅读进度或离线目录互相覆盖。
- `search(req)` 可能收到可选的 `req.mediaType` 用于按类型过滤；实际示例见仓库中的 [`plugins/acfan/main.js`](plugins/acfan/main.js)，完整字段约定见开发指南第 2、3 节。

### 常用命令

```bash
# 离线校验所有插件与模板
node tools/publish_plugins.mjs --dry-run --check-templates

# 校验并重新生成 index.json
node tools/publish_plugins.mjs --check-templates

# 检查 index.json 是否为最新
node tools/publish_plugins.mjs --check

# 命令行真网联调单个插件
node tools/test_plugin.mjs <pluginKey>
```

## 安全说明

- 所有插件均运行在 JMlis 隔离的 QuickJS 沙箱中，仅能访问自身 `domains` 白名单中的公网域名。
- 本仓库与 PR 校验严格禁止硬编码 Cookie、Token、密码等任何个人凭据。
