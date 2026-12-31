(() => {
  const BASE = 'https://jable.tv';
  const CATALOG_LEAF_RE = /^\/categories\/[a-zA-Z0-9_%+-]+\/$/;
  const CATALOG_INDEX_RE = /^\/categories\/?$/;
  const ID_RE = /^[a-z0-9][a-z0-9-]{1,120}$/;
  const CATEGORY_FILTER_RE = /^\/(?:categories|tags|models)\/[a-zA-Z0-9_%+-]+\/$/;
  const FEED_ROUTES = {
    hot: ['/hot/', 'video_viewed_week'],
    'today-hot': ['/hot/', 'video_viewed_today'],
    'monthly-hot': ['/hot/', 'video_viewed_month'],
    new: ['/latest-updates/', ''],
    release: ['/new-release/', ''],
  };

  let categoryCache = null;

  function isChallengeHtml(body) {
    return /just a moment|cf-browser-verification|challenge-running/i.test(String(body || ''));
  }

  function isPublicHttpsUrl(raw, base = BASE) {
    const u = Jmlis.url.parse(String(raw || '').trim(), base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = String(u.hostname || '').toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return null;
    return u;
  }

  function validId(id) {
    const value = String(id || '').trim().toLowerCase();
    if (!ID_RE.test(value)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return value;
  }

  function editionBadge(id, labels = '') {
    const text = id + ' ' + labels;
    const parts = [];
    if (/uncensored-leak|无码流出|無碼流出/i.test(text)) parts.push('无码流出');
    else if (/uncensored|无码|無碼/i.test(text)) parts.push('无码');
    if (/chinese-subtitle|中文字幕/i.test(text)) parts.push('中字');
    else if (/english-subtitle|英文字幕/i.test(text)) parts.push('英字');
    return parts.join(' ');
  }

  function formatDuration(value) {
    const s = String(value == null ? '' : value).trim();
    if (!/^\d+$/.test(s)) return /\b(?:\d+:)?\d{1,2}:\d{2}\b/.test(s) ? (s.match(/\b(?:\d+:)?\d{1,2}:\d{2}\b/) || [''])[0] : '';
    const n = Number(s);
    if (n <= 0) return '';
    const h = Math.floor(n / 3600);
    const m = Math.floor(n / 60) % 60;
    const sec = n % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  async function expandMasterPlaylist(ctx, masterUrl, headers, wantedQuality) {
    try {
      const res = await ctx.http.get(masterUrl, { headers, timeout: 8000 });
      const body = String((res && res.body) || '');
      if (
        !res ||
        res.status < 200 ||
        res.status >= 300 ||
        !/^\uFEFF?#EXTM3U/.test(body) ||
        !/#EXT-X-STREAM-INF/i.test(body)
      ) {
        return null;
      }
      const lines = body.replace(/\r/g, '').split('\n');
      const byQuality = new Map();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
        let uri = '';
        for (let j = i + 1; j < lines.length; j++) {
          const next = lines[j].trim();
          if (!next) continue;
          if (next.startsWith('#')) {
            if (next.startsWith('#EXT-X-STREAM-INF:')) break;
            continue;
          }
          uri = next;
          break;
        }
        if (!uri) continue;
        const resolved = isPublicHttpsUrl(uri, masterUrl);
        if (!resolved) continue;
        const resMatch = /RESOLUTION=\s*(\d+)\s*x\s*(\d+)/i.exec(line);
        const bwMatch = /BANDWIDTH=\s*(\d+)/i.exec(line);
        let qNum = resMatch ? Number(resMatch[2]) : 0;
        if (!qNum || qNum < 144 || qNum > 4320) {
          if (bwMatch) {
            const bw = Number(bwMatch[1]);
            if (bw >= 4000000) qNum = 1080;
            else if (bw >= 1800000) qNum = 720;
            else if (bw >= 900000) qNum = 480;
            else qNum = 360;
          } else {
            continue;
          }
        }
        const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
        const prev = byQuality.get(qNum);
        if (!prev || bandwidth > prev.bandwidth) {
          byQuality.set(qNum, { quality: qNum, url: resolved.href, bandwidth });
        }
      }
      if (!byQuality.size) return null;
      const sorted = [...byQuality.values()].sort((a, b) => b.quality - a.quality);
      const wanted = Number(wantedQuality) || 1080;
      const preferredQ = (sorted.find((s) => s.quality <= wanted) || sorted[sorted.length - 1]).quality;
      return sorted.map((s) => ({
        url: s.url,
        quality: String(s.quality),
        label: `${s.quality}P`,
        format: 'hls',
        preferred: s.quality === preferredQ,
        headers,
      }));
    } catch (_) {
      return null;
    }
  }

  async function getPage(ctx, path, params = {}) {
    const res = await ctx.http.get(`${BASE}${path}`, { params });
    const body = String(res.body || '');
    if (res.status === 403 && isChallengeHtml(body)) {
      throw Jmlis.error('CLOUDFLARE', '需要完成 Cloudflare 安全验证');
    }
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `JableTV HTTP ${res.status}`, { statusCode: res.status });
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    return { html: body, doc: await Jmlis.html.parse(body) };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const card of doc.select('.video-img-box')) {
      const a = card.selectFirst('.detail a[href]');
      const img = card.selectFirst('.img-box img');
      const match = a && /^https:\/\/jable\.tv\/videos\/([a-z0-9][a-z0-9-]{1,120})\/$/.exec(a.attr('href') || '');
      const coverRaw = img ? (img.attr('data-src') || img.attr('src') || '') : '';
      const coverUrl = isPublicHttpsUrl(coverRaw);
      const title = a ? Jmlis.utils.collapseWhitespace(a.text()) : '';
      if (!match || !title || !coverUrl || seen.has(match[1])) continue;
      seen.add(match[1]);
      const labelEls = card.select('.label, .badge');
      const labels = labelEls.map((el) => el.text()).join(' ');
      let duration = '';
      for (const el of labelEls) {
        const dm = /\b(?:\d+:)?\d{1,2}:\d{2}\b/.exec(Jmlis.utils.collapseWhitespace(el.text()));
        if (dm) { duration = dm[0]; break; }
      }
      const badge = editionBadge(match[1], labels);
      const item = {
        id: match[1],
        title,
        cover: coverUrl.href,
        coverAspect: 16 / 9,
        duration,
        mediaType: 'video',
      };
      if (badge) item.badge = badge;
      items.push(item);
    }
    return items;
  }

  async function categoryDirectory(ctx) {
    if (categoryCache && Date.now() - categoryCache.time < 120000) return categoryCache.values;
    const values = new Map();
    const indexes = new Set();
    const collect = (doc) => {
      for (const a of doc.select('a[href]')) {
        const u = Jmlis.url.parse(a.attr('href') || '', BASE);
        if (!u || u.origin !== BASE || u.username || u.password || u.search || u.hash) continue;
        if (/%2f|%5c|%2e|%00/i.test(u.pathname)) continue;
        try {
          if (/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(u.pathname))) continue;
        } catch (_) {
          continue;
        }
        const label = Jmlis.utils.collapseWhitespace(a.text());
        if (CATALOG_LEAF_RE.test(u.pathname) && label && label.length <= 256 && !values.has(u.pathname)) {
          values.set(u.pathname, label);
        } else if (CATALOG_INDEX_RE.test(u.pathname)) {
          indexes.add(u.pathname);
        }
      }
    };
    collect((await getPage(ctx, '/')).doc);
    for (const path of [...indexes].slice(0, 1)) {
      collect((await getPage(ctx, path)).doc);
    }
    if (!values.size || values.size > 499) throw Jmlis.error('PARSE', '分类列表解析失败');
    const rows = [...values.entries()].map(([value, label]) => ({ value, label }));
    categoryCache = { time: Date.now(), values: rows };
    return rows;
  }

  async function listing(ctx, path, req, params = {}) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const { doc } = await getPage(ctx, path + (page > 1 ? page + '/' : ''), params);
    let totalPages = page;
    for (const a of doc.select('.pagination a[href]')) {
      const m = /\/(\d+)\/(?:[?#]|$)/.exec(a.attr('href') || '');
      if (m) totalPages = Math.max(totalPages, Number(m[1]));
    }
    return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'jable',
    name: 'JableTV',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'jav',
    language: 'zh-Hant',
    color: '#14B8A6',
    description: 'JAV 视频，支持热门榜单、分类筛选、搜索、相关推荐与 HLS 播放（需过盾）',
    homepage: BASE,
    domains: ['jable.tv'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['jable\\.tv/videos/([a-z0-9][a-z0-9-]{1,120})(?:/|[?#]|$)'],
    idPattern: '^[a-z0-9][a-z0-9-]{1,120}$',
    settings: [
      {
        key: 'quality',
        type: 'select',
        label: '默认清晰度',
        default: '1080',
        options: [
          { value: '1080', label: '1080P' },
          { value: '720', label: '720P' },
          { value: '480', label: '480P' },
        ],
      },
    ],
    defaultFeed: 'hot',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'hot', label: '本周热门', layout: 'grid', pagination: 'paged' },
      { key: 'today-hot', label: '今日热门', layout: 'grid', pagination: 'paged' },
      { key: 'monthly-hot', label: '本月热门', layout: 'grid', pagination: 'paged' },
      { key: 'new', label: '最近更新', layout: 'grid', pagination: 'paged' },
      { key: 'release', label: '最新上市', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'category', label: '分类', default: '', dynamic: true, options: [] },
        ],
      },
    ],
    searchHint: '搜索番号、作品名或演员',

    async filterOptions(req = {}) {
      if (req.filter !== 'category') throw Jmlis.error('CONFIG', '筛选参数无效');
      const rows = await categoryDirectory(this);
      return [{ value: '', label: '全部' }, ...rows];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (!category) return this.feed('hot', req);
        if (!CATEGORY_FILTER_RE.test(category)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        return listing(this, category, req);
      }
      const route = FEED_ROUTES[key];
      if (!route) throw Jmlis.error('CONFIG', '未知视频列表');
      return listing(this, route[0], req, route[1] ? { sort_by: route[1] } : {});
    },

    async search(req = {}) {
      const category = (req.filters || {}).category;
      if (typeof category === 'string' && CATEGORY_FILTER_RE.test(category)) {
        return listing(this, category, req);
      }
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      return listing(this, '/search/' + encodeURIComponent(keyword) + '/', req);
    },

    async detail(value) {
      const id = validId(value);
      const { doc } = await getPage(this, `/videos/${id}/`);
      const titleEl = doc.selectFirst('.video-info h4');
      const title = titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '';
      if (!title) throw Jmlis.error('NOT_FOUND', '影片不存在');
      const imgEl = doc.selectFirst('meta[property="og:image"]');
      const coverUrl = imgEl ? isPublicHttpsUrl(imgEl.attr('content') || '') : null;
      const descEl = doc.selectFirst('.video-info .desc');
      const meta = (prop) => {
        const el = doc.selectFirst(`meta[property="${prop}"]`);
        return el ? String(el.attr('content') || '').trim() : '';
      };
      const infoEl = doc.selectFirst('.video-info');
      const infoHeader = doc.selectFirst('.video-info .info-header') || doc.selectFirst('.video-info .header-left') || infoEl;
      const infoText = infoHeader ? Jmlis.utils.collapseWhitespace(infoHeader.text()) : '';
      const rawDate = meta('og:video:release_date') || (infoText.match(/\b(\d{4}[-/]\d{2}[-/]\d{2})\b/) || [''])[0];
      const uploaded = rawDate ? rawDate.replace(/\//g, '-').slice(0, 10) : '';
      const rawDur = meta('og:video:duration') || (infoText.match(/\b(?:\d+:)?\d{1,2}:\d{2}\b/) || [''])[0];
      const duration = formatDuration(rawDur);
      let views = 0;
      const viewsMatch = /([\d,.\s]+(?:万|萬|K|M)?)\s*(?:次观看|次觀看|views?)/i.exec(infoText);
      if (viewsMatch) {
        views = Jmlis.utils.parseCount(viewsMatch[1]);
      } else {
        for (const sp of doc.select('.video-info .info-header .inactive-color, .video-info .header-left .inactive-color')) {
          const txt = Jmlis.utils.collapseWhitespace(sp.text()).replace(/\s+/g, '');
          if (/^\d{1,3}(?:[,.]?\d{3})+$/.test(txt) || /^\d+$/.test(txt)) {
            const n = Number(txt.replace(/[,.]/g, ''));
            if (Number.isFinite(n) && n > views) views = n;
          }
        }
      }

      const groupOrder = ['models', 'categories', 'tags'];
      const groupLabels = { models: '女优', categories: '分类', tags: '标签' };
      const buckets = { models: [], categories: [], tags: [] };
      const seenByGroup = { models: new Set(), categories: new Set(), tags: new Set() };
      const authors = [];
      let firstModelPath = '';
      for (const a of doc.select('.video-info .tags a[href], .video-info .models a[href]')) {
        const m = /^https:\/\/jable\.tv(\/(categories|tags|models)\/[a-zA-Z0-9_%+-]+\/)$/.exec(a.attr('href') || '');
        const tooltip = a.selectFirst('[data-original-title], [title]');
        const name = Jmlis.utils.collapseWhitespace(
          (tooltip && (tooltip.attr('data-original-title') || tooltip.attr('title'))) || a.text()
        );
        if (!m || !name) continue;
        const kind = m[2];
        if (!seenByGroup[kind].has(m[1])) {
          seenByGroup[kind].add(m[1]);
          buckets[kind].push({ name, keyword: '', filters: { category: m[1] } });
          if (kind === 'models') {
            authors.push(name);
            if (!firstModelPath) firstModelPath = m[1];
          }
        }
      }
      const tags = groupOrder
        .filter((k) => buckets[k].length > 0)
        .map((k) => ({ namespace: k, label: groupLabels[k], tags: buckets[k] }));
      const related = parseCards(doc).filter((i) => i.id !== id);
      const detail = {
        id,
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url: `${BASE}/videos/${id}/`,
        description: descEl ? Jmlis.utils.collapseWhitespace(descEl.text()) : '',
        authors,
        tags,
        chapters: null,
        singleChapterId: id,
        mediaType: 'video',
        related,
      };
      if (uploaded) detail.uploaded = uploaded;
      if (duration) detail.duration = duration;
      if (views > 0) {
        detail.views = Math.floor(views);
        detail.stats = { views: Math.floor(views) };
      }
      if (firstModelPath) {
        detail.authorSearch = { filters: { category: firstModelPath } };
      }
      return detail;
    },

    async related(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (page > 1) return { items: [], page, hasNext: false };
      const { doc } = await getPage(this, `/videos/${id}/`);
      return { items: parseCards(doc).filter((i) => i.id !== id), page, hasNext: false };
    },

    async videos(value) {
      const id = validId(value);
      const { html } = await getPage(this, `/videos/${id}/`);
      const match = /\bhlsUrl\s*=\s*['"](https:\/\/[^'"\s]+)['"]/.exec(html);
      const media = match ? isPublicHttpsUrl(match[1], BASE) : null;
      if (!media || !/\.m3u8$/i.test(media.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '此影片没有可用的 HLS 清晰度');
      }
      const wanted = Number(this.settings && this.settings.quality) || 1080;
      const headers = { Referer: `${BASE}/videos/${id}/`, Origin: BASE };
      const expanded = await expandMasterPlaylist(this, media.href, headers, wanted);
      if (expanded && expanded.length) return expanded;
      return [{
        url: media.href,
        quality: 'auto',
        label: '自动',
        format: 'hls',
        preferred: true,
        headers,
      }];
    },
  });
})();
