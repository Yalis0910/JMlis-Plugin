/*
 * JMlis 混合源插件模板 (apiVersion: 1, type: 'mixed')
 *
 * 适用于同一站点同时提供漫画 / 小说 / 视频，且共享登录态、Cookie 或 Cloudflare 验证的场景。
 * 重要规范：
 *   1. 使用 type: 'mixed' 的插件须将 minAppVersion 设为 >= '3.1.1'
 *   2. 不同类型作品的 workId 请务必加上类型前缀（如 comic:123 / novel:123 / video:123），
 *      防止客户端按 (pluginKey, workId) 存取收藏、进度、离线目录时发生 ID 碰撞。
 */
Jmlis.register({
  apiVersion: 1,
  key: 'demo_mixed',
  name: '综合源示例',
  version: '1.0.0',
  minAppVersion: '3.1.1',
  type: 'mixed',
  mediaTypes: ['comic', 'novel', 'video'],
  category: 'other',
  language: 'zh',
  color: '#2F585C',
  description: '混合源插件模板：同时包含漫画、小说与视频',
  homepage: 'https://example.com',
  domains: ['example.com'],
  network: { mode: 'native', vpnHint: false },
  defaultFeed: 'all',
  feeds: [
    { key: 'all', label: '综合', layout: 'grid' },
    { key: 'comic', label: '漫画', mediaType: 'comic', layout: 'grid' },
    { key: 'novel', label: '小说', mediaType: 'novel', layout: 'list' },
    { key: 'video', label: '视频', mediaType: 'video', layout: 'grid' }
  ],
  searchHint: '搜索漫画、小说或视频',
  browseLayout: 'grid',

  async feed(feedKey, req) {
    const page = (req && req.page) || 1;
    const allItems = [
      { id: 'comic:1', title: '示例漫画作品', mediaType: 'comic', cover: 'https://example.com/c1.jpg', pages: 24 },
      { id: 'novel:1', title: '示例小说作品', mediaType: 'novel', authors: ['作者A'], subtitle: '小说简介示例' },
      { id: 'video:1', title: '示例视频作品', mediaType: 'video', cover: 'https://example.com/v1.jpg', coverAspect: 1.77, duration: '12:34' }
    ];
    const items = feedKey === 'all'
      ? allItems
      : allItems.filter((it) => it.mediaType === feedKey);
    return { items, page, hasNext: false };
  },

  async search(req) {
    const keyword = String((req && req.keyword) || '').trim();
    const mediaType = String((req && req.mediaType) || '').trim().toLowerCase();
    const page = (req && req.page) || 1;
    const data = await this.feed(mediaType || 'all', { page });
    const items = keyword
      ? data.items.filter((it) => it.title.includes(keyword))
      : data.items;
    return { items, page, hasNext: false };
  },

  async detail(workId) {
    const id = String(workId || '');
    const prefix = id.includes(':') ? id.split(':')[0] : 'comic';
    if (prefix === 'novel') {
      return {
        id,
        mediaType: 'novel',
        title: '示例小说作品',
        authors: ['作者A'],
        description: '小说详情说明',
        chapters: [{ id: `${id}:ch1`, title: '第一章' }]
      };
    }
    if (prefix === 'video') {
      return {
        id,
        mediaType: 'video',
        title: '示例视频作品',
        cover: 'https://example.com/v1.jpg',
        coverAspect: 1.77,
        description: '视频详情说明',
        chapters: [{ id: `${id}:ep1`, title: '正片' }]
      };
    }
    return {
      id,
      mediaType: 'comic',
      title: '示例漫画作品',
      cover: 'https://example.com/c1.jpg',
      description: '漫画详情说明',
      chapters: [{ id: `${id}:ch1`, title: '第 1 话' }]
    };
  },

  async chapter(workId, chapterId) {
    return {
      pages: [
        { url: `https://example.com/${encodeURIComponent(workId)}/${encodeURIComponent(chapterId)}/1.jpg` }
      ]
    };
  },

  async textChapter(workId, chapterId) {
    return {
      title: '第一章',
      paragraphs: ['这是小说正文第一段。', '这是小说正文第二段。']
    };
  },

  async videos(workId, chapterId) {
    return [
      {
        quality: '720',
        label: '720P',
        url: `https://example.com/${encodeURIComponent(workId)}/${encodeURIComponent(chapterId)}.mp4`,
        format: 'mp4',
        preferred: true
      }
    ];
  }
});
