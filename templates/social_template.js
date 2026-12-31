/**
 * JMlis Social Timeline / Mixed Community Plugin Template (apiVersion: 1)
 * Demonstrates `layout: 'timeline'`, `pagination: 'infinite'`, `detailLayout: 'post'` (or `'article'` with `blocks[]`),
 * inline mixed photo/video `media[]`, `author`, `communitySearch`, `topComment`,
 * `interaction(type: 'like' | 'favorite')`, and cursor-paginated `comments()`.
 */
(() => {
  'use strict';

  const BASE = 'https://social.example.com';

  Jmlis.register({
    apiVersion: 1,
    key: 'example_social',
    name: '示例社交图文源',
    version: '1.0.0',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'feed',
    language: 'zh',
    color: '#1D9BF0',
    description: '社交图文/视频混排信息流与社区话题示例模板',
    homepage: `${BASE}/`,
    domains: ['social.example.com'],
    network: { mode: 'native', vpnHint: false },
    imageHeaders: { Referer: `${BASE}/` },
    layout: 'timeline',
    pagination: 'infinite',
    detailLayout: 'post',
    browseLayout: 'grid',
    defaultFeed: 'recommend',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'timeline', pagination: 'infinite' },
      { key: 'photos', label: '图集', mediaType: 'comic', layout: 'masonry', pagination: 'infinite' },
      { key: 'videos', label: '视频', mediaType: 'video', layout: 'shortVideo', pagination: 'infinite' },
    ],
    searchHint: '搜索帖子、作者或话题',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'hot',
        options: [
          { value: 'hot', label: '热门' },
          { value: 'latest', label: '最新' },
        ],
      },
    ],

    async feed(feedKey, req = {}) {
      const page = Number(req.page) || 1;
      const res = await this.http.json(`${BASE}/api/feed`, {
        params: { tab: feedKey, page, cursor: req.cursor || '' },
      });
      const rows = Array.isArray(res && res.items) ? res.items : [];
      return {
        items: rows.map((row) => ({
          id: `post:${row.id}`,
          mediaType: row.hasVideo ? 'video' : 'comic',
          detailLayout: 'post',
          title: String(row.title || row.authorName || ''),
          content: String(row.body || ''),
          publishedAt: String(row.createdAt || ''),
          author: {
            name: String(row.authorName || ''),
            handle: row.handle ? `@${row.handle}` : '',
            avatar: String(row.avatar || ''),
            search: row.handle ? { keyword: `@${row.handle}` } : undefined,
          },
          community: String(row.topic || ''),
          communitySearch: row.topicId ? { keyword: '', filters: { topicId: String(row.topicId) } } : undefined,
          cover: String(row.cover || ''),
          media: Array.isArray(row.media) ? row.media : [],
          stats: {
            likes: row.likes || 0,
            comments: row.comments || 0,
          },
          isLiked: Boolean(row.liked),
          isFavorited: Boolean(row.favorited),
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
      const res = await this.http.json(`${BASE}/api/post/${encodeURIComponent(workId)}`);
      return {
        id: String(workId),
        mediaType: res && res.hasVideo ? 'video' : 'comic',
        detailLayout: 'post',
        title: String((res && res.title) || workId),
        content: String((res && res.body) || ''),
        description: String((res && res.body) || ''),
        publishedAt: String((res && res.createdAt) || ''),
        media: Array.isArray(res && res.media) ? res.media : [],
        chapters: [{ id: 'v:0', title: '视频', mediaType: 'video' }],
      };
    },

    async chapter(workId) {
      const res = await this.http.json(`${BASE}/api/post/${encodeURIComponent(workId)}`);
      const imgs = Array.isArray(res && res.images) ? res.images : [];
      return { pages: imgs.map((url) => ({ url: String(url) })) };
    },

    async videos(workId, episodeId) {
      const res = await this.http.json(`${BASE}/api/post/${encodeURIComponent(workId)}/video`, {
        params: { ep: episodeId },
      });
      return [
        {
          quality: '720p',
          label: '720P',
          url: String((res && res.mp4Url) || `${BASE}/media/demo.mp4`),
          format: 'mp4',
          preferred: true,
        },
      ];
    },

    async comments(workId, req = {}) {
      const page = Number(req.page) || 1;
      const res = await this.http.json(`${BASE}/api/post/${encodeURIComponent(workId)}/comments`, {
        params: { page, cursor: req.cursor || '' },
      });
      return {
        items: Array.isArray(res && res.items) ? res.items : [],
        page,
        cursor: res && res.nextCursor ? String(res.nextCursor) : undefined,
        hasNext: Boolean(res && res.hasNext),
      };
    },

    async interaction(workId, req = {}) {
      const type = String(req.type || 'like');
      const value = Boolean(req.value);
      await this.http.post(`${BASE}/api/post/${encodeURIComponent(workId)}/${encodeURIComponent(type)}`, {
        body: { value },
      });
      return {
        ok: true,
        liked: type === 'like' ? value : undefined,
        favorited: type === 'favorite' ? value : undefined,
      };
    },
  });
})();
