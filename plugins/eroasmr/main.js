(() => {
  const BASE = 'https://eroasmr.com';
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,199}$/;
  const CAT_RE = /^[a-z0-9-]{1,100}$/;

  function validId(id) {
    const value = String(id || '').trim();
    if (!SLUG_RE.test(value)) {
      throw Jmlis.error('NOT_FOUND', '影片不存在');
    }
    return value;
  }

  function parseOriginUrl(raw, base) {
    const u = Jmlis.url.parse(String(raw || '').trim(), base || BASE);
    if (!u || u.username || u.password) return null;
    return u;
  }

  function safeCover(raw) {
    const u = parseOriginUrl(raw, BASE);
    if (!u || u.protocol !== 'https:' || u.hostname !== 'eroasmr.com') return '';
    return u.href;
  }

  async function fetchDoc(ctx, path, params) {
    const opts = params && Object.keys(params).length ? { params } : undefined;
    const res = await ctx.http.get(BASE + path, opts);
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '影片不存在');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `HTTP ${res.status}`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return await Jmlis.html.parse(body);
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const article of doc.select('article.viem_video')) {
      const link = article.selectFirst('.post-title a[href], a.dt-image-link[href]');
      if (!link) continue;
      const u = parseOriginUrl(link.attr('href'), BASE);
      if (!u || u.origin !== BASE) continue;
      const match = /^\/video\/([a-z0-9][a-z0-9-]{0,199})\/?$/.exec(u.pathname);
      if (!match || seen.has(match[1])) continue;
      const titleEl = article.selectFirst('.post-title a');
      const title = (titleEl ? titleEl.text() : '') || link.attr('title') || '';
      if (!title) continue;
      const img = article.selectFirst('img');
      const cover = img ? safeCover(img.attr('data-src') || img.attr('src') || '') : '';
      const durEl = article.selectFirst('.video-duration');
      const duration = durEl ? durEl.text() : '';
      seen.add(match[1]);
      items.push({
        id: match[1],
        title,
        cover,
        coverAspect: 16 / 9,
        duration,
      });
    }
    return items;
  }

  async function listing(ctx, req, params, path) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const queryParams = Object.assign({}, params || {}, { paged: page });
    const doc = await fetchDoc(ctx, path || '/', queryParams);
    const items = parseCards(doc);
    let hasNext = false;
    for (const link of doc.select('.pagination a[href]')) {
      const u = parseOriginUrl(link.attr('href'), BASE);
      if (!u || u.origin !== BASE) continue;
      const pagedStr = u.searchParams ? (u.searchParams.get('paged') || '') : '';
      const pathMatch = /\/page\/(\d+)\/?$/.exec(u.pathname);
      const next = Number(pagedStr || (pathMatch ? pathMatch[1] : 0));
      const label = link.text();
      if (next > page || (/^\d+$/.test(label) && Number(label) > page)) {
        hasNext = true;
      }
    }
    if (!items.length && params && params.post_type && page === 1) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return { items, page, hasNext };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'eroasmr',
    name: 'EroASMR',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'asmr',
    language: 'en',
    color: '#6B5676',
    description: '真人 ASMR 视频，支持浏览和搜索',
    homepage: BASE,
    domains: ['eroasmr.com'],
    network: { mode: 'native', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/` },
    defaultFeed: 'latest',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'latest',
        label: '最新',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'category', label: '分类', default: '', dynamic: true, options: [] },
        ],
      },
    ],
    searchFilters: [
      { key: 'category', label: '分类', default: '', dynamic: true, options: [] },
    ],
    linkPatterns: ['eroasmr\\.com/video/([a-z0-9-]+)(?:/|[?#]|$)'],
    idPattern: '^[a-z0-9][a-z0-9-]{0,199}$',

    async feed(key, req) {
      if (key !== 'latest') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const opts = (req && req.options) || {};
      const category = String(opts.category || '').trim();
      if (!category) {
        return listing(this, req, { post_type: 'viem_video' }, '/');
      }
      if (!CAT_RE.test(category)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      return listing(this, req, {}, `/video-category/${category}/`);
    },

    async search(req) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) {
        return { items: [], page: 1, hasNext: false };
      }
      const filters = (req && (req.filters || req.options)) || {};
      const category = String(filters.category || '').trim();
      if (category && !CAT_RE.test(category)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const params = { s: keyword };
      if (category) params.video_cat = category;
      return listing(this, req, params, '/');
    },

    async filterOptions(req) {
      const filter = req && req.filter;
      const scope = req && req.scope;
      if (filter !== 'category' || (scope !== 'feed' && scope !== 'search')) {
        return [];
      }
      const doc = await fetchDoc(this, '/', {});
      const out = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const link of doc.select('a[href]')) {
        const u = parseOriginUrl(link.attr('href'), BASE);
        if (!u || u.origin !== BASE) continue;
        const match = /^\/video-category\/([a-z0-9-]{1,100})\/$/.exec(u.pathname);
        const label = link.text();
        if (!match || !label || seen.has(match[1])) continue;
        seen.add(match[1]);
        out.push({ value: match[1], label });
      }
      if (out.length === 1) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      return out;
    },

    async detail(workId) {
      const id = validId(workId);
      const doc = await fetchDoc(this, `/video/${id}/`, {});
      const titleMeta = doc.selectFirst('meta[property="og:title"]');
      const title = titleMeta ? titleMeta.attr('content') : '';
      if (!title) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      const coverMeta = doc.selectFirst('meta[property="og:image"]');
      const cover = coverMeta ? safeCover(coverMeta.attr('content') || '') : '';
      const descMeta = doc.selectFirst('meta[property="og:description"]');
      const description = descMeta ? (descMeta.attr('content') || '') : '';
      return {
        id,
        title,
        cover,
        description,
        url: `${BASE}/video/${id}/`,
        coverAspect: 16 / 9,
        chapters: null,
        singleChapterId: '_',
      };
    },

    async videos(workId) {
      const id = validId(workId);
      const doc = await fetchDoc(this, `/video/${id}/`, {});
      const source = doc.selectFirst('video source[src], video[src]');
      const raw = source ? source.attr('src') : '';
      const u = parseOriginUrl(raw, BASE);
      if (!u || u.protocol !== 'https:' || !/\.mp4$/i.test(u.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      return [
        {
          url: u.href,
          format: 'mp4',
          label: '原画',
          preferred: true,
          headers: { Referer: `${BASE}/video/${id}/` },
        },
      ];
    },
  });
})();
