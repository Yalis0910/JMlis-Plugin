(() => {
  const BASE = 'https://www.camwhoresbay.com';
  const ID_RE = /^[1-9]\d{0,8}\/[a-z0-9-]+$/;
  const SORT_OPTIONS = [
    { value: '', label: '默认' },
    { value: 'post_date', label: '最新' },
    { value: 'video_viewed', label: '最多观看' },
    { value: 'rating', label: '评分最高' },
    { value: 'duration', label: '时长最长' },
  ];
  const VALID_SORTS = new Set(SORT_OPTIONS.map((x) => x.value));
  const SORT_FILTER = [
    {
      key: 'sort_by',
      label: '排序',
      default: '',
      options: SORT_OPTIONS,
    },
  ];

  function isPublicHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') || h.includes(':')) return false;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    return h.includes('.');
  }

  function publicHttpsUrl(value, base) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const u = Jmlis.url.parse(raw, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHostname(u.hostname)) return null;
    return u;
  }

  function videoPath(value) {
    const id = String(value || '');
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '录播不存在');
    return '/videos/' + id + '/';
  }

  async function fetchText(ctx, path) {
    const res = await ctx.http.get(BASE + path, {
      timeout: 15000,
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: BASE + '/' },
    });
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '录播请求失败', { statusCode: res.status });
    }
    return String(res.body || '');
  }

  function parseCount(text) {
    const raw = String(text || '').trim();
    if (!raw) return 0;
    const n = Jmlis.utils.parseCount(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function formatDuration(raw) {
    const s = Jmlis.utils.collapseWhitespace(raw || '');
    if (!s) return '';
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(s);
    if (m && (m[1] || m[2] || m[3])) {
      const h = Number(m[1] || 0);
      const min = Number(m[2] || 0);
      const sec = Number(m[3] || 0);
      const mm = String(min).padStart(2, '0');
      const ss = String(sec).padStart(2, '0');
      return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
    }
    return /^\d{1,3}:\d{2}(?::\d{2})?$/.test(s) ? s : '';
  }

  function isSiteHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h === 'camwhoresbay.com' || h.endsWith('.camwhoresbay.com');
  }

  function parseCard(a) {
    const img = a && a.selectFirst('img');
    if (!a || !img) return null;
    const url = Jmlis.url.parse(a.attr('href'), BASE);
    if (!url || !isSiteHost(url.hostname)) return null;
    const match = url.pathname.match(/^\/videos\/([1-9]\d{0,8})\/([a-z0-9-]+)\/?$/);
    if (!match) return null;
    const id = match[1] + '/' + match[2];
    const titleEl = a.selectFirst('.title, strong.title');
    const title = Jmlis.utils.collapseWhitespace(a.attr('title') || (titleEl ? titleEl.text() : '') || img.attr('alt') || '');
    if (!title) return null;
    const cover = publicHttpsUrl(img.attr('data-original') || img.attr('data-src') || img.attr('src'));
    const durEl = a.selectFirst('.duration');
    const duration = durEl ? formatDuration(durEl.text()) : '';
    const viewsEl = a.selectFirst('.views');
    const views = viewsEl ? parseCount(viewsEl.text()) : 0;
    const addedEl = a.selectFirst('.added');
    const uploaded = addedEl ? Jmlis.utils.collapseWhitespace(addedEl.text()) : '';
    const item = {
      id,
      title,
      cover: cover ? cover.href : '',
      coverAspect: 16 / 9,
      url: url.href,
      mediaType: 'video',
    };
    if (duration) item.duration = duration;
    if (views > 0) item.views = views;
    if (uploaded) item.uploaded = uploaded;
    return item;
  }

  function parseCardsFromContainer(doc, selector) {
    const root = selector ? (doc.selectFirst(selector) || doc) : doc;
    const seen = new Set();
    const out = [];
    for (const a of root.select('a.thumb[href*="/videos/"], .item a[href*="/videos/"]')) {
      const card = parseCard(a);
      if (card && !seen.has(card.id)) {
        seen.add(card.id);
        out.push(card);
      }
    }
    return out;
  }

  async function fetchList(ctx, path, keyword, page, sortBy) {
    const cleanSort = VALID_SORTS.has(String(sortBy || '')) ? String(sortBy || '') : '';
    let requestPath = path;
    if (keyword) {
      if (page > 1 || cleanSort) {
        const params = new URLSearchParams({
          mode: 'async',
          function: 'get_block',
          block_id: 'list_videos_videos_list_search_result',
          q: keyword,
          category_ids: '',
          sort_by: cleanSort,
          from_videos: String(page).padStart(2, '0'),
          from_albums: String(page).padStart(2, '0'),
        });
        requestPath += '?' + params.toString();
      }
    } else if (page > 1 || cleanSort) {
      const baseClean = path.endsWith('/') ? path : path + '/';
      if (page > 1) requestPath = `${baseClean}${page}/`;
      if (cleanSort) {
        requestPath += (requestPath.includes('?') ? '&' : '?') + 'sort_by=' + encodeURIComponent(cleanSort);
      }
    }
    const doc = await Jmlis.html.parse(await fetchText(ctx, requestPath));
    const items = parseCardsFromContainer(doc, null);
    if (!items.length && !doc.selectFirst('.pagination')) {
      const hasSkeleton = Boolean(doc.selectFirst('title, .header, .headline, .list-videos, .empty-content, form[action*="search"]'));
      if (keyword && hasSkeleton) {
        return { items: [], page, hasNext: false };
      }
      throw Jmlis.error('PARSE', '录播数据无效');
    }
    const hasNext = doc.select('.pagination a').some((a) => /next/i.test(a.text()));
    return { items, page, hasNext };
  }

  function extractKvsField(html, name) {
    const re = new RegExp(`\\b${name}\\s*:\\s*['"]([^'"]+)['"]`);
    const m = html.match(re);
    return m ? m[1].trim() : '';
  }

  function normalizeQuality(label, fallback) {
    const s = String(label || '').trim();
    const m = s.match(/(\d{3,4})\s*p?/i);
    if (m) return m[1];
    return fallback;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'camwhoresbay_recording',
    name: 'CamwhoresBay 亚洲录播',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'recording',
    language: 'en',
    color: '#c93443',
    description: '韩国、日本与中国主播录播，支持最新/热门/搜索、多清晰度 MP4/HLS 播放',
    homepage: 'https://www.camwhoresbay.com/',
    domains: ['camwhoresbay.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: BASE + '/' },
    idPattern: '^[1-9]\\d{0,8}/[a-z0-9-]+$',
    linkPatterns: ['camwhoresbay\\.com/videos/(([1-9]\\d{0,8})/[a-z0-9-]+)/?'],
    defaultFeed: 'korean',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'korean', label: '韩国', layout: 'grid', pagination: 'paged', options: SORT_FILTER },
      { key: 'japanese', label: '日本', layout: 'grid', pagination: 'paged', options: SORT_FILTER },
      { key: 'chinese', label: '中国', layout: 'grid', pagination: 'paged', options: SORT_FILTER },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'paged', options: SORT_FILTER },
      { key: 'popular', label: '热门', layout: 'grid', pagination: 'paged', options: SORT_FILTER },
    ],
    searchFilters: SORT_FILTER,

    async feed(key, req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const sortBy = String((req && req.options && req.options.sort_by) || '');
      if (key === 'korean' || key === 'japanese' || key === 'chinese') {
        return fetchList(this, '/search/' + key + '/', key, page, sortBy);
      }
      if (key === 'latest') {
        return fetchList(this, '/latest-updates/', '', page, sortBy);
      }
      if (key === 'popular') {
        return fetchList(this, '/most-popular/', '', page, sortBy);
      }
      throw Jmlis.error('CONFIG', '录播数据无效');
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim().slice(0, 80);
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const sortBy = String((req && req.filters && req.filters.sort_by) || '');
      return fetchList(this, '/search/' + encodeURIComponent(keyword).replace(/%20/g, '+') + '/', keyword, page, sortBy);
    },

    async detail(value) {
      const path = videoPath(value);
      const doc = await Jmlis.html.parse(await fetchText(this, path));
      const h1 = doc.selectFirst('h1');
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      if (!title) throw Jmlis.error('NOT_FOUND', '录播不存在');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const thumbMeta = doc.selectFirst('meta[itemprop="thumbnailUrl"]');
      const poster = (ogImg ? ogImg.attr('content') : '') || (thumbMeta ? thumbMeta.attr('content') : '');
      const cover = publicHttpsUrl(poster);
      const durMeta = doc.selectFirst('meta[itemprop="duration"], [itemprop="duration"]');
      const durFallback = !durMeta ? doc.selectFirst('.video-info .duration') : null;
      const duration = formatDuration(
        (durMeta && (durMeta.attr('content') || durMeta.text())) ||
        (durFallback ? durFallback.text() : '') ||
        '',
      );
      const descEl = doc.selectFirst('.info .item.full, [itemprop="description"], meta[property="og:description"]');
      const description = descEl
        ? Jmlis.utils.collapseWhitespace(descEl.attr('content') || descEl.text() || '')
        : '';
      const viewsMeta = doc.selectFirst('[itemprop="interactionCount"], .info .item em');
      let views = 0;
      for (const el of doc.select('.info .item')) {
        const txt = Jmlis.utils.collapseWhitespace(el.text());
        if (/views?\s*:?\s*[\d,.kmb]+/i.test(txt)) {
          views = parseCount(txt.replace(/.*views?\s*:?/i, ''));
        }
      }
      if (!views && viewsMeta) {
        views = parseCount(viewsMeta.attr('content') || viewsMeta.text());
      }
      const likesEl = doc.selectFirst('.rate-like .voters, .likes, .vote-like .count, .rating-container .voters');
      const likesNum = likesEl ? parseCount(likesEl.text()) : 0;
      const uploadMeta = doc.selectFirst('meta[itemprop="uploadDate"], [itemprop="uploadDate"]');
      let uploaded = uploadMeta ? Jmlis.utils.collapseWhitespace(uploadMeta.attr('content') || uploadMeta.text() || '') : '';
      if (!uploaded) {
        for (const el of doc.select('.info .item')) {
          const txt = Jmlis.utils.collapseWhitespace(el.text());
          const m = /(?:submitted|added|uploaded)\s*:?\s*(.+)/i.exec(txt);
          if (m) {
            uploaded = m[1].trim();
            break;
          }
        }
      }
      const authorEl = doc.selectFirst('a.model-link, .info a[href*="/models/"], .info a[href*="/members/"], .username a');
      const authorName = authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '';
      const seenTags = new Set();
      const tags = [];
      for (const el of doc.select('.info a[href*="/tags/"], .tags a, .info a[href*="/categories/"]')) {
        const name = Jmlis.utils.collapseWhitespace(el.text());
        const lower = name.toLowerCase();
        if (!name || seenTags.has(lower)) continue;
        seenTags.add(lower);
        tags.push({ name, keyword: name });
      }
      const currentId = String(value);
      const related = parseCardsFromContainer(doc, '.related-videos, #list_videos_related_videos')
        .filter((x) => x.id !== currentId);
      const out = {
        id: currentId,
        title,
        cover: cover ? cover.href : '',
        coverAspect: 16 / 9,
        url: BASE + path,
        mediaType: 'video',
        description,
        authors: authorName ? [authorName] : [],
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        related,
        chapters: null,
      };
      if (authorName) {
        out.author = { name: authorName, search: { keyword: authorName } };
        out.authorSearch = { keyword: authorName };
      }
      if (duration) out.duration = duration;
      if (uploaded) out.uploaded = uploaded;
      const stats = {};
      if (views > 0) {
        out.views = views;
        stats.views = views;
      }
      if (likesNum > 0) {
        out.likes = String(likesNum);
        stats.likes = likesNum;
      }
      if (Object.keys(stats).length) out.stats = stats;
      return out;
    },

    async videos(value) {
      const path = videoPath(value);
      const html = await fetchText(this, path);
      const candidates = [
        { urlKey: 'video_alt_url2', textKey: 'video_alt_url2_text', fallbackQ: '1080', fallbackLabel: '超清' },
        { urlKey: 'video_alt_url', textKey: 'video_alt_url_text', fallbackQ: '720', fallbackLabel: '高清' },
        { urlKey: 'video_url', textKey: 'video_url_text', fallbackQ: '480', fallbackLabel: '标清' },
      ];
      const sources = [];
      const seen = new Set();
      for (const cand of candidates) {
        let rawUrl = extractKvsField(html, cand.urlKey);
        if (!rawUrl) continue;
        // Skip KVS function/obfuscated pseudo-URLs that aren't http(s)
        if (/^function\//i.test(rawUrl)) continue;
        rawUrl = rawUrl.replace(/\\\//g, '/');
        const url = publicHttpsUrl(rawUrl, BASE + path);
        if (!url || seen.has(url.href)) continue;
        const labelRaw = extractKvsField(html, cand.textKey) || cand.fallbackLabel;
        const isHls = /\.m3u8(?:$|\?)/i.test(url.pathname + url.search);
        const isMp4 = /\.mp4\/?$/i.test(url.pathname) || /\/get_file\//i.test(url.pathname) || url.search.includes('rnd=') || url.search.includes('token=') || url.search.includes('sig=');
        if (!isHls && !isMp4 && !/^video/i.test(cand.urlKey)) continue;
        seen.add(url.href);
        sources.push({
          url: url.href,
          quality: normalizeQuality(labelRaw, cand.fallbackQ),
          format: isHls ? 'hls' : 'mp4',
          label: labelRaw,
          headers: { Referer: BASE + '/' },
        });
      }
      if (!sources.length) throw Jmlis.error('UNSUPPORTED', '录播暂不可用');
      sources.sort((a, b) => {
        const qa = /^\d+$/.test(a.quality) ? Number(a.quality) : 0;
        const qb = /^\d+$/.test(b.quality) ? Number(b.quality) : 0;
        return qb - qa;
      });
      sources[0].preferred = true;
      return sources;
    },
  });
})();
