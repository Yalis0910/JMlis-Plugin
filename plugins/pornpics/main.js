(() => {
  'use strict';

  const BASE = 'https://www.pornpics.com';
  const BASE_ORIGIN = 'https://www.pornpics.com';
  const DOMAIN = 'pornpics.com';
  const RELATED_ENDPOINT = 'https://rel.pornpics.com/related/related_json.php';
  const CATEGORY_CACHE_TTL = 120 * 1000;
  const LEAF_RE = /^\/[a-z0-9][a-z0-9-]*\/$/;

  const feedParams = new Map();
  let categoryCache = null;

  const SEARCH_FILTERS = [
    {
      key: 'lang',
      label: '语言',
      default: 'en',
      options: [
        { value: 'en', label: 'English' },
        { value: '', label: '全部/默认' },
        { value: 'zh', label: '中文' },
        { value: 'ja', label: '日本語' },
        { value: 'es', label: 'Español' },
        { value: 'fr', label: 'Français' },
        { value: 'de', label: 'Deutsch' },
        { value: 'ru', label: 'Русский' },
      ],
    },
    {
      key: 'orientation',
      label: '取向',
      default: '3',
      options: [
        { value: '3', label: '默认' },
        { value: '', label: '不限' },
      ],
    },
  ];

  const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    hellip: '…',
    mdash: '—',
    ndash: '–',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    copy: '©',
    reg: '®',
    middot: '·',
  };

  function decodeEntities(raw) {
    return String(raw == null ? '' : raw).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith('#x')) {
        const code = parseInt(lower.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (lower.startsWith('#')) {
        const code = parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
    });
  }

  function stripHtml(raw) {
    const cleaned = String(raw == null ? '' : raw)
      .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    return Jmlis.utils.collapseWhitespace(decodeEntities(cleaned));
  }

  function isPublicHttpsUrl(raw, base) {
    const input = String(raw == null ? '' : raw).trim();
    if (!input) return null;
    const u = Jmlis.url.parse(input, base || undefined);
    if (!u || u.protocol !== 'https:' || u.username || u.password) return null;
    if (u.port && u.port !== '443') return null;
    const host = String(u.hostname || '').toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') ||
        host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
    return u;
  }

  function siteUrl(raw) {
    const u = isPublicHttpsUrl(raw, BASE);
    if (!u) return null;
    if (u.hostname !== DOMAIN && !u.hostname.endsWith('.' + DOMAIN)) return null;
    return u;
  }

  function imageUrl(raw) {
    const u = isPublicHttpsUrl(raw, BASE);
    return u ? u.href : '';
  }

  function idValue(value) {
    const id = String(value == null ? '' : value).trim();
    if (id.length > 500 || !/^[a-z0-9][a-z0-9-]*-\d{1,12}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '图集编号无效');
    }
    return id;
  }

  function parseGalleryRef(rawUrl) {
    const u = siteUrl(rawUrl);
    const m = u ? /^\/galleries\/([a-z0-9-]+-\d{1,12})\/$/.exec(u.pathname) : null;
    return m ? { id: m[1], url: u.href } : null;
  }

  function titleFromSlug(rawUrl) {
    const u = Jmlis.url.parse(rawUrl, BASE);
    if (!u) return '';
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    return last.replace(/-\d+$/, '').replace(/-/g, ' ').trim();
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();

    function addAnchor(a, container) {
      const work = parseGalleryRef(a.attr('href'));
      if (!work || seen.has(work.id)) return;
      const img = a.selectFirst('img');
      const cover = img ? imageUrl(img.attr('data-src') || img.attr('src')) : '';
      const imgW = Number(img && img.attr('width'));
      const imgH = Number(img && img.attr('height'));
      const coverAspect = imgW > 0 && imgH > 0 ? imgW / imgH : undefined;
      const titleEl = container ? container.selectFirst('.title, .thumb-title, .gallery-name') : null;
      const rawTitle = a.attr('title') ||
        (img ? img.attr('alt') : '') ||
        (titleEl ? titleEl.text() : '') ||
        titleFromSlug(work.url);
      const title = Jmlis.utils.collapseWhitespace(rawTitle);
      if (!title) return;
      seen.add(work.id);
      items.push({ id: work.id, title, cover, coverAspect });
    }

    for (const li of doc.select('li')) {
      const a = li.selectFirst('a[data-gid][href]');
      if (a) addAnchor(a, li);
    }
    for (const a of doc.select('a[data-gid][href]')) {
      addAnchor(a, null);
    }
    return items;
  }

  function parseApiItems(data) {
    if (!Array.isArray(data)) {
      throw Jmlis.error('PARSE', '图集列表解析失败');
    }
    const items = [];
    const seen = new Set();
    for (const x of data) {
      if (!x || x.outLink) continue;
      const work = parseGalleryRef(x.g_url);
      if (!work || seen.has(work.id)) continue;
      const cover = imageUrl(x.t_url_460 || x.t_url);
      const title = stripHtml(x.desc || '') || titleFromSlug(work.url);
      if (!title) continue;
      seen.add(work.id);
      items.push({ id: work.id, title, cover });
    }
    return items;
  }

  function parseImages(doc) {
    const pages = [];
    const seen = new Set();
    for (const a of doc.select('#main a[data-tid][href]')) {
      const url = imageUrl(a.attr('href'));
      if (!url || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url });
    }
    return pages;
  }

  async function fetchPage(ctx, url) {
    if (!siteUrl(url)) {
      throw Jmlis.error('CONFIG', '图集地址无效');
    }
    const res = await ctx.http.get(url, { timeout: 15000 });
    ctx.http.ensureOk(res);
    const finalUrl = res.url ? siteUrl(res.url) : siteUrl(url);
    if (!finalUrl) {
      throw Jmlis.error('PARSE', '图集地址无效');
    }
    const html = String(res.body || '');
    const doc = await Jmlis.html.parse(html);
    return { html, doc, url: finalUrl.href };
  }

  async function fetchCategoryDirectory(ctx) {
    if (categoryCache && Date.now() - categoryCache.time < CATEGORY_CACHE_TTL) {
      return categoryCache.values;
    }
    const { doc } = await fetchPage(ctx, BASE + '/');
    const values = new Map();
    for (const a of doc.select('#tiles a.rel-link[href]')) {
      const u = Jmlis.url.parse(a.attr('href'), BASE);
      if (!u || u.origin !== BASE_ORIGIN || u.username || u.password || u.search || u.hash) continue;
      if (/%2f|%5c|%2e|%00/i.test(u.pathname)) continue;
      try {
        if (/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(u.pathname))) continue;
      } catch (_) {
        continue;
      }
      const label = Jmlis.utils.collapseWhitespace(a.text());
      if (LEAF_RE.test(u.pathname) && label && label.length <= 256 && !values.has(u.pathname)) {
        values.set(u.pathname, label);
      }
    }
    if (!values.size || values.size > 499) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    const rows = [...values].map(([value, label]) => ({ value, label }));
    categoryCache = { time: Date.now(), values: rows };
    return rows;
  }

  async function fetchCategoryListing(ctx, category, req) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    if (page === 1) {
      const { doc } = await fetchPage(ctx, BASE + category);
      const items = parseCards(doc);
      return { items, page, hasNext: items.length >= 20 };
    }
    const data = await ctx.http.json(BASE + category, {
      headers: { 'Content-Type': 'application/json' },
      params: { offset: (page - 1) * 20, limit: 20 },
      timeout: 15000,
    });
    const items = parseApiItems(data);
    return { items, page, hasNext: data.length >= 20 };
  }

  async function fetchGallery(ctx, value) {
    const id = idValue(value);
    const url = BASE + '/galleries/' + id + '/';
    const data = await fetchPage(ctx, url);
    return { id, url, ...data };
  }

  function extractJsonArrayAfter(html, prefixRe) {
    const source = String(html || '');
    const m = prefixRe.exec(source);
    if (!m) return '';
    const start = m.index + m[0].length;
    if (source[start] !== '[') return '';
    const maxEnd = Math.min(source.length, start + 65536);
    let depth = 0;
    let inStr = false;
    let quote = '';
    let escaped = false;
    for (let i = start; i < maxEnd; i++) {
      const ch = source[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) inStr = false;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inStr = true;
        quote = ch;
      } else if (ch === '[') {
        depth++;
      } else if (ch === ']') {
        depth--;
        if (depth === 0) return source.slice(start, i + 1);
      }
    }
    return '';
  }

  async function fetchRelatedItems(ctx, html, id) {
    const rawJson = extractJsonArrayAfter(html, /\bPP_REL_CONF\s*=\s*/);
    if (!rawJson) return [];
    let data;
    try {
      data = JSON.parse(rawJson);
    } catch (_) {
      throw Jmlis.error('PARSE', '图集列表解析失败');
    }
    if (!Array.isArray(data) || data.length > 200) {
      throw Jmlis.error('PARSE', '图集列表解析失败');
    }
    const gidMatch = /-(\d{1,12})$/.exec(id);
    if (!gidMatch) return [];

    const res = await ctx.http.post(RELATED_ENDPOINT, {
      params: { offset: 0, limit: 30 },
      headers: {
        'Content-Type': 'application/json',
        Referer: BASE + '/',
      },
      body: JSON.stringify({ data, lang: 'en', gid: gidMatch[1], limit: 30 }),
      timeout: 15000,
    });
    ctx.http.ensureOk(res);
    const body = String(res.body || '');
    if (body.length > 2 * 1024 * 1024) {
      throw Jmlis.error('PARSE', '图集列表解析失败');
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (_) {
      throw Jmlis.error('PARSE', '图集列表解析失败');
    }
    return parseApiItems(parsed).filter((item) => item.id !== id).slice(0, 30);
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'pornpics',
    name: 'PornPics',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'gallery',
    language: 'en',
    color: '#F16E24',
    description: '国际写真图集，支持评分榜、热门、搜索与整套原图阅读',
    homepage: BASE,
    domains: [DOMAIN],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: BASE + '/' },
    linkPatterns: ['pornpics\\.com/(?:[a-z]{2}/)?galleries/([a-z0-9-]+-\\d+)/'],
    idPattern: '^[a-z0-9-]+-\\d{1,12}$',
    defaultFeed: 'rating',
    layout: 'masonry',
    pagination: 'infinite',
    detailLayout: 'gallery',
    feeds: [
      { key: 'rating', label: '排行', layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery' },
      { key: 'popular', label: '热门', layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery' },
      {
        key: 'categories',
        label: '分类',
        layout: 'masonry',
        pagination: 'infinite',
        detailLayout: 'gallery',
        options: [
          {
            key: 'category',
            label: '分类',
            default: '',
            dynamic: true,
            options: [],
          },
        ],
      },
    ],
    searchHint: '搜索模特、标签或图集关键词',
    searchFilters: SEARCH_FILTERS,
    browseLayout: 'grid',

    async filterOptions(req = {}) {
      if (String((req && req.filter) || '') !== 'category') return [];
      const rows = await fetchCategoryDirectory(this);
      return [{ value: '', label: '全部' }, ...rows];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req && req.options && req.options.category) || '');
        if (!category) return this.feed('rating', req);
        const choices = await this.filterOptions({ filter: 'category', values: (req && req.options) || {} });
        if (!choices.some((opt) => opt.value === category)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        return fetchCategoryListing(this, category, req);
      }
      if (key !== 'rating' && key !== 'popular') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (page === 1 || !feedParams.has(key)) {
        const { html, doc } = await fetchPage(this, BASE + '/' + key + '/');
        const getVar = (name) => {
          const m = new RegExp('var\\s+' + name + '\\s*=\\s*["\']([^"\']+)').exec(html);
          return m ? m[1] : '';
        };
        const category = getVar('P_CID');
        const period = getVar('PP_PERIOD');
        if (!/^\d+$/.test(category) || !/^\d+$/.test(period)) {
          throw Jmlis.error('PARSE', '图集列表解析失败');
        }
        feedParams.set(key, { category_id: category, period, lang: 'en', orientation: '3' });
        if (page === 1) {
          const items = parseCards(doc);
          return { items, page, hasNext: items.length >= 20 };
        }
      }
      const data = await this.http.json(BASE + '/popular/api/galleries/list/', {
        params: { ...feedParams.get(key), offset: (page - 1) * 20, limit: 20 },
        timeout: 15000,
      });
      const items = parseApiItems(data);
      return { items, page, hasNext: data.length >= 20 };
    },

    async searchSuggestions(keyword) {
      const term = String(keyword || '').trim();
      if (!term) return [];
      const rows = await this.http.json(BASE + '/autocomplete.php', {
        params: { term, lang: 'en', orientation: '3' },
        timeout: 10000,
      });
      if (!Array.isArray(rows)) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      return rows
        .filter((row) => row && typeof row.query === 'string' && row.query.trim())
        .slice(0, 10)
        .map((row) => ({ keyword: row.query, label: row.query, subtitle: '' }));
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (!keyword) return { items: [], page, hasNext: false };
      const filters = (req && req.filters) || {};
      const lang = filters.lang !== undefined ? String(filters.lang).trim() : 'en';
      const orientation = filters.orientation !== undefined ? String(filters.orientation).trim() : '3';
      const params = { q: keyword, offset: (page - 1) * 20, limit: 20 };
      if (lang) params.lang = lang;
      if (orientation) params.orientation = orientation;
      const data = await this.http.json(BASE + '/search/srch.php', {
        params,
        timeout: 15000,
      });
      const items = parseApiItems(data);
      return { items, page, hasNext: data.length >= 20 };
    },

    async related(value, req = {}) {
      const id = idValue(value);
      const page = Number((req && req.page) || 1);
      if (!Number.isSafeInteger(page) || page < 1) {
        throw Jmlis.error('CONFIG', '图集地址无效');
      }
      if (page > 1) return { items: [], page, hasNext: false };
      const { html } = await fetchGallery(this, id);
      const items = await fetchRelatedItems(this, html, id);
      return { items, page, hasNext: false };
    },

    async detail(value) {
      const { id, url, doc } = await fetchGallery(this, value);
      const pages = parseImages(doc);
      const h1 = doc.selectFirst('h1');
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      if (!title || !pages.length) {
        throw Jmlis.error('NOT_FOUND', '图集不存在');
      }
      const tags = [];
      for (const a of doc.select('.gallery-info .tags a[href]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (name) tags.push({ name, keyword: name });
      }
      const authors = [];
      for (const a of doc.select('.gallery-info a[href*="/models/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (name && !authors.includes(name)) authors.push(name);
      }
      const catEl = doc.selectFirst('.gallery-info .channel a, .gallery-info a[href*="/channels/"], .gallery-info .categories a');
      const category = catEl ? Jmlis.utils.collapseWhitespace(catEl.text()) : 'gallery';
      const descEl = doc.selectFirst('meta[name="description"]');
      const description = descEl ? Jmlis.utils.collapseWhitespace(descEl.attr('content') || '') : '';
      const stats = {};
      const viewsEl = doc.selectFirst('.gallery-info .views, .info-views');
      if (viewsEl) {
        const v = Jmlis.utils.parseCount(viewsEl.text());
        if (v > 0) stats.views = v;
      }
      const likesEl = doc.selectFirst('.gallery-info .likes, .rating-likes, .info-likes');
      if (likesEl) {
        const l = Jmlis.utils.parseCount(likesEl.text());
        if (l > 0) stats.likes = l;
      }
      const out = {
        id,
        title,
        url,
        cover: pages[0].url,
        pages: pages.length,
        category,
        description,
        tags,
        authors,
        authorSearch: authors.length ? { keyword: authors[0] } : null,
        chapters: [{ id: '_', title }],
      };
      if (Object.keys(stats).length > 0) out.stats = stats;
      return out;
    },

    async chapter(value, chapterId) {
      if (chapterId && chapterId !== '_') {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }
      const { doc } = await fetchGallery(this, value);
      const pages = parseImages(doc);
      if (!pages.length) {
        throw Jmlis.error('PARSE', '图集列表解析失败');
      }
      return { pages };
    },
  });
})();
