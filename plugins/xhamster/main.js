(() => {
  const BASE = 'https://xhamster.com';
  const ORIGIN = 'https://xhamster.com';
  const DOMAIN = 'xhamster.com';
  const XHAMSTER_VIDEO_ID = '(?:[A-Za-z0-9][A-Za-z0-9_%.-]*-[A-Za-z0-9]{1,32}|xh[A-Za-z0-9]{5,8}|[0-9]{6,10})';
  const ID_RE = new RegExp('^' + XHAMSTER_VIDEO_ID + '$');

  function isPublicHost(host) {
    const h = String(host || '').trim().toLowerCase();
    if (!h) return false;
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') && h.endsWith(']')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    return true;
  }

  function safeHttps(raw, base = BASE) {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s) return '';
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    if (!isPublicHost(u.hostname)) return '';
    return u.href;
  }

  function parseSiteUrl(raw, base = BASE) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const h = String(u.hostname || '').toLowerCase();
    if (h !== DOMAIN && !h.endsWith('.' + DOMAIN)) return null;
    return u;
  }

  function validId(value) {
    const id = String(value || '');
    if (id.length > 500 || !ID_RE.test(id)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    let decoded;
    try {
      decoded = decodeURIComponent(id);
    } catch (_) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    if (/[\\/\x00-\x1f\x7f]/.test(decoded)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return id;
  }

  function itemId(value) {
    const u = parseSiteUrl(value, BASE);
    if (!u) return '';
    const path = u.pathname.replace(/\/$/, '');
    if (!path.startsWith('/videos/')) return '';
    try {
      return validId(path.slice('/videos/'.length));
    } catch (_) {
      return '';
    }
  }

  function formatDuration(value) {
    const seconds = Math.floor(Number(value));
    if (!Number.isFinite(seconds) || seconds <= 0) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return seconds >= 3600
      ? `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
      : `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  }

  function pageNumber(value) {
    const page = value == null ? 1 : Number(value);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    return page;
  }

  function parseItems(rows) {
    const items = [];
    const seen = new Set();
    for (const row of rows) {
      if (!row || row.videoType !== 'video') continue;
      const id = itemId(row.pageURL);
      const title = typeof row.title === 'string' ? row.title.trim() : '';
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);
      const item = {
        id,
        title,
        cover: safeHttps(row.thumbURL || row.imageURL, BASE),
        coverAspect: 16 / 9,
        url: `${BASE}/videos/${id}`,
        duration: formatDuration(row.duration),
      };
      if (Number.isFinite(row.views) && row.views >= 0) item.views = row.views;
      items.push(item);
    }
    if (rows.length && !items.length) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    return items;
  }

  // 首字节选择站点的字节流算法，随后四字节是小端种子。
  function decodeHex(value) {
    if (
      typeof value !== 'string' ||
      value.length < 12 ||
      value.length > 10000 ||
      value.length % 2 ||
      !/^[0-9a-f]+$/i.test(value)
    ) {
      return '';
    }
    const byte = (index) => parseInt(value.slice(index * 2, index * 2 + 2), 16);
    const algorithm = byte(0);
    let state = (byte(1) | (byte(2) << 8) | (byte(3) << 16) | (byte(4) << 24)) | 0;
    if (algorithm < 1 || algorithm > 7) return '';
    let output = '';
    for (let i = 5; i < value.length / 2; i++) {
      let n;
      if (algorithm === 1) {
        n = state = (Math.imul(state, 1664525) + 1013904223) | 0;
      } else if (algorithm === 2) {
        n = state ^ (state << 13);
        n ^= n >>> 17;
        n ^= n << 5;
        state = n;
      } else if (algorithm === 3) {
        state = (state + 0x9e3779b9) | 0;
        n = state ^ (state >>> 16);
        n = Math.imul(n, 0x85ebca77);
        n ^= n >>> 13;
        n = Math.imul(n, 0xc2b2ae3d);
        n ^= n >>> 16;
      } else if (algorithm === 4) {
        state = (state + 0x6d2b79f5) | 0;
        n = (((state << 7) | (state >>> 25)) + 0x9e3779b9) | 0;
        n ^= n >>> 11;
        n = Math.imul(n, 0x27d4eb2d);
      } else if (algorithm === 5) {
        n = state ^ (state << 7);
        n ^= n >>> 9;
        n ^= n << 8;
        n = state = (n + 0xa5a5a5a5) | 0;
      } else if (algorithm === 6) {
        state = (Math.imul(state, 0x2c9277b5) + 0xac564b05) | 0;
        n = (state ^ (state >>> 18)) >>> ((state >>> 27) & 31);
      } else {
        state = (state + 0x9e3779b9) | 0;
        n = Math.imul(state ^ (state << 5), 0x7feb352d);
        n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
      }
      output += String.fromCharCode(byte(i) ^ (n & 255));
    }
    return output;
  }

  function mediaUrl(value) {
    if (typeof value !== 'string') return '';
    let text = value;
    if (/^[0-9a-f]+$/i.test(text)) {
      text = decodeHex(text);
    } else {
      const parsed = Jmlis.url.parse(text, BASE);
      if (!parsed) return '';
      const match = /^\/([0-9a-f]{12,})([/,].+)$/.exec(parsed.pathname);
      if (match) {
        const prefix = decodeHex(match[1]);
        if (!prefix) return '';
        parsed.pathname = '/' + prefix + match[2];
        text = parsed.href;
      }
    }
    const check = Jmlis.url.parse(text, BASE);
    if (!check || check.hash) return '';
    const safe = safeHttps(check.href, BASE);
    if (!safe) return '';
    const finalU = Jmlis.url.parse(safe, BASE);
    return finalU && !finalU.hash && /\.(?:m3u8|mp4)$/i.test(finalU.pathname) ? finalU.href : '';
  }

  async function getPage(ctx, url) {
    if (!parseSiteUrl(url, BASE)) throw Jmlis.error('CONFIG', '视频列表地址无效');
    const res = await ctx.http.get(url, { timeout: 30000 });
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `成人视频请求失败 (HTTP ${res.status})`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '成人视频详情解析失败');
    let script = '';
    const tagMatch = /<script[^>]*\bid=["']initials-script["'][^>]*>([\s\S]*?)<\/script>/i.exec(body);
    if (tagMatch) {
      script = tagMatch[1];
    } else {
      const doc = await Jmlis.html.parse(body);
      const scriptEl = doc.selectFirst('#initials-script');
      if (scriptEl && scriptEl.__raw && Array.isArray(scriptEl.__raw.c)) {
        script = scriptEl.__raw.c.filter((c) => typeof c === 'string').join('');
      }
    }
    const match = /^\s*window\.initials\s*=\s*([\s\S]+?)\s*;\s*$/.exec(script);
    let data;
    try {
      data = JSON.parse(match ? match[1] : '');
    } catch (_) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    const finalParsed = parseSiteUrl(res.url || url, url);
    return { data, url: finalParsed ? finalParsed.href : String(res.url || url) };
  }

  async function listing(ctx, url, page, isSearch) {
    const { data } = await getPage(ctx, url);
    const rows = isSearch
      ? (data.searchResult && data.searchResult.videoThumbProps)
      : (data.layoutPage && data.layoutPage.videoListProps && data.layoutPage.videoListProps.videoThumbProps);
    if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '成人视频详情解析失败');
    let current;
    let last;
    let hasNext;
    if (isSearch) {
      const pagination = data.pagination;
      if (!pagination && !rows.length && data.searchResult && typeof data.searchResult.emptyMessageProp === 'string') {
        return { items: [], page, hasNext: false };
      }
      current = Number(pagination && pagination.active);
      last = Number(pagination && pagination.maxPages);
      const next = Number((pagination && pagination.next) || 0);
      if (!Number.isSafeInteger(next) || (next && next !== page + 1)) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
      hasNext = next === page + 1;
    } else {
      const pagination = (data.layoutPage && data.layoutPage.paginationProps) ||
        (data.layout && data.layout.layoutBottomMobileProps && data.layout.layoutBottomMobileProps.paginationProps);
      current = Number(pagination && pagination.currentPageNumber);
      last = Number(pagination && pagination.lastPageNumber);
      hasNext = page < last;
    }
    if (!Number.isSafeInteger(current) || current !== page || !Number.isSafeInteger(last) || last < page) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    return { items: parseItems(rows), page, hasNext };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'xhamster',
    name: 'xHamster',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#F15B2A',
    description: '综合成人视频，支持推荐、最新、搜索与播放（原生/网页播放兜底）',
    homepage: BASE,
    domains: [DOMAIN],
    network: { mode: 'native', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: ORIGIN },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: [`\\b(?:[a-z0-9-]+\\.)*xhamster\\.com/videos/(${XHAMSTER_VIDEO_ID})(?:/)?(?:[?#]|$)`],
    idPattern: ID_RE.source,
    defaultFeed: 'recommended',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommended', label: '推荐', layout: 'grid', pagination: 'paged' },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'paged' },
    ],
    searchHint: '搜索作品名或标签',

    async feed(key, req = {}) {
      if (key !== 'recommended' && key !== 'latest') throw Jmlis.error('CONFIG', '未知列表');
      const page = pageNumber(req.page);
      const path = key === 'recommended' ? '' : '/newest';
      return listing(this, `${BASE}${path}${page > 1 ? '/' + page : '/'}`, page, false);
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const page = pageNumber(req.page);
      const qs = Jmlis.url.buildQuery({ q: keyword, page: String(page) });
      return listing(this, `${BASE}/search?${qs}`, page, true);
    },

    async detail(value) {
      const id = validId(value);
      const url = `${BASE}/videos/${id}`;
      const { data } = await getPage(this, url);
      const video = data.videoModel || {};
      const info = (data.xplayerSettings && data.xplayerSettings.videoInfo) || {};
      const canonicalId = itemId(info.url || video.pageURL);
      if (!canonicalId || canonicalId.split('-').pop() !== id.split('-').pop()) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
      const title = typeof info.title === 'string' ? info.title.trim() : String(video.title || '').trim();
      if (!title) throw Jmlis.error('PARSE', '成人视频详情解析失败');

      const tags = [];
      const seenTags = new Set();
      const tagRows = data.videoTagsComponent && data.videoTagsComponent.tags;
      for (const tag of Array.isArray(tagRows) ? tagRows : []) {
        const name = tag && typeof tag.name === 'string' ? tag.name.trim() : '';
        if ((!tag || (!tag.isTag && !tag.isCategory)) || !name || seenTags.has(name)) continue;
        seenTags.add(name);
        tags.push({ name, keyword: name });
      }
      const author = video.author && typeof video.author.name === 'string' ? video.author.name.trim() : '';
      const relatedRows = data.relatedVideosComponent &&
        data.relatedVideosComponent.videoTabInitialData &&
        data.relatedVideosComponent.videoTabInitialData.videoListProps &&
        data.relatedVideosComponent.videoTabInitialData.videoListProps.videoThumbProps;
      const related = Array.isArray(relatedRows) ? parseItems(relatedRows).filter((item) => item.id !== id) : [];

      return {
        id,
        title,
        cover: safeHttps(info.thumbUrl || video.thumbURL, BASE),
        coverAspect: 16 / 9,
        url,
        duration: formatDuration(info.duration || video.duration),
        views: Number.isFinite(info.views) ? info.views : undefined,
        authors: author ? [author] : [],
        uploader: author,
        description: typeof video.description === 'string' ? video.description : '',
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
        singleChapterId: id,
        related,
      };
    },

    async videos(value) {
      const id = validId(value);
      const referer = `${BASE}/videos/${id}`;
      const { data } = await getPage(this, referer);
      const infoUrl = data.xplayerSettings && data.xplayerSettings.videoInfo && data.xplayerSettings.videoInfo.url;
      const infoId = itemId(infoUrl);
      if (!infoId || infoId.split('-').pop() !== id.split('-').pop()) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      const sources = data.xplayerSettings && data.xplayerSettings.sources;
      const result = [];
      const seen = new Set();
      const add = (raw, quality, format, preferred = false) => {
        const url = mediaUrl(raw);
        if (!url || seen.has(url)) return;
        const parsed = Jmlis.url.parse(url, BASE);
        if (!parsed || (format === 'hls') !== /\.m3u8$/i.test(parsed.pathname)) return;
        seen.add(url);
        result.push({
          url,
          quality,
          label: quality ? `${quality}P` : '原画',
          format,
          preferred,
          headers: { Referer: referer },
        });
      };

      for (const codec of ['h264', 'av1']) {
        const hls = sources && sources.hls && sources.hls[codec];
        if (!hls || typeof hls !== 'object') continue;
        add(hls.url, 1080, 'hls', true);
        add(hls.fallback, 1080, 'hls', false);
        if (result.length) break;
      }

      if (!result.length) {
        const isEncoded = (val) =>
          typeof val === 'string' &&
          /^[A-Za-z0-9_-]{80,4096}$/.test(val) &&
          !/^[0-9a-f]+$/i.test(val);
        const hlsUrl = sources && sources.hls && sources.hls.h264 && sources.hls.h264.url;
        const standard = sources && sources.standard && sources.standard.h264;
        if (isEncoded(hlsUrl) && Array.isArray(standard) && standard.some((row) => isEncoded(row && row.url))) {
          throw Jmlis.error('UNSUPPORTED', '媒体格式不支持');
        }
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      if (!result.some((item) => item.preferred)) result[0].preferred = true;
      return result;
    },

    async webVideo(value) {
      return { url: `${BASE}/videos/${validId(value)}` };
    },
  });
})();
