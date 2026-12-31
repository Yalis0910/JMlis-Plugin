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
        mediaType: 'video',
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

  function formatDuration(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s)) return s;
    let total = 0;
    const iso = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(s);
    if (iso && (iso[1] || iso[2] || iso[3] || iso[4])) {
      total =
        (Number(iso[1]) || 0) * 86400 +
        (Number(iso[2]) || 0) * 3600 +
        (Number(iso[3]) || 0) * 60 +
        Math.floor(Number(iso[4]) || 0);
    } else if (/^\d+(?:\.\d+)?$/.test(s)) {
      total = Math.floor(Number(s));
    } else {
      return '';
    }
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    const ss = String(sec).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function parseQualityRank(rawText) {
    const t = String(rawText || '').trim();
    if (/\b(?:4k|uhd)\b/i.test(t)) return 2160;
    if (/\b(?:2k|qhd)\b/i.test(t)) return 1440;
    if (/\b(?:full\s*hd|fhd)\b/i.test(t)) return 1080;
    if (/\bhd\b/i.test(t)) return 720;
    const n = parseInt(t, 10);
    return Number.isInteger(n) && n >= 1 && n <= 4320 ? n : 0;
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
      if (!u) continue;
      const isHls = /\.m3u8$/i.test(u.pathname);
      const isMp4 = /\.mp4\/?$/i.test(u.pathname);
      if (!isHls && !isMp4) continue;
      const rawLabel = String(values.get(`${key}_text`) || '').trim();
      const rank = parseQualityRank(rawLabel) || (isHls ? 720 : 0);
      if (!rank || seen.has(rank)) continue;
      seen.add(rank);
      out.push({
        _rank: rank,
        quality: String(rank),
        label: rawLabel || `${rank}P`,
        format: isHls ? 'hls' : 'mp4',
        url: u.href,
        headers: { Referer: referer },
      });
    }
    if (!out.length) {
      for (const data of extractJsonLd(html)) {
        if (data && data['@type'] === 'VideoObject' && typeof data.contentUrl === 'string') {
          const u = publicUrl(data.contentUrl);
          if (u && /\.(?:m3u8|mp4)\/?$/i.test(u.pathname)) {
            const isHls = /\.m3u8$/i.test(u.pathname);
            out.push({
              _rank: 0,
              quality: '0',
              label: isHls ? 'HLS' : '默认',
              format: isHls ? 'hls' : 'mp4',
              url: u.href,
              headers: { Referer: referer },
            });
            break;
          }
        }
      }
    }
    out.sort((a, b) => b._rank - a._rank);
    return out.map((entry, idx) => {
      const item = {
        quality: entry.quality,
        label: entry.label,
        format: entry.format,
        url: entry.url,
        headers: entry.headers,
      };
      if (idx === 0) item.preferred = true;
      return item;
    });
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'rule34video',
    name: 'Rule34Video',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'anime',
    language: 'en',
    color: '#88AA44',
    description: '同人动画与游戏角色短片，支持评分榜、搜索和多清晰度 MP4',
    homepage: BASE,
    domains: ['rule34video.com'],
    network: { mode: 'native', vpnHint: true },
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
          .filter((x) => /^(?:\/categories\/|\/tags\/|\/models\/)[a-z0-9-]+\/$/.test(String(x && x.url)) && x.n)
          .map((x) => ({ value: x.url, label: x.n })),
      ];
    },

    async feed(key, req = {}) {
      if (key === 'latest') return fetchPathFeed(this, '/latest-updates/', req);
      if (key === 'popular') return fetchPathFeed(this, '/most-popular/', req);
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (!category) return fetchPathFeed(this, '/most-popular/', req);
        if (!/^\/(?:categories|tags|models)\/[a-z0-9-]{1,240}\/$/.test(category)) {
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
      let videoLd = null;
      for (const data of extractJsonLd(html)) {
        if (data && data['@type'] === 'VideoObject') {
          videoLd = data;
          break;
        }
        if (data && Array.isArray(data['@graph'])) {
          const found = data['@graph'].find((n) => n && n['@type'] === 'VideoObject');
          if (found) {
            videoLd = found;
            break;
          }
        }
      }
      const h1 = doc.selectFirst('h1.title_video, h1');
      const title = (h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '') ||
        (videoLd && typeof videoLd.name === 'string' ? Jmlis.utils.collapseWhitespace(videoLd.name) : '');
      if (!title) {
        throw Jmlis.error('NOT_FOUND', '影片不存在');
      }
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      let coverRaw = ogImg ? ogImg.attr('content') : '';
      if (!coverRaw && videoLd) {
        coverRaw = Array.isArray(videoLd.thumbnailUrl) ? videoLd.thumbnailUrl[0] : videoLd.thumbnailUrl;
      }
      const coverObj = publicUrl(coverRaw);

      const descEl = doc.selectFirst('.info .item.description, .video_description, .desc, [itemprop="description"]');
      const metaDesc = doc.selectFirst('meta[name="description"], meta[property="og:description"]');
      const description = htmlToPlainText(
        (descEl ? descEl.innerHtml() : '') ||
        (videoLd && typeof videoLd.description === 'string' ? videoLd.description : '') ||
        (metaDesc ? metaDesc.attr('content') : '')
      );

      const durEl = doc.selectFirst('.item .time, [itemprop="duration"], .video-duration');
      const duration = formatDuration(
        (videoLd && videoLd.duration) ||
        (durEl ? (durEl.attr('content') || durEl.text()) : '')
      );

      const uploadedEl = doc.selectFirst('[itemprop="uploadDate"], .item_info .added, .info .added');
      const uploaded = Jmlis.utils.collapseWhitespace(
        (videoLd && (videoLd.uploadDate || videoLd.datePublished)) ||
        (uploadedEl ? (uploadedEl.attr('content') || uploadedEl.text()) : '')
      );

      let views = 0;
      if (videoLd && videoLd.interactionStatistic) {
        const statsList = Array.isArray(videoLd.interactionStatistic)
          ? videoLd.interactionStatistic
          : [videoLd.interactionStatistic];
        for (const st of statsList) {
          if (st && st.userInteractionCount != null) {
            const c = Number(st.userInteractionCount);
            if (Number.isFinite(c) && c > 0) {
              if (!st.interactionType || /WatchAction/i.test(String(st.interactionType))) {
                views = Math.floor(c);
                break;
              }
            }
          }
        }
      }
      if (!views) {
        const viewsEl = doc.selectFirst('.item_info .views, .views, .video-views, [itemprop="interactionCount"]');
        if (viewsEl) {
          const parsed = Jmlis.utils.parseCount(viewsEl.attr('content') || viewsEl.text());
          if (Number.isFinite(parsed) && parsed > 0) views = parsed;
        }
      }

      let likesNum = 0;
      let likesStr = '';
      const likeEl = doc.selectFirst('.voters, .rating .voters, .rate_like .count, #rating_text, .likes');
      if (likeEl) {
        const txt = Jmlis.utils.collapseWhitespace(likeEl.text());
        const pct = /\d{1,3}%/.exec(txt);
        const cnt = Jmlis.utils.parseCount(txt);
        if (pct) {
          likesStr = pct[0];
        } else if (Number.isFinite(cnt) && cnt > 0) {
          likesNum = cnt;
          likesStr = String(cnt);
        }
      }

      const commentsEl = doc.selectFirst('#tab_comments .vp-h small');
      const commentsCount = commentsEl ? Jmlis.utils.parseCount(commentsEl.text()) : 0;

      const authors = [];
      const seenAuthors = new Set();
      for (const a of doc.select('.row_spacer .item a[href*="/models/"], .item a[href*="/members/"], .info a[href*="/models/"], .info a[href*="/members/"], .uploaded_by a, a.item_name[href*="/models/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || seenAuthors.has(name)) continue;
        seenAuthors.add(name);
        authors.push(name);
      }

      const tagGroups = [];
      const groupBuckets = [
        { namespace: 'artist', label: '作者/角色', selector: 'a[href*="/models/"]' },
        { namespace: 'category', label: '分类', selector: 'a[href*="/categories/"]' },
        { namespace: 'tag', label: '标签', selector: 'a[href*="/tags/"]' },
      ];
      for (const bucket of groupBuckets) {
        const list = [];
        const seen = new Set();
        for (const a of doc.select(bucket.selector)) {
          const name = Jmlis.utils.collapseWhitespace(a.text());
          if (!name || seen.has(name)) continue;
          seen.add(name);
          list.push({ name, keyword: name });
        }
        if (list.length) {
          tagGroups.push({ namespace: bucket.namespace, label: bucket.label, tags: list });
        }
      }

      const stats = {};
      if (views > 0) stats.views = views;
      if (likesNum > 0) stats.likes = likesNum;
      else if (likesStr) stats.likes = likesStr;
      if (Number.isFinite(commentsCount) && commentsCount > 0) stats.comments = commentsCount;

      const detail = {
        id,
        title,
        cover: coverObj ? coverObj.href : '',
        coverAspect: 16 / 9,
        url,
        description,
        chapters: null,
        singleChapterId: id,
        mediaType: 'video',
        tags: tagGroups,
        authors,
        authorSearch: authors.length ? { keyword: authors[0] } : null,
        related: parseCards(doc).filter((x) => x.id !== id),
      };
      if (duration) detail.duration = duration;
      if (uploaded) detail.uploaded = uploaded;
      if (views > 0) detail.views = views;
      if (likesStr) detail.likes = likesStr;
      if (Object.keys(stats).length) detail.stats = stats;
      return detail;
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
      const countEl = doc.selectFirst('#tab_comments .vp-h small');
      const countRaw = countEl ? Jmlis.utils.collapseWhitespace(countEl.text()) : '';
      const parsedCount = countRaw ? Jmlis.utils.parseCount(countRaw) : 0;
      if (!area) {
        if (countEl && (!Number.isFinite(parsedCount) || parsedCount === 0)) {
          return { items: [], page, hasNext: false, total: 0 };
        }
        throw Jmlis.error('PARSE', '评论数据无效');
      }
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
      if (!items.length && countEl && Number.isFinite(parsedCount) && parsedCount > 0) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      return {
        items,
        page,
        hasNext: false,
        total: Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : items.length,
      };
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
