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

  function ratingOf(rating) {
    return ({ s: 'safe', q: 'r18', e: 'r18' })[rating] || 'unknown';
  }

  const ratingValues = [
    { value: '', label: '全部' },
    { value: 'safe', label: 'Safe' },
    { value: 'questionable', label: 'Questionable' },
    { value: 'explicit', label: 'Explicit' },
  ];

  Jmlis.register({
    apiVersion: 1,
    key: 'yandere',
    name: 'yande.re',
    version: '1.1.0',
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
            ],
          },
        ],
      },
    ],
    searchFilters: [
      { key: 'rating', label: '站点分级', default: '', options: ratingValues },
      {
        key: 'sort',
        label: '排序',
        default: '',
        options: [
          { value: '', label: '默认' },
          { value: 'score', label: '评分' },
          { value: 'date', label: '最新' },
        ],
      },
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
      const cover = String((p && (p.preview_url || p.sample_url)) || '');
      const original = String((p && (p.file_url || p.jpeg_url)) || '');
      if (!cover || !original) return null;
      const tags = String(p.tags || '').split(/\s+/).filter(Boolean);
      const rating = ratingOf(p.rating);
      return {
        id,
        title: tags.slice(0, 8).join(' ') || ('yande.re #' + id),
        cover,
        coverAspect: Number(p.preview_width) && Number(p.preview_height)
          ? Number(p.preview_width) / Number(p.preview_height)
          : 1,
        contentRating: rating,
        coverRating: rating,
        url: BASE + '/post/show/' + id,
        pages: 1,
        description: 'rating:' + String(p.rating || 'unknown') + (Number.isFinite(Number(p.score)) ? '\nscore:' + p.score : ''),
        tags: tags.length
          ? [{ namespace: 'general', label: '标签', tags: tags.map((name) => ({ name: name.replace(/_/g, ' '), keyword: name })) }]
          : [],
      };
    },

    async listing(req = {}, isFeed = false) {
      const options = isFeed ? (req.options || {}) : (req.filters || {});
      const rating = String(options.rating ?? (isFeed ? 'safe' : ''));
      const sort = String(options.sort ?? (isFeed ? 'score' : ''));
      if (!['', 'safe', 'questionable', 'explicit'].includes(rating) || !['', 'score', 'date'].includes(sort)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const text = String(isFeed ? '' : (req.keyword || '')).trim();
      let words = text.split(/\s+/).filter(Boolean);
      const wordCount = words.length;
      if (rating) words = words.filter((w) => !/^-?rating:/i.test(w));
      if (sort) words = words.filter((w) => !/^-?order:/i.test(w));
      if (rating) words.push('rating:' + rating);
      if (sort) words.push('order:' + (sort === 'date' ? 'id' : 'score'));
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
      if (key !== 'popular') throw Jmlis.error('CONFIG', '未知热门列表');
      return this.listing(req, true);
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

    async post(value) {
      const id = String(Number(validId(value)));
      const rows = await this.api({ tags: 'id:' + id, limit: 1 });
      const post = rows.find((row) => String(row && row.id) === id);
      if (!post) throw Jmlis.error('NOT_FOUND', '图片不存在');
      return post;
    },

    async detail(value) {
      const item = this.item(await this.post(value));
      if (!item) throw Jmlis.error('NOT_FOUND', '图片不存在');
      return { ...item, chapters: [{ id: '_', title: '原图', count: 1 }] };
    },

    async chapter(value) {
      const post = await this.post(value);
      const url = post.file_url || post.jpeg_url;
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
