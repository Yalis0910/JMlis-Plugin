# JMlis-Plugin

**JMlis** 官方/个人扩展插件仓库，提供漫画、小说、视频及混合源插件，支持在客户端内一键订阅、SHA-256 校验安装与版本更新。

## 订阅地址

在 JMlis 客户端 **扩展源 → 添加仓库** 中填入以下任一地址：

- `Yalis0910/JMlis-Plugin`
- `https://github.com/Yalis0910/JMlis-Plugin`
- `https://raw.githubusercontent.com/Yalis0910/JMlis-Plugin/main/index.json`

> 若网络访问 GitHub Raw 较慢，可在客户端插件管理设置中配置 HTTPS 镜像前缀。

## 当前已收录插件

| 名称 | Key | 类型 | 网络模式 | 说明 |
| --- | --- | --- | --- | --- |
| **Hanime1** | `hanime1` | 视频 (`video`) | `browser`（需过盾） | 里番、泡面番与 3D 动画，支持多清晰度在线播放 |
| **ACFAN** | `acfan` | 混合 (`mixed`：漫画 + 视频) | `native` | ACFAN 漫画、里番动漫、视频与社区动态（吃瓜图文/视频）混合源，支持多标签、动态话题与热门UP主筛选、作者主页动态、全文搜索、漫画阅读、HLS 播放、推荐与评论 |
| **绅士漫画** | `wnacg` | 漫画 (`comic`) | `native` | 汉化漫画与图集，支持 18 分类、多话合集和自动切换线路 |
| **E-Hentai** | `ehentai` | 漫画 (`comic`) | `native`（可选 Cookie 登录） | 历史最悠久的画廊站，支持排行榜、分类/标签搜索、里站 ExHentai、原图解析、评论与收藏 |
| **禁忌书屋** | `cool18` | 小说 (`novel`) | `native`（可选 Cookie 登录） | 禁忌书屋小说版，支持精华、热门、动态分类、搜索、评论与正文阅读 |
| **爱丽丝书屋** | `alicesw` | 小说 (`novel`) | `native`（可选 Cookie 登录） | 爱丽丝书屋小说源，支持热门、更新、榜单、分类、搜索与正文阅读；免登录可读前 30 章，登录后解锁更多章节 |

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
