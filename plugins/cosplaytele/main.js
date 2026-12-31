(() => {
  'use strict';

  const SITE = {
    key: 'cosplaytele',
    name: 'CosplayTele',
    domain: 'cosplaytele.com',
    home: 'https://cosplaytele.com',
    api: 'https://cosplaytele.com/wp-json/wp/v2',
    color: '#E94F93',
    language: 'en',
    description: 'Cosplay 写真图集，支持热门、角色搜索与整套阅读',
    ero: 194,
    nude: 193,
    categories: [],
    excludeCategories: [],
    excludeTags: [],
    aiCategories: [589],
    aiTags: [],
    popular: '/',
    titleNoise: '',
  };

  const PAGE_SIZE = 20;
  const POST_CACHE_TTL = 5 * 60 * 1000;
  const POST_CACHE_MAX = 40;
  const POPULAR_CACHE_TTL = 60 * 1000;
  const POPULAR_CACHE_MAX = 12;

  const postCache = new Map();
  const popularCache = new Map();

  const FILTERS = [
    {
      key: 'rating',
      label: '站点分级',
      default: 'all',
      options: [
        { value: 'all', label: '全部' },
        { value: 'ero', label: '非裸露分类' },
        { value: 'nude', label: '裸露分类' },
      ],
    },
    {
      key: 'category',
      label: '分类',
      default: '',
      dynamic: true,
      dependsOn: ['rating'],
      options: [],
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

  function htmlToPlainText(raw) {
    const text = String(raw == null ? '' : raw)
      .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|h[1-6]|pre|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    return decodeEntities(text)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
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

  function hostAllowed(raw, domain = SITE.domain) {
    const u = isPublicHttpsUrl(raw);
    if (!u) return false;
    return u.hostname === domain || u.hostname.endsWith('.' + domain);
  }

  function imageAllowed(raw) {
    return Boolean(isPublicHttpsUrl(raw));
  }

  function idValue(id) {
    let value;
    try { value = decodeURIComponent(String(id)); } catch (_) {
      throw Jmlis.error('NOT_FOUND', '图集编号无效');
    }
    if (!/^[\p{L}\p{N}_-]{1,240}$/u.test(value)) {
      throw Jmlis.error('NOT_FOUND', '图集编号无效');
    }
    return value;
  }

  function numberFilter(value) {
    if (value === undefined || value === null || value === '') return '';
    const s = String(value);
    if (!/^[1-9]\d{0,9}$/.test(s)) {
      throw Jmlis.error('CONFIG', '图片筛选参数无效');
    }
    return s;
  }

  function pageNumber(value) {
    return Math.max(1, Math.floor(Number(value) || 1));
  }

  function isOk(res) {
    return Boolean(res && typeof res.status === 'number' && res.status >= 200 && res.status < 300);
  }

  function parseJsonSafe(body) {
    try {
      return JSON.parse(String(body || ''));
    } catch (_) {
      return null;
    }
  }

  function headersNumber(response, name) {
    const target = String(name || '').toLowerCase();
    const headers = (response && response.headers) || {};
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === target && /^\d+$/.test(String(val))) {
        return Number(val);
      }
    }
    return null;
  }

  function cleanTitle(post) {
    const raw = stripHtml(post && post.title && post.title.rendered);
    return raw.replace(SITE.titleNoise ? new RegExp(SITE.titleNoise, 'i') : /$^/, '').trim();
  }

  function terms(post, taxonomy) {
    const groups = (post && post._embedded && post._embedded['wp:term']) || [];
    const out = [];
    for (const g of groups) {
      if (!Array.isArray(g)) continue;
      for (const t of g) {
        if (t && t.taxonomy === taxonomy && Number.isInteger(t.id)) out.push(t);
      }
    }
    return out;
  }

  function isBlockAI(ctx) {
    const val = ctx && ctx.settings ? ctx.settings.blockAI : undefined;
    if (val === undefined || val === null || val === '') return true;
    if (val === false || val === 'off' || val === 'false' || val === '0') return false;
    return true;
  }

  function excludes(ctx) {
    const block = isBlockAI(ctx);
    return {
      categories: [...SITE.excludeCategories, ...(block ? SITE.aiCategories : [])],
      tags: [...SITE.excludeTags, ...(block ? SITE.aiTags : [])],
    };
  }

  function allowed(ctx, post, filters = {}) {
    if (!post || !Number.isSafeInteger(post.id) || post.id < 1) return false;
    const categories = post.categories || [];
    const tags = post.tags || [];
    const blocked = excludes(ctx);
    if (categories.some((c) => blocked.categories.includes(c))) return false;
    if (tags.some((t) => blocked.tags.includes(t))) return false;
    if (SITE.categories.length && !SITE.categories.some((c) => categories.includes(c))) return false;
    if (filters.rating === 'ero' && (!categories.includes(SITE.ero) || categories.includes(SITE.nude))) return false;
    if (filters.rating === 'nude' && !categories.includes(SITE.nude)) return false;
    if (filters.category && !categories.includes(Number(filters.category))) return false;
    if (filters.tag && !tags.includes(Number(filters.tag))) return false;
    return true;
  }

  function remember(post) {
    if (!post || !post.id) return;
    const entry = { post, time: Date.now() };
    const idKey = String(post.id);
    postCache.delete(idKey);
    postCache.set(idKey, entry);
    if (post.slug) {
      let slugKey = String(post.slug);
      try { slugKey = decodeURIComponent(slugKey); } catch (_) {}
      if (slugKey && slugKey !== idKey) {
        postCache.delete(slugKey);
        postCache.set(slugKey, entry);
      }
    }
    while (postCache.size > POST_CACHE_MAX * 2) {
      postCache.delete(postCache.keys().next().value);
    }
  }

  function bestFromSrcset(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    let bestUrl = '';
    let bestScore = -1;
    for (const part of s.split(',')) {
      const tokens = part.trim().split(/\s+/);
      if (!tokens[0]) continue;
      const candidate = decodeEntities(tokens[0]);
      const desc = tokens[1] || '';
      const num = parseFloat(desc) || 0;
      const score = desc.endsWith('w') ? num : (desc.endsWith('x') ? num * 1000 : 0);
      if (score >= bestScore && isPublicHttpsUrl(candidate)) {
        bestScore = score;
        bestUrl = candidate;
      }
    }
    return bestUrl;
  }

  function isImageUrl(raw) {
    const parsed = isPublicHttpsUrl(raw);
    return Boolean(parsed && /\.(?:jpe?g|png|webp|gif|avif)(?:$|\?)/i.test(parsed.pathname));
  }

  async function extractImages(post) {
    const html = (post && post.content && post.content.rendered) || '';
    const doc = await Jmlis.html.parse(html);
    const out = [];
    const seen = new Set();

    const pushUrl = (rawUrl, img) => {
      const url = decodeEntities(rawUrl || '').trim();
      if (!url || !isImageUrl(url) || seen.has(url)) return false;
      seen.add(url);
      const page = { url };
      const width = img ? Number(img.attr('width')) || 0 : 0;
      const height = img ? Number(img.attr('height')) || 0 : 0;
      if (width > 0) page.width = width;
      if (height > 0) page.height = height;
      out.push(page);
      return true;
    };

    for (const a of doc.select('a[href]')) {
      const img = a.selectFirst('img');
      if (!img) continue;
      const href = decodeEntities(a.attr('href') || '').trim();
      if (isImageUrl(href)) {
        pushUrl(href, img);
      }
    }
    for (const img of doc.select('img')) {
      const candidate = img.attr('data-src') ||
        img.attr('data-lazy-src') ||
        img.attr('data-original') ||
        bestFromSrcset(img.attr('data-srcset')) ||
        bestFromSrcset(img.attr('srcset')) ||
        img.attr('src') || '';
      pushUrl(candidate, img);
    }
    return out;
  }

  async function buildItem(post, prePages) {
    const pages = prePages || await extractImages(post);
    const heading = cleanTitle(post);
    if (!pages.length || !heading) return null;
    const media = ((post && post._embedded && post._embedded['wp:featuredmedia']) || [])[0];
    const mediaUrl = media && media.source_url;
    const useMedia = imageAllowed(mediaUrl);
    const cover = useMedia ? mediaUrl : (pages[0] ? pages[0].url : '');
    const size = useMedia ? (media.media_details || {}) : (pages[0] || {});
    const category = terms(post, 'category').map((t) => stripHtml(t.name)).filter(Boolean).join(' · ');
    const out = {
      id: String(post.id),
      title: heading,
      cover,
      pages: pages.length,
      uploaded: post.date || '',
      category,
      tags: terms(post, 'post_tag').map((t) => stripHtml(t.name)).filter(Boolean),
    };
    if (size.width > 0 && size.height > 0) {
      out.coverAspect = size.width / size.height;
    }
    return out;
  }

  function filtersFor(ctx, filters = {}) {
    const blocked = excludes(ctx);
    const categories = [...SITE.categories];
    const params = {};
    const rating = filters.rating || 'all';
    if (!['all', 'ero', 'nude'].includes(rating)) {
      throw Jmlis.error('CONFIG', '图片筛选参数无效');
    }
    if (rating === 'ero') {
      categories.push(SITE.ero);
      blocked.categories.push(SITE.nude);
    } else if (rating === 'nude') {
      categories.push(SITE.nude);
    }

    const category = numberFilter(filters.category);
    const tag = numberFilter(filters.tag);
    if (category) params.categories = category;
    else if (categories.length) params.categories = categories.join(',');
    if (tag) params.tags = tag;
    if (blocked.categories.length) params.categories_exclude = blocked.categories.join(',');
    if (blocked.tags.length) params.tags_exclude = blocked.tags.join(',');
    return params;
  }

  async function fetchPosts(ctx, params) {
    const res = await ctx.http.get(SITE.api + '/posts', {
      params: { _embed: 'wp:term,wp:featuredmedia', ...params },
      timeout: 15000,
    });
    if (!isOk(res)) {
      const errBody = parseJsonSafe(res.body);
      if (res && res.status === 400 && errBody && errBody.code === 'rest_post_invalid_page_number') {
        return { data: [], response: res, ended: true };
      }
      const status = res ? res.status : 0;
      throw Jmlis.error('HTTP', 'HTTP ' + status, { statusCode: status });
    }
    const data = parseJsonSafe(res.body);
    if (!Array.isArray(data)) {
      throw Jmlis.error('PARSE', '图集数据格式无效');
    }
    data.forEach(remember);
    return { data, response: res, ended: false };
  }

  async function fetchCategories(ctx, rating = 'all') {
    const data = [];
    let pages = 1;
    const block = isBlockAI(ctx);
    const allowedIds = rating === 'ero' ? [SITE.ero] : (rating === 'nude' ? [SITE.nude] : []);
    for (let page = 1; page <= pages; page++) {
      const params = {
        hide_empty: true,
        per_page: 100,
        page,
        orderby: 'count',
        order: 'desc',
      };
      if (allowedIds.length) params.include = allowedIds.join(',');
      if (rating === 'ero') params.exclude = String(SITE.nude);
      const res = await ctx.http.get(SITE.api + '/categories', { params, timeout: 15000 });
      ctx.http.ensureOk(res);
      const batch = parseJsonSafe(res.body);
      if (!Array.isArray(batch)) {
        throw Jmlis.error('PARSE', '分类数据格式无效');
      }
      data.push(...batch);
      pages = headersNumber(res, 'x-wp-totalpages') || 1;
      if (pages > 5) {
        throw Jmlis.error('PARSE', '分类数据格式无效');
      }
    }
    return [
      { value: '', label: '全部' },
      ...data
        .filter((cat) =>
          Number.isInteger(cat.id) &&
          cat.count > 0 &&
          !SITE.excludeCategories.includes(cat.id) &&
          !(block && SITE.aiCategories.includes(cat.id)) &&
          (rating !== 'ero' || cat.id !== SITE.nude) &&
          (!allowedIds.length || allowedIds.includes(cat.id))
        )
        .map((cat) => ({ value: String(cat.id), label: stripHtml(cat.name) })),
    ];
  }

  async function fetchListing(ctx, req, filters = {}, extra = {}) {
    const page = pageNumber(req && req.page);
    const query = filtersFor(ctx, filters);
    const { data, response, ended } = await fetchPosts(ctx, { per_page: PAGE_SIZE, page, ...query, ...extra });
    const totalPages = headersNumber(response, 'x-wp-totalpages');
    const items = [];
    for (const p of data) {
      if (!allowed(ctx, p, filters)) continue;
      const entry = await buildItem(p);
      if (entry) items.push(entry);
    }
    const out = {
      items,
      page,
      hasNext: !ended && (totalPages !== null ? page < totalPages : data.length === PAGE_SIZE),
    };
    if (totalPages !== null) out.totalPages = totalPages;
    return out;
  }

  function extractSlugsFromDoc(doc) {
    const slugs = [];
    for (const link of doc.select('.post-title a[href]')) {
      const href = link.attr('href');
      if (!hostAllowed(href)) continue;
      const u = Jmlis.url.parse(href);
      const match = u ? /^\/([^/]+)\/$/.exec(u.pathname) : null;
      if (!match) continue;
      try {
        const slug = idValue(match[1]);
        if (!slugs.includes(slug)) slugs.push(slug);
      } catch (_) {}
    }
    return slugs;
  }

  async function parsePopularSlugs(html) {
    const sourceHtml = String(html || '');
    // Runtime DOM nodes do not expose parentElement/nextElementSibling, so slice the Popular Cosplay section first.
    const headingRe = /<h3[^>]*>[\s\S]{0,200}?Popular\s+Cosplay[\s\S]{0,200}?<\/h3>/i;
    const match = headingRe.exec(sourceHtml);
    let slugs = [];
    if (match) {
      const start = match.index + match[0].length;
      const rest = sourceHtml.slice(start, start + 60000);
      const nextHeading = /<(?:h[1-3]|footer)\b/i.exec(rest);
      const slice = nextHeading ? rest.slice(0, nextHeading.index) : rest;
      const sectionDoc = await Jmlis.html.parse(slice);
      slugs = extractSlugsFromDoc(sectionDoc);
    }
    if (!slugs.length) {
      const fullDoc = await Jmlis.html.parse(sourceHtml);
      slugs = extractSlugsFromDoc(fullDoc);
    }
    if (!slugs.length) {
      throw Jmlis.error('PARSE', '未找到图片推荐或热门列表');
    }
    return slugs.slice(0, 100);
  }

  async function fetchPopular(ctx, req, path) {
    const filters = (req && req.options) || {};
    const params = filtersFor(ctx, filters);
    const cacheKey = path + JSON.stringify(params);
    const cached = popularCache.get(cacheKey);
    let ordered;
    if (cached && Date.now() - cached.time < POPULAR_CACHE_TTL) {
      ordered = cached.items;
    } else {
      const html = await ctx.http.text(SITE.home + path, { timeout: 15000 });
      const slugs = await parsePopularSlugs(html);
      const data = [];
      for (let offset = 0; offset < slugs.length; offset += PAGE_SIZE) {
        const batch = await fetchPosts(ctx, {
          per_page: PAGE_SIZE,
          slug: slugs.slice(offset, offset + PAGE_SIZE).join(','),
          ...params,
        });
        data.push(...batch.data);
      }
      ordered = [];
      for (const slug of slugs) {
        const found = data.find((p) => {
          try { return decodeURIComponent(p.slug) === slug; } catch (_) { return false; }
        });
        if (!found || !allowed(ctx, found, filters)) continue;
        const entry = await buildItem(found);
        if (entry) ordered.push(entry);
      }
      popularCache.delete(cacheKey);
      popularCache.set(cacheKey, { time: Date.now(), items: ordered });
      while (popularCache.size > POPULAR_CACHE_MAX) {
        popularCache.delete(popularCache.keys().next().value);
      }
    }
    const page = pageNumber(req && req.page);
    const totalPages = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE));
    return {
      items: ordered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
      page,
      totalPages,
      hasNext: page < totalPages,
    };
  }

  async function getPost(ctx, value) {
    const id = idValue(value);
    const cached = postCache.get(id);
    if (cached && Date.now() - cached.time < POST_CACHE_TTL) {
      if (!allowed(ctx, cached.post)) {
        throw Jmlis.error('BLOCKED', '此图集已被站点的筛选规则屏蔽');
      }
      const pages = await extractImages(cached.post);
      const entry = await buildItem(cached.post, pages);
      if (!entry) throw Jmlis.error('NOT_FOUND', '此图集没有可用图片');
      return { post: cached.post, pages, entry };
    }

    let post;
    if (/^[1-9]\d{0,14}$/.test(id)) {
      post = await ctx.http.json(SITE.api + '/posts/' + id, {
        params: { _embed: 'wp:term,wp:featuredmedia' },
        timeout: 15000,
      });
    } else {
      const { data } = await fetchPosts(ctx, { slug: id, per_page: 1 });
      post = data[0];
    }

    if (!post || !post.id) throw Jmlis.error('NOT_FOUND', '图集不存在');
    if (!allowed(ctx, post)) throw Jmlis.error('BLOCKED', '此图集已被站点的筛选规则屏蔽');
    const pages = await extractImages(post);
    const entry = await buildItem(post, pages);
    if (!entry) throw Jmlis.error('NOT_FOUND', '此图集没有可用图片');
    remember(post);
    return { post, pages, entry };
  }

  Jmlis.register({
    apiVersion: 1,
    key: SITE.key,
    name: SITE.name,
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'gallery',
    language: SITE.language,
    color: SITE.color,
    description: SITE.description,
    homepage: SITE.home,
    domains: [SITE.domain],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: SITE.home + '/' },
    linkPatterns: ['cosplaytele\\.com/([^/?#]+)(?:/|[?#]|$)'],
    idPattern: '^[A-Za-z0-9_%-]{1,240}$',
    defaultFeed: 'popular',
    layout: 'masonry',
    pagination: 'infinite',
    detailLayout: 'gallery',
    feeds: [
      { key: 'popular', label: '热门', options: FILTERS, layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery' },
      { key: 'latest', label: '最新', options: FILTERS, layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery' },
    ],
    searchHint: '搜索角色、作品名、模特或 Coser',
    searchFilters: FILTERS,
    settings: [
      {
        key: 'blockAI',
        type: 'select',
        label: '屏蔽 AI 图片',
        default: 'on',
        options: [
          { value: 'on', label: '开启' },
          { value: 'off', label: '关闭' },
        ],
      },
    ],
    browseLayout: 'grid',

    async filterOptions(req = {}) {
      if (String((req && req.filter) || '') !== 'category') return [];
      const values = (req && req.values) || {};
      return fetchCategories(this, values.rating || 'all');
    },

    async feed(key, req = {}) {
      if (key === 'latest') return fetchListing(this, req, (req && req.options) || {});
      if (key === 'popular') return fetchPopular(this, req, SITE.popular);
      throw Jmlis.error('CONFIG', '未知图片列表');
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      return fetchListing(this, req, (req && req.filters) || {}, { search: keyword });
    },

    async detail(id) {
      const { post, pages, entry } = await getPost(this, id);
      const groups = ['category', 'post_tag'].map((taxonomy) => {
        const isCat = taxonomy === 'category';
        return {
          namespace: isCat ? 'category' : 'tag',
          label: isCat ? '分类' : '标签',
          tags: terms(post, taxonomy).map((term) => ({
            name: stripHtml(term.name),
            keyword: '',
            filters: { [isCat ? 'category' : 'tag']: String(term.id) },
          })),
        };
      }).filter((g) => g.tags.length > 0);

      return {
        ...entry,
        url: hostAllowed(post.link) ? post.link : SITE.home,
        chapters: null,
        authors: [],
        description: stripHtml(post.excerpt && post.excerpt.rendered),
        tags: groups,
      };
    },

    async chapter(id) {
      const { pages } = await getPost(this, id);
      return { pages };
    },

    async comments(value, req = {}) {
      const raw = idValue(value);
      const id = /^[1-9]\d{0,14}$/.test(raw) ? raw : String((await getPost(this, raw)).post.id);
      const page = pageNumber(req && req.page);
      const parent = req && req.parentId ? numberFilter(req.parentId) : null;
      const params = { post: id, page, per_page: 20, parent: parent ? parent : 0 };

      const res = await this.http.get(SITE.api + '/comments', { params, timeout: 15000 });
      if (!isOk(res)) {
        const errBody = parseJsonSafe(res.body);
        if (res && res.status === 400 && errBody && errBody.code === 'rest_comment_invalid_page_number') {
          return { items: [], page, hasNext: false };
        }
        this.http.ensureOk(res);
      }
      const rows = parseJsonSafe(res.body);
      if (!Array.isArray(rows) || rows.some((c) => !c || !c.id || String(c.post) !== id || !c.content || typeof c.content.rendered !== 'string')) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }

      const replyCounts = new Map();
      if (!parent && rows.length) {
        try {
          const childRes = await this.http.get(SITE.api + '/comments', {
            params: { post: id, parent_exclude: 0, per_page: 100 },
            timeout: 12000,
          });
          if (isOk(childRes)) {
            const childRows = parseJsonSafe(childRes.body);
            if (Array.isArray(childRows)) {
              for (const r of childRows) {
                if (r && Number(r.parent) > 0) {
                  const pid = String(r.parent);
                  replyCounts.set(pid, (replyCounts.get(pid) || 0) + 1);
                }
              }
            }
          }
        } catch (_) {}
      }

      const items = [];
      for (const c of rows) {
        const body = htmlToPlainText(c.content.rendered);
        if (!body) continue;
        const cid = String(c.id);
        const replyCount = replyCounts.get(cid) || 0;
        const avatar = (c.author_avatar_urls && (c.author_avatar_urls['96'] || c.author_avatar_urls['48'])) || undefined;
        items.push({
          id: cid,
          author: {
            name: String(c.author_name || '匿名用户'),
            avatar,
          },
          body,
          date: c.date_gmt ? c.date_gmt + 'Z' : (c.date || ''),
          likes: 0,
          replyCount,
          repliesAvailable: replyCount > 0,
          replies: [],
        });
      }
      const totalPages = headersNumber(res, 'x-wp-totalpages');
      const total = headersNumber(res, 'x-wp-total');
      const out = {
        items,
        page,
        hasNext: totalPages !== null && page < totalPages,
      };
      if (total !== null) out.total = total;
      return out;
    },
  });
})();
