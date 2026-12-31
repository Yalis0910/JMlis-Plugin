(() => {
  const BASE = 'https://eroasmr.com';
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,199}$/;
  const CAT_RE = /^[a-z0-9-]{1,100}$/;
  const ALLOWED_EXTS = ['mp4', 'm3u8', 'mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac'];
  const MIME_FORMAT_MAP = {
    'application/x-mpegurl': 'hls',
    'application/vnd.apple.mpegurl': 'hls',
    'video/mp4': 'mp4',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/flac': 'flac',
    'audio/ogg': 'ogg',
    'audio/aac': 'aac',
  };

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

  function isPublicHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.home.arpa') ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
      host.includes(':')
    ) {
      return false;
    }
    return true;
  }

  function safeCover(raw) {
    const u = parseOriginUrl(raw, BASE);
    if (!u || u.protocol !== 'https:' || (u.port && u.port !== '443') || u.hash) return '';
    if (!isPublicHost(u.hostname)) return '';
    return u.href;
  }

  function formatDuration(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s)) return s;
    const iso = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(s);
    if (iso) {
      const h = Number(iso[1] || 0);
      const m = Number(iso[2] || 0);
      const sec = Number(iso[3] || 0);
      const total = h * 3600 + m * 60 + sec;
      if (total > 0) return formatDuration(total);
    }
    const total = Math.floor(Number(s));
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const ss = String(sec).padStart(2, '0');
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
    return `${m}:${ss}`;
  }

  function extFormat(u, mimeType) {
    const parts = String(u.pathname || '').split('.');
    const ext = parts.length > 1 ? parts.pop().toLowerCase() : '';
    if (ALLOWED_EXTS.includes(ext)) {
      return ext === 'm3u8' ? 'hls' : ext;
    }
    const mime = String(mimeType || '').split(';')[0].trim().toLowerCase();
    return MIME_FORMAT_MAP[mime] || '';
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
      const duration = durEl ? formatDuration(durEl.text()) : '';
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
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'asmr',
    language: 'en',
    color: '#6B5676',
    description: '真人 ASMR 视频，支持浏览和搜索',
    homepage: BASE,
    domains: ['eroasmr.com'],
    network: { mode: 'native', vpnHint: true },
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
      const titleEl = doc.selectFirst('h1.entry-title, h1.post-title, h1');
      const title = (titleMeta ? titleMeta.attr('content') : '') || (titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '');
      if (!title) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      const coverMeta = doc.selectFirst('meta[property="og:image"]');
      const cover = coverMeta ? safeCover(coverMeta.attr('content') || '') : '';
      const descMeta = doc.selectFirst('meta[property="og:description"], meta[name="description"]');
      const description = descMeta ? (descMeta.attr('content') || '') : '';

      const durEl = doc.selectFirst('.video-duration, meta[property="video:duration"], meta[itemprop="duration"]');
      const duration = durEl
        ? formatDuration(durEl.attr('content') || durEl.text())
        : '';

      const authors = [];
      const authorSeen = new Set();
      for (const el of doc.select('a[rel="author"], .author a, .video-actors a, .performers a, a[href*="/author/"], a[href*="/actor/"], a[href*="/channel/"], meta[name="author"]')) {
        const name = Jmlis.utils.collapseWhitespace(el.attr('content') || el.text());
        if (!name || authorSeen.has(name.toLowerCase())) continue;
        authorSeen.add(name.toLowerCase());
        authors.push(name);
      }

      const tags = [];
      const tagSeen = new Set();
      let category = '';
      for (const a of doc.select('a[href*="/video-category/"]')) {
        const u = parseOriginUrl(a.attr('href'), BASE);
        const m = u && u.origin === BASE ? /^\/video-category\/([a-z0-9-]{1,100})\/?$/.exec(u.pathname) : null;
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name) continue;
        if (!category) category = name;
        if (m && !tagSeen.has(name.toLowerCase())) {
          tagSeen.add(name.toLowerCase());
          tags.push({ name, filters: { category: m[1] } });
        }
      }
      for (const a of doc.select('a[rel="tag"], a[href*="/video-tag/"], a[href*="/tag/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || tagSeen.has(name.toLowerCase())) continue;
        tagSeen.add(name.toLowerCase());
        tags.push({ name, keyword: name });
      }

      const timeEl = doc.selectFirst('meta[property="article:published_time"], time[datetime], time, .entry-date, .post-date');
      const uploaded = timeEl
        ? Jmlis.utils.collapseWhitespace(timeEl.attr('content') || timeEl.attr('datetime') || timeEl.text())
        : '';

      const stats = {};
      const viewsEl = doc.selectFirst('.video-views, .views, .post-views, .view-count');
      const views = viewsEl ? Jmlis.utils.parseCount(viewsEl.text()) : 0;
      if (views > 0) stats.views = views;
      const likesEl = doc.selectFirst('.like-count, .likes-count, .votes-count');
      const likesText = likesEl ? Jmlis.utils.collapseWhitespace(likesEl.text()) : '';
      const likesCount = likesText ? Jmlis.utils.parseCount(likesText) : 0;
      if (likesCount > 0) stats.likes = likesCount;

      const related = parseCards(doc).filter((x) => x.id !== id).slice(0, 12);

      const out = {
        id,
        title,
        cover,
        description,
        url: `${BASE}/video/${id}/`,
        coverAspect: 16 / 9,
        chapters: null,
        singleChapterId: '_',
      };
      if (duration) out.duration = duration;
      if (authors.length) {
        out.authors = authors;
        out.authorSearch = { keyword: authors[0] };
      }
      if (category) out.category = category;
      if (tags.length) out.tags = tags;
      if (uploaded) {
        out.uploaded = uploaded;
        out.publishedAt = uploaded;
      }
      if (views > 0) out.views = views;
      if (likesText) out.likes = likesCount > 0 ? String(likesCount) : likesText;
      if (Object.keys(stats).length) out.stats = stats;
      if (related.length) out.related = related;
      return out;
    },

    async videos(workId) {
      const id = validId(workId);
      const doc = await fetchDoc(this, `/video/${id}/`, {});
      const sources = [];
      const seen = new Set();
      for (const el of doc.select('video source[src], video[src], audio source[src], audio[src]')) {
        const raw = el.attr('src');
        const u = parseOriginUrl(raw, BASE);
        if (!u || u.protocol !== 'https:' || (u.port && u.port !== '443') || !isPublicHost(u.hostname)) {
          continue;
        }
        const format = extFormat(u, el.attr('type'));
        if (!format || seen.has(u.href)) continue;
        seen.add(u.href);
        const labelRaw = String(
          el.attr('label') || el.attr('data-res') || el.attr('res') || el.attr('size') || '',
        ).trim();
        const quality = labelRaw || (sources.length === 0 ? '原画' : format.toUpperCase());
        sources.push({
          quality,
          label: quality,
          url: u.href,
          format,
          preferred: sources.length === 0,
          headers: { Referer: `${BASE}/video/${id}/` },
        });
      }
      if (!sources.length) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      return sources;
    },
  });
})();
