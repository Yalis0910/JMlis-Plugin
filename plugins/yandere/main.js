(() => {
  'use strict';

  const BASE = 'https://yande.re';

  function validId(v) {
    const id = String(v == null ? '' : v).trim();
    if (!/^\d{1,12}$/.test(id)) throw Jmlis.error('NOT_FOUND', '图片编号无效');
    return id;
  }

  function plainCommentText(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function safeImageUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const u = Jmlis.url.parse(value.trim());
    if (!u) return '';
    if (u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    if (u.port && u.port !== '443') return '';
    const host = String(u.hostname || '').toLowerCase();
    if (!host) return '';
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return '';
    if (host.indexOf(':') >= 0 || /^\[.*\]$/.test(host)) return '';
    return u.href;
  }

  const ratingValues = [
    { value: '', label: '全部' },
    { value: 'safe', label: 'Safe' },
    { value: 'questionable', label: 'Questionable' },
    { value: 'explicit', label: 'Explicit' },
  ];

  const sortValues = [
    { value: '', label: '默认' },
    { value: 'score', label: '评分' },
    { value: 'date', label: '最新' },
    { value: 'vote', label: '投票' },
    { value: 'random', label: '随机' },
  ];

  Jmlis.register({
    apiVersion: 1,
    key: 'yandere',
    name: 'yande.re',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'illustration',
    language: 'en',
    color: '#6b7ea8',
    description: '成人插画图库，支持评分排序、搜索与原图',
    homepage: BASE + '/',
    domains: ['yande.re'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: BASE + '/' },
    linkPatterns: ['yande\\.re/post/show/(\\d+)'],
    idPattern: '^\\d{1,12}$',
    defaultFeed: 'popular',
    layout: 'masonry',
    pagination: 'infinite',
    detailLayout: 'gallery',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'popular',
        label: '热门',
        layout: 'masonry',
        pagination: 'infinite',
        detailLayout: 'gallery',
        options: [
          { key: 'rating', label: '站点分级', default: 'safe', options: ratingValues },
          {
            key: 'sort',
            label: '排序',
            default: 'score',
            options: [
              { value: 'score', label: '评分' },
              { value: 'date', label: '最新' },
              { value: 'vote', label: '投票' },
              { value: 'random', label: '随机' },
            ],
          },
        ],
      },
      {
        key: 'latest',
        label: '最新',
        layout: 'masonry',
        pagination: 'infinite',
        detailLayout: 'gallery',
        options: [
          { key: 'rating', label: '站点分级', default: 'safe', options: ratingValues },
        ],
      },
    ],
    searchFilters: [
      { key: 'rating', label: '站点分级', default: '', options: ratingValues },
      { key: 'sort', label: '排序', default: '', options: sortValues },
    ],

    async api(params) {
      const r = await this.http.get(BASE + '/post.json', {
        params,
        headers: { Referer: BASE + '/' },
      });
      if (!r || typeof r.status !== 'number') {
        throw Jmlis.error('NETWORK', 'Empty HTTP response');
      }
      if (r.status < 200 || r.status >= 300) {
        throw Jmlis.error('HTTP', 'yande.re 请求失败', { statusCode: r.status });
      }
      try {
        const d = JSON.parse(String(r.body || ''));
        if (!Array.isArray(d)) throw new Error('not array');
        return d;
      } catch (_) {
        throw Jmlis.error('PARSE', 'yande.re 返回的数据无效');
      }
    },

    item(p) {
      const id = validId(p && p.id);
      const cover = safeImageUrl(p && (p.preview_url || p.sample_url));
      const original = safeImageUrl(p && (p.file_url || p.jpeg_url));
      if (!cover || !original) return null;
      const tags = String(p.tags || '').split(/\s+/).filter(Boolean);
      const authorName = String(p.author || '').trim();
      const authorSearch = authorName ? { keyword: 'user:' + authorName } : undefined;
      const scoreVal = Number(p.score);
      const hasScore = Number.isFinite(scoreVal);
      const uploaded = typeof p.created_at === 'number' && p.created_at > 0
        ? new Date(p.created_at * 1000).toISOString()
        : String(p.created_at || '');
      return {
        id,
        title: tags.slice(0, 8).join(' ') || ('yande.re #' + id),
        cover,
        coverAspect: Number(p.preview_width) && Number(p.preview_height)
          ? Number(p.preview_width) / Number(p.preview_height)
          : 1,
        url: BASE + '/post/show/' + id,
        authors: authorName ? [authorName] : [],
        author: authorName ? { name: authorName, search: authorSearch } : undefined,
        authorSearch,
        uploaded: uploaded || undefined,
        likes: hasScore ? String(scoreVal) : '0',
        stats: hasScore ? { likes: scoreVal } : undefined,
        pages: 1,
        description: 'rating:' + String(p.rating || 'unknown') + (hasScore ? '\nscore:' + scoreVal : ''),
        tags: tags.length
          ? [{ namespace: 'general', label: '标签', tags: tags.map((name) => ({ name: name.replace(/_/g, ' '), keyword: name })) }]
          : [],
      };
    },

    async listing(req = {}, isFeed = false, forcedSort = '') {
      const options = isFeed ? (req.options || {}) : (req.filters || {});
      const rating = String(options.rating ?? (isFeed ? 'safe' : ''));
      const sort = String(forcedSort || (options.sort ?? (isFeed ? 'score' : '')));
      if (!['', 'safe', 'questionable', 'explicit'].includes(rating) || !['', 'score', 'date', 'vote', 'random'].includes(sort)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const text = String(isFeed ? '' : (req.keyword || '')).trim();
      let words = text.split(/\s+/).filter(Boolean);
      const wordCount = words.length;
      if (rating) words = words.filter((w) => !/^-?rating:/i.test(w));
      if (sort) words = words.filter((w) => !/^-?order:/i.test(w));
      if (rating) words.push('rating:' + rating);
      if (sort) {
        const orderMap = { date: 'id', score: 'score', vote: 'vote', random: 'random' };
        words.push('order:' + orderMap[sort]);
      }
      const score = req.common && req.common.score;
      if (score && (score.min !== undefined || score.max !== undefined)) {
        words = words.filter((word) => !/^-?score:/i.test(word));
        words.push('score:' + (score.min ?? '') + '..' + (score.max ?? ''));
      }
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const load = (tags) => this.api({ limit: 20, tags, page });
      // Only join a plain phrase when the original query returned no posts.
      const phrase = /^[a-z0-9][a-z0-9-]*(?:\s+[a-z0-9][a-z0-9-]*)+$/i.test(text) &&
        !/\b(?:or|and|not)\b/i.test(text)
        ? text.replace(/\s+/g, '_')
        : '';
      let joined = Boolean(phrase && page > 1 && req.cursor === 'joined:' + page);
      const alternate = () => [phrase, ...words.slice(wordCount)].join(' ');
      let rows = await load(joined ? alternate() : words.join(' '));
      if (phrase && page === 1 && !rows.length) {
        rows = await load(alternate());
        joined = true;
      }
      const out = {
        items: rows.map((x) => this.item(x)).filter(Boolean),
        page,
        hasNext: rows.length >= 20,
      };
      if (joined && rows.length >= 20) out.cursor = 'joined:' + (page + 1);
      return out;
    },

    async feed(key, req = {}) {
      if (key === 'popular') return this.listing(req, true);
      if (key === 'latest') return this.listing(req, true, 'date');
      throw Jmlis.error('CONFIG', '未知热门列表');
    },

    async search(req = {}) {
      return this.listing(req, false);
    },

    async searchSuggestions(keyword) {
      const match = /^(.*\s)?(-?)([^\s:]+)$/.exec(String(keyword || ''));
      if (!match) return [];
      const rows = await this.http.json(BASE + '/tag.json', {
        params: { name: match[3] + '*', order: 'count', limit: 10 },
      });
      if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '媒体数据无效');
      return rows
        .filter((row) => row && typeof row.name === 'string')
        .slice(0, 10)
        .map((row) => ({
          keyword: (match[1] || '') + match[2] + row.name,
          label: row.name.replace(/_/g, ' '),
          subtitle: '',
        }));
    },

    _ensureCache() {
      if (!this._postCache) this._postCache = Jmlis.utils.lruMap(20);
      return this._postCache;
    },

    async post(value) {
      const id = String(Number(validId(value)));
      const cache = this._ensureCache();
      const cached = cache.get(id);
      if (cached && Date.now() - cached.at < 60 * 1000) {
        return cached.post;
      }
      const rows = await this.api({ tags: 'id:' + id, limit: 1 });
      const post = rows.find((row) => String(row && row.id) === id);
      if (!post) throw Jmlis.error('NOT_FOUND', '图片不存在');
      cache.set(id, { at: Date.now(), post });
      return post;
    },

    async detail(value) {
      const item = this.item(await this.post(value));
      if (!item) throw Jmlis.error('NOT_FOUND', '图片不存在');
      return { ...item, singleChapterId: '_', chapters: [{ id: '_', title: '原图', mediaType: 'comic' }] };
    },

    async chapter(value) {
      const post = await this.post(value);
      const url = safeImageUrl(post.file_url || post.jpeg_url);
      if (!url) throw Jmlis.error('NOT_FOUND', '图片不存在');
      return {
        pages: [
          {
            url,
            width: Number(post.width) || undefined,
            height: Number(post.height) || undefined,
          },
        ],
      };
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId || page > 1) return { items: [], page, hasNext: false };
      const rows = await this.http.json(BASE + '/comment.json', { params: { post_id: id } });
      if (!Array.isArray(rows) || rows.some((c) => !c || !c.id || String(c.post_id) !== id || typeof c.body !== 'string')) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const items = rows
        .map((c) => ({
          id: String(c.id),
          author: {
            name: String(c.creator || ''),
            url: c.creator_id ? BASE + '/user/show/' + c.creator_id : undefined,
          },
          body: plainCommentText(c.body),
          date: typeof c.created_at === 'number' ? new Date(c.created_at * 1000).toISOString() : String(c.created_at || ''),
          likes: 0,
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        }))
        .filter((c) => c.body.length > 0);
      return { items, page, hasNext: false };
    },
  });
})();
