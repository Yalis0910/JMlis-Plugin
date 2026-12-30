/**
 * JMlis Vertical Short-Video Plugin Template (apiVersion: 1)
 * Demonstrates `layout: 'shortVideo'`, `pagination: 'infinite'`,
 * `coverAspect: 9 / 16`, author/stats metadata, and fresh `videos()` resolution.
 */
(() => {
  'use strict';

  const BASE = 'https://short.example.com';

  Jmlis.register({
    apiVersion: 1,
    key: 'example_shortvideo',
    name: '示例短视频源',
    version: '1.0.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'multi',
    color: '#FF427B',
    description: '竖屏短视频上下滑动沉浸流示例模板',
    homepage: `${BASE}/`,
    domains: ['short.example.com'],
    network: { mode: 'native', vpnHint: false },
    imageHeaders: { Referer: `${BASE}/` },
    layout: 'shortVideo',
    pagination: 'infinite',
    browseLayout: 'grid',
    defaultFeed: 'recommend',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'shortVideo', pagination: 'infinite' },
    ],
    searchHint: '搜索短视频或标签',

    async feed(feedKey, req = {}) {
      const page = Number(req.page) || 1;
      const res = await this.http.json(`${BASE}/api/short`, {
        params: { tab: feedKey, page, cursor: req.cursor || '' },
      });
      const rows = Array.isArray(res && res.items) ? res.items : [];
      return {
        items: rows.map((row) => ({
          id: String(row.id),
          title: String(row.title || row.id),
          cover: String(row.poster || ''),
          coverAspect: 9 / 16,
          duration: row.duration ? String(row.duration) : undefined,
          mediaType: 'video',
          author: row.authorName ? { name: String(row.authorName), avatar: String(row.avatar || '') } : undefined,
          stats: {
            views: Number(row.views) || undefined,
            likes: Number(row.likes) || undefined,
          },
        })),
        page,
        cursor: res && res.nextCursor ? String(res.nextCursor) : undefined,
        hasNext: Boolean(res && res.hasNext),
      };
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      return this.feed('recommend', { page: req.page || 1, cursor: req.cursor });
    },

    async detail(workId) {
      const res = await this.http.json(`${BASE}/api/short/${encodeURIComponent(workId)}`);
      return {
        id: String(workId),
        title: String((res && res.title) || workId),
        cover: String((res && res.poster) || ''),
        coverAspect: 9 / 16,
        mediaType: 'video',
        singleChapterId: String(workId),
      };
    },

    async videos(workId) {
      const res = await this.http.json(`${BASE}/api/short/${encodeURIComponent(workId)}/play`);
      return [
        {
          quality: 'hd',
          label: 'HD',
          url: String((res && res.mp4Url) || `${BASE}/media/demo.mp4`),
          format: 'mp4',
          preferred: true,
        },
      ];
    },
  });
})();
