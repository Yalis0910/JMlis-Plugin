(() => {
  const BASE = 'https://rule34video.com';
  const ALLOWED_GROUPS = new Set([
    'body', 'positions', 'moments', 'camera', 'motion',
    'sizes', 'style', 'characters', 'categories', 'other',
  ]);
  const ALLOWED_SORTS = new Set(['', 'post_date', 'video_viewed', 'rating', 'duration']);
  const RECENT_BLOCK = 'custom_list_videos_most_recent_videos';
  const SEARCH_BLOCK = 'custom_list_videos_videos_list_search';
  const CATALOG_TTL_MS = 10 * 60 * 1000;
  const catalogCache = Jmlis.utils.lruMap(30);

  function decodeEntities(raw) {
    return String(raw == null ? '' : raw)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const cp = parseInt(hex, 16);
        return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);/g, (_, n) => {
        const cp = Number(n);
        return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
      });
  }

  function htmlToPlainText(rawHtml) {
    const s = String(rawHtml == null ? '' : rawHtml)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    return decodeEntities(s)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isPublicHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') || /^[\d.]+$/.test(h)) return false;
    return h.includes('.');
  }

  function publicUrl(raw, base) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHostname(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function siteUrl(raw, base) {
    const u = publicUrl(raw, base || BASE);
    if (!u) return null;
    const host = u.hostname.toLowerCase();
    if (host !== 'rule34video.com' && !host.endsWith('.rule34video.com')) return null;
    return u;
  }

  function validId(value) {
    const id = String(value == null ? '' : value);
    if (!/^\d{1,12}\/[a-z0-9-]{1,240}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return id;
  }

  async function loadCatalog(ctx, group, offset = 0) {
    if (!ALLOWED_GROUPS.has(group) || !Number.isInteger(offset) || offset < 0 || offset > 100000 || offset % 100 !== 0) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const cacheKey = `${group}:${offset}`;
    const cached = catalogCache.get(cacheKey);
    if (cached && Date.now() - cached.time < CATALOG_TTL_MS) return cached.data;
    const data = await ctx.http.json(`${BASE}/tag_wiki.php`, {
      params: { action: 'tags', view: 'group', g: group, offset, limit: 100 },
    });
    if (
      !data ||
      data.status !== 'ok' ||
      !Array.isArray(data.items) ||
      !Array.isArray(data.groups) ||
      !Number.isInteger(data.total) ||
      data.total < 0
    ) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    catalogCache.set(cacheKey, { time: Date.now(), data });
    return data;
  }

  async function fetchPage(ctx, url) {
    if (!siteUrl(url)) throw Jmlis.error('CONFIG', '视频列表地址无效');
    const res = ctx.http.ensureOk(await ctx.http.get(url));
    const finalParsed = siteUrl(res.url || url);
    if (!finalParsed) throw Jmlis.error('BLOCKED', '访问受限');
    const html = String(res.body || '');
    const doc = await Jmlis.html.parse(html);
    return { html, doc, url: finalParsed.href };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const a of doc.select('a.th[href]')) {
      const u = siteUrl(a.attr('href'));
      const m = u ? /^\/video\/(\d{1,12}\/[a-z0-9-]{1,240})\/$/.exec(u.pathname) : null;
      if (!m || seen.has(m[1])) continue;
      const titleEl = a.selectFirst('.thumb_title');
      const title = Jmlis.utils.collapseWhitespace((titleEl ? titleEl.text() : '') || a.attr('title'));
      if (!title) continue;
      const img = a.selectFirst('img');
      const coverObj = img
        ? publicUrl(img.attr('data-rd-src') || img.attr('data-src') || img.attr('src'))
        : null;
      const timeEl = a.selectFirst('.time');
      seen.add(m[1]);
      items.push({
        id: m[1],
        title,
        cover: coverObj ? coverObj.href : '',
        coverAspect: 16 / 9,
        duration: timeEl ? Jmlis.utils.collapseWhitespace(timeEl.text()) : '',
        url: u.href,
        mediaKind: 'video',
      });
    }
    return items;
  }

  function findNextCursor(doc, base, nextNum, keyword) {
    const expectedBlock = keyword === undefined ? RECENT_BLOCK : SEARCH_BLOCK;
    for (const a of doc.select('.pagination a[data-parameters]')) {
      const raw = a.attr('data-parameters');
      const params = {};
      for (const part of raw.split(';')) {
        const idx = part.indexOf(':');
        if (idx < 1) continue;
        const val = part.slice(idx + 1);
        for (const k of part.slice(0, idx).split('+')) {
          if (k) params[k] = val;
        }
      }
      const fromVideos = Number(params.from_videos);
      const from = Number(params.from);
      if (fromVideos !== nextNum && from !== nextNum) continue;
      if (keyword !== undefined) {
        let qVal = String(params.q || '').replace(/\+/g, ' ');
        try { qVal = decodeURIComponent(qVal); } catch (_) {}
        if (qVal !== keyword) continue;
      }
      const block = a.attr('data-block-id');
      if (block !== expectedBlock) continue;
      const u = siteUrl(base);
      if (!u) continue;
      const qsObj = { mode: 'async', function: 'get_block', block_id: block };
      for (const k of Object.keys(params)) qsObj[k] = params[k];
      return `${u.origin}${u.pathname}?${Jmlis.url.buildQuery(qsObj)}`;
    }
    return null;
  }

  async function fetchListing(ctx, req, keyword) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const sort = String((req && req.filters && req.filters.sort) || '');
    if (!ALLOWED_SORTS.has(sort)) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const base = keyword === undefined
      ? `${BASE}/?sort_by=rating`
      : `${BASE}/search/?q=${encodeURIComponent(keyword)}${sort ? `&sort_by=${encodeURIComponent(sort)}` : ''}`;
    let url = base;
    if (page > 1) {
      const u = siteUrl(req && req.cursor);
      const baseParsed = siteUrl(base);
      const expectedBlock = keyword === undefined ? RECENT_BLOCK : SEARCH_BLOCK;
      const expectedSort = keyword === undefined ? 'rating' : sort;
      const actualQ = u ? u.searchParams.get('q') : null;
      const expectedQ = keyword === undefined ? null : keyword;
      const fromVideos = u ? Number(u.searchParams.get('from_videos')) : NaN;
      const from = u ? Number(u.searchParams.get('from')) : NaN;
      if (
        !u || !baseParsed ||
        u.pathname !== baseParsed.pathname ||
        actualQ !== expectedQ ||
        u.searchParams.get('mode') !== 'async' ||
        u.searchParams.get('function') !== 'get_block' ||
        u.searchParams.get('block_id') !== expectedBlock ||
        (u.searchParams.get('sort_by') || '') !== expectedSort ||
        (fromVideos !== page && from !== page)
      ) {
        throw Jmlis.error('CONFIG', '分页链接无效');
      }
      url = u.href;
    }
    const result = await fetchPage(ctx, url);
    const items = parseCards(result.doc);
    const cursor = findNextCursor(result.doc, result.url, page + 1, keyword);
    return { items, page, hasNext: Boolean(cursor), cursor };
  }

  async function fetchPathFeed(ctx, basePath, req) {
    const page = Number(req && req.page !== undefined ? req.page : 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const path = `${basePath}${page > 1 ? `${page}/` : ''}`;
    const { doc, url } = await fetchPage(ctx, `${BASE}${path}`);
    const parsedFinal = siteUrl(url);
    if (!parsedFinal || parsedFinal.pathname !== path) {
      throw Jmlis.error('PARSE', '视频列表地址无效');
    }
    const items = parseCards(doc);
    if (!items.length && page === 1) {
      throw Jmlis.error('PARSE', '视频列表地址无效');
    }
    const next = doc.select('.pagination a, a[rel="next"]').some((a) => {
      const href = a.attr('href');
      const target = href ? siteUrl(href) : null;
      if (target && target.pathname === `${basePath}${page + 1}/`) return true;
      const params = a.attr('data-parameters') || '';
      return params.split(';').some((part) => /^(?:from|from_videos):\d+$/.test(part) && Number(part.split(':')[1]) === page + 1);
    });
    return { items, page, hasNext: items.length > 0 && next };
  }

  function extractJsonLd(html) {
    const out = [];
    const re = /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(String(html || '')))) {
      try {
        out.push(JSON.parse(m[1].trim()));
      } catch (_) {}
    }
    return out;
  }

  function parseVideos(html, referer) {
    const values = new Map();
    const re = /\b(video_(?:alt_)?url\d*(?:_text)?):\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(html))) {
      values.set(m[1], decodeEntities(m[2]));
    }
    const out = [];
    const seen = new Set();
    for (const [key, value] of values) {
      if (key.endsWith('_text')) continue;
      const u = publicUrl(value);
      const quality = parseInt(values.get(`${key}_text`) || '', 10);
      if (
        !u ||
        !/\/get_file\/.+\.mp4\/?$/i.test(u.pathname) ||
        !Number.isInteger(quality) ||
        quality < 1 ||
        quality > 4320 ||
        seen.has(quality)
      ) {
        continue;
      }
      seen.add(quality);
      out.push({
        quality,
        label: `${quality}P`,
        format: 'mp4',
        url: u.href,
        headers: { Referer: referer },
      });
    }
    out.sort((a, b) => b.quality - a.quality);
    if (out.length) out[0].preferred = true;
    return out;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'rule34video',
    name: 'Rule34Video',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'anime',
    language: 'en',
    color: '#88AA44',
    description: '同人动画与游戏角色短片，支持评分榜、搜索和多清晰度 MP4',
    homepage: BASE,
    domains: ['rule34video.com'],
    network: { mode: 'native', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['rule34video\\.com/video/(\\d+/[a-z0-9-]+)/'],
    idPattern: '^\\d{1,12}/[a-z0-9-]{1,240}$',
    defaultFeed: 'rating',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'rating', label: '排行', layout: 'grid', pagination: 'paged' },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'paged' },
      { key: 'popular', label: '热门', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'group', label: '分类', default: 'categories', dynamic: true, options: [] },
          { key: 'range', label: '索引', default: '0', dynamic: true, dependsOn: ['group'], options: [] },
          { key: 'category', label: '标签', default: '', dynamic: true, dependsOn: ['group', 'range'], options: [] },
        ],
      },
    ],
    searchHint: '搜索同人动画、角色或标签',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: '',
        options: [
          { value: '', label: '相关度' },
          { value: 'post_date', label: '最新' },
          { value: 'video_viewed', label: '最多观看' },
          { value: 'rating', label: '评分' },
          { value: 'duration', label: '时长' },
        ],
      },
    ],

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories') return [];
      const group = String((req.values && req.values.group) || 'categories');
      const offset = Number((req.values && req.values.range) || 0);
      const data = await loadCatalog(this, group, req.filter === 'category' ? offset : 0);
      if (req.filter === 'group') {
        return data.groups.map((x) => ({ value: x.slug, label: x.name }));
      }
      if (req.filter === 'range') {
        const count = Math.ceil(data.total / 100);
        return Array.from({ length: count }, (_, i) => ({
          value: String(i * 100),
          label: `${i * 100 + 1}–${Math.min((i + 1) * 100, data.total)}`,
        }));
      }
      if (req.filter !== 'category') return [];
      return [
        { value: '', label: '全部' },
        ...data.items
          .filter((x) => /^(?:\/categories\/|\/tags\/)[a-z0-9-]+\/$/.test(String(x && x.url)) && x.n)
          .map((x) => ({ value: x.url, label: x.n })),
      ];
    },

    async feed(key, req = {}) {
      if (key === 'latest') return fetchPathFeed(this, '/latest-updates/', req);
      if (key === 'popular') return fetchPathFeed(this, '/most-popular/', req);
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (!category) return fetchListing(this, req, undefined);
        if (!/^\/(?:categories|tags)\/[a-z0-9-]{1,240}\/$/.test(category)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        const page = Math.max(1, Math.floor(Number(req.page) || 1));
        const { doc } = await fetchPage(this, `${BASE}${category}${page > 1 ? `${page}/` : ''}`);
        const next = doc.select('.pagination a[href], a[rel="next"]').some((a) => {
          const target = siteUrl(a.attr('href'));
          return target && target.pathname === `${category}${page + 1}/`;
        });
        return { items: parseCards(doc), page, hasNext: next };
      }
      if (key !== 'rating') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      return fetchListing(this, req, undefined);
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      return fetchListing(this, req, keyword);
    },

    async detail(value) {
      const id = validId(value);
      const url = `${BASE}/video/${id}/`;
      const { html, doc } = await fetchPage(this, url);
      const h1 = doc.selectFirst('h1.title_video, h1');
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      let coverRaw = ogImg ? ogImg.attr('content') : '';
      if (!coverRaw) {
        for (const data of extractJsonLd(html)) {
          if (data && data['@type'] === 'VideoObject') {
            coverRaw = Array.isArray(data.thumbnailUrl) ? data.thumbnailUrl[0] : data.thumbnailUrl;
            break;
          }
        }
      }
      const coverObj = publicUrl(coverRaw);
      if (!title) {
        throw Jmlis.error('NOT_FOUND', '影片不存在');
      }
      return {
        id,
        title,
        cover: coverObj ? coverObj.href : '',
        coverAspect: 16 / 9,
        url,
        chapters: null,
        singleChapterId: id,
        mediaKind: 'video',
        tags: [],
        authors: [],
        related: parseCards(doc).filter((x) => x.id !== id),
      };
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId || (req.sort && req.sort !== 'default')) {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      if (page > 1) return { items: [], page, hasNext: false };
      const url = `${BASE}/video/${id}/`;
      const { doc } = await fetchPage(this, url);
      const area = doc.selectFirst('#video_comments_video_comments_items');
      if (!area) throw Jmlis.error('PARSE', '评论数据无效');
      const items = [];
      const seen = new Set();
      for (const row of area.select('[data-comment-id]')) {
        const cid = row.attr('data-comment-id');
        if (!cid || seen.has(cid)) continue;
        const bodyEl = row.selectFirst('.coment-text');
        const body = bodyEl ? htmlToPlainText(bodyEl.innerHtml()) : '';
        if (!body) continue;
        const authorEl = row.selectFirst('.comment-info .inner > a');
        const avatarEl = row.selectFirst('.user-logo img');
        const dateEl = row.selectFirst('.date');
        const authorUrl = authorEl ? publicUrl(authorEl.attr('href'), url) : null;
        const avatarUrl = avatarEl ? publicUrl(avatarEl.attr('src'), url) : null;
        seen.add(cid);
        items.push({
          id: cid,
          author: {
            name: authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '',
            url: authorUrl ? authorUrl.href : '',
            avatar: avatarUrl ? avatarUrl.href : '',
          },
          body,
          date: dateEl ? Jmlis.utils.collapseWhitespace(dateEl.text()) : '',
          likes: 0,
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        });
      }
      const countEl = doc.selectFirst('#tab_comments .vp-h small');
      if (!items.length && (!countEl || Jmlis.utils.collapseWhitespace(countEl.text()) !== '0')) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      return { items, page, hasNext: false };
    },

    async videos(value) {
      const referer = `${BASE}/video/${validId(value)}/`;
      const { html } = await fetchPage(this, referer);
      const list = parseVideos(html, referer);
      if (!list.length) {
        throw Jmlis.error('UNSUPPORTED', '此影片没有可用的 MP4 清晰度');
      }
      return list;
    },
  });
})();
