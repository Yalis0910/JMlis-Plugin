# JMlis-Plugin

**JMlis** 官方/个人扩展插件仓库，提供漫画、小说与视频源插件，支持在客户端内一键订阅、SHA-256 校验安装与版本更新。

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
| **ACFAN** | `acfan` | 混合 (`mixed`：漫画 + 视频) | `native` | ACFAN 漫画、里番动漫与视频源，支持多标签筛选、全文搜索、漫画章节阅读、HLS 在线播放、相关推荐与评论 |
| **绅士漫画** | `wnacg` | 漫画 (`comic`) | `native` | 汉化漫画与图集，支持 18 分类、多话合集和自动切换线路 |
| **E-Hentai** | `ehentai` | 漫画 (`comic`) | `native`（可选 Cookie 登录） | 历史最悠久的画廊站，支持排行榜、分类/标签搜索、里站 ExHentai、原图解析、评论与收藏 |
| **禁忌书屋** | `cool18` | 小说 (`novel`) | `native`（可选 Cookie 登录） | 禁忌书屋小说版，支持精华、热门、动态分类、搜索、评论与正文阅读 |
| **爱丽丝书屋** | `alicesw` | 小说 (`novel`) | `native`（可选 Cookie 登录） | 爱丽丝书屋小说源，支持热门、更新、榜单、分类、搜索与正文阅读；免登录可读前 30 章，登录后解锁更多章节 |

## 插件开发与模板

欢迎其他作者按协议开发并提交插件！完整说明见 [`PLUGIN_DEV_GUIDE.md`](PLUGIN_DEV_GUIDE.md)。

仓库内置三套标准模板（均已接入 CI 沙箱校验）：

- 漫画源模板：[`templates/comic_template.js`](templates/comic_template.js)
- 小说源模板：[`templates/novel_template.js`](templates/novel_template.js)
- 视频源模板：[`templates/video_template.js`](templates/video_template.js)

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
