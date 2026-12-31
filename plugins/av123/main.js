(() => {
  const BASE = 'https://123av.com';
  const MEDIA_ORIGIN = 'https://sadie-shop.site';
  const REC_ORIGIN = 'https://rec2.123av.com';
  const ID_RE = /^[a-z0-9][a-z0-9_-]{1,120}$/;
  const CATEGORY_FILTER_RE = /^\/cn\/(?:genres|actresses|makers|series|tags)\/[a-z0-9_%+-]+$/i;
  const VALID_SORTS = ['relevant', 'release_date', 'recent', 'hot', 'today', 'week', 'month'];
  const SORT_OPTIONS = [
    { value: 'relevant', label: '相关度' },
    { value: 'release_date', label: '发行日期' },
    { value: 'recent', label: '最近添加' },
    { value: 'hot', label: '热门' },
    { value: 'today', label: '今天' },
    { value: 'week', label: '本周' },
    { value: 'month', label: '本月' },
  ];

  let genresCache = null;
  let recConfig = null;
  let recPages = new Map();
  let recUser = '';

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

  function randomUuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
      const r = (Math.random() * 16) | 0;
      const v = ch === 'x' ? r : ((r & 0x3) | 0x8);
      return v.toString(16);
    });
  }

  function decodeLiteral(value) {
    return String(value || '').replace(/\\(u[0-9a-f]{4}|x[0-9a-f]{2}|[\\/'"nrt])/gi, (_, e) => {
      if (e[0] === 'u' || e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
      return ({ n: '\n', r: '\r', t: '\t' })[e] || e;
    });
  }

  function formatDuration(value) {
    const s = String(value == null ? '' : value).trim();
    if (!/^\d+$/.test(s)) return s;
    const n = Number(s);
    if (n <= 0) return '';
    return `${Math.floor(n / 3600)}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  }

  function editionBadge(id, labels = '') {
    const text = id + ' ' + labels;
    const parts = [];
    if (/uncensored-leaked/i.test(text)) parts.push('无码流出');
    else if (/uncensored|无码|無碼/i.test(text)) parts.push('无码');
    if (/chinese-subtitle|中文字幕/i.test(text)) parts.push('中字');
    else if (/english-subtitle|英文字幕/i.test(text)) parts.push('英字');
    return parts.join(' ');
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
    const r = await ctx.http.get(`${BASE}${path}`, { params });
    const body = String(r.body || '');
    if (r.status === 403 && isChallengeHtml(body)) {
      throw Jmlis.error('CLOUDFLARE', '需要完成 Cloudflare 安全验证');
    }
    if (r.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (r.status < 200 || r.status >= 300) {
      throw Jmlis.error('HTTP', `123AV HTTP ${r.status}`, { statusCode: r.status });
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    return await Jmlis.html.parse(body);
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const card of doc.select('.card')) {
      const a = card.selectFirst('.card__title a[href]');
      const img = card.selectFirst('img.card__img');
      const m = a && /^\/cn\/v\/([a-z0-9][a-z0-9_-]{1,120})(?:[?#]|$)/.exec(a.attr('href') || '');
      const title = a ? Jmlis.utils.collapseWhitespace(a.text()) : '';
      const coverUrl = img
        ? isPublicHttpsUrl(img.attr('data-src') || img.attr('data-original') || img.attr('src') || '')
        : null;
      if (!m || !title || seen.has(m[1])) continue;
      seen.add(m[1]);
      const durEl = card.selectFirst('.card__dur');
      const badgeEl = card.selectFirst('.card__badge');
      const badge = editionBadge(m[1], badgeEl ? badgeEl.text() : '');
      const item = {
        id: m[1],
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        duration: durEl ? formatDuration(durEl.text()) : '',
        mediaType: 'video',
      };
      if (badge) item.badge = badge;
      items.push(item);
    }
    return items;
  }

  async function listing(ctx, path, req, params = {}) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const query = Object.assign({}, params);
    if (page > 1) query.page = String(page);
    const doc = await getPage(ctx, path, query);
    let totalPages = page;
    for (const a of doc.select('a[href]')) {
      const m = /[?&]page=(\d+)(?:&|$)/.exec(a.attr('href') || '');
      if (m) totalPages = Math.max(totalPages, Number(m[1]));
    }
    return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
  }

  async function recPost(ctx, key, path, payload) {
    const ua = 'Mozilla/5.0';
    const timestamp = String(Math.floor(Date.now() / 1000));
    let hash = 0;
    const sigInput = key + timestamp + ua;
    for (let i = 0; i < sigInput.length; i++) {
      hash = ((hash << 5) - hash + sigInput.charCodeAt(i)) | 0;
    }
    const r = await ctx.http.post(REC_ORIGIN + path, {
      params: { timestamp, signature: (hash >>> 0).toString(16) },
      headers: {
        'User-Agent': ua,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const body = String(r.body || '');
    if (r.status < 200 || r.status >= 300 || body.length > 1024 * 1024) return null;
    try { return JSON.parse(body); } catch (_) { return null; }
  }

  async function recItems(data) {
    const entries = Array.isArray(data && data.recomms) ? data.recomms.slice(0, 100) : [];
    const codes = entries.filter((it) => it && ID_RE.test(String(it.code || '').trim().toLowerCase()));
    const items = await Jmlis.utils.mapLimit(codes, 8, async (it) => {
      const lower = String(it.code).trim().toLowerCase();
      const digest = await Jmlis.crypto.md5(lower);
      const prefix = String(digest || '').slice(0, 2);
      const badge = editionBadge(lower);
      const item = {
        id: lower,
        title: it.code + (it.title_cn ? ' — ' + it.title_cn : ''),
        cover: `https://icdn.123av.me/img2/s360/${prefix}/${lower}/cover.jpg`,
        coverAspect: 16 / 9,
        duration: formatDuration(it.duration),
        mediaType: 'video',
      };
      if (badge) item.badge = badge;
      return item;
    });
    return items;
  }

  async function relatedItems(ctx, doc, id) {
    const node = doc.selectFirst('[x-data^="recommendation("]');
    const config = node ? (node.attr('x-data') || '') : '';
    const keyMatch = /\bkey:\s*'([a-f0-9-]{36})'/.exec(config);
    if (!keyMatch || !config.includes(`base: '${REC_ORIGIN}'`) || !config.includes("scenario: 'watch-similar'")) {
      return [];
    }
    if (!recUser) recUser = randomUuid();
    const data = await recPost(ctx, keyMatch[1], `/items/${encodeURIComponent(id)}/items`, {
      count: 12,
      target_user: recUser,
      included_properties: ['code', 'title_cn', 'duration'],
    });
    if (!data) return [];
    const list = await recItems(data);
    return list.filter((it) => it.id !== id);
  }

  async function recommendations(ctx, req) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    if (page === 1 || !recConfig) {
      const doc = await getPage(ctx, '/cn');
      const node = doc.selectFirst('[x-data^="recSections("]');
      const config = node ? (node.attr('x-data') || '') : '';
      const keyMatch = /\bkey:\s*'([a-f0-9-]{36})'/.exec(config);
      if (!keyMatch || !config.includes(`base: '${REC_ORIGIN}'`)) {
        throw Jmlis.error('PARSE', '推荐配置暂不可用');
      }
      recConfig = { key: keyMatch[1], user: randomUuid() };
      recPages = new Map();
    }
    const previous = page > 1 ? recPages.get(page - 1) : '';
    if (page > 1 && !previous) throw Jmlis.error('CONFIG', '请刷新推荐列表后重试');
    const path = previous
      ? `/next/items/${encodeURIComponent(previous)}`
      : `/users/${recConfig.user}/items`;
    const payload = previous
      ? { count: 12 }
      : { count: 12, scenario: 'home-recommended', included_properties: ['code', 'title_cn', 'duration'] };
    const data = await recPost(ctx, recConfig.key, path, payload);
    if (!data) throw Jmlis.error('HTTP', '推荐列表暂不可用');
    const items = await recItems(data);
    const cursor = /^[a-f0-9]{16,128}$/.test(String(data.recomm_id || '')) ? String(data.recomm_id) : '';
    if (cursor) recPages.set(page, cursor);
    if (recPages.size > 100) recPages.delete(recPages.keys().next().value);
    return { items, page, hasNext: items.length > 0 && Boolean(cursor) };
  }

  async function genreDirectory(ctx) {
    if (genresCache && genresCache.expires > Date.now()) return genresCache.options;
    const doc = await getPage(ctx, '/cn/genres');
    const options = [];
    const seen = new Set();
    for (const a of doc.select('a[href]')) {
      const m = /^\/cn\/genres\/([a-z0-9-]{1,100})$/.exec(a.attr('href') || '');
      const label = Jmlis.utils.collapseWhitespace(a.text()).replace(/\s+[\d,]+$/, '');
      if (!m || !label || seen.has(m[1])) continue;
      seen.add(m[1]);
      options.push({ value: m[1], label });
      if (options.length > 50000) throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    if (!seen.size) throw Jmlis.error('PARSE', '分类列表解析失败');
    genresCache = { options, expires: Date.now() + 120000 };
    return options;
  }

  function parseEpisodes(doc) {
    const node = doc.selectFirst('.watch__main[x-data]');
    const m = node && /^player\(JSON\.parse\('((?:\\.|[^'\\])*)'\)/.exec(node.attr('x-data') || '');
    if (!m) throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
    let data;
    try { data = JSON.parse(decodeLiteral(m[1])); } catch (_) { throw Jmlis.error('PARSE', '播放线路暂不可用'); }
    if (!Array.isArray(data) || data.length > 100) throw Jmlis.error('PARSE', '播放线路暂不可用');
    return data.filter((e) => e && /^https:\/\/sadie-shop\.site\/e\/[a-z0-9_]+(?:\?[^\s#]*)?$/i.test(e.url || ''));
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'av123',
    name: '123AV',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'jav',
    language: 'zh-Hans',
    color: '#EF4444',
    description: 'JAV 视频，支持推荐、热门、分类范围筛选、搜索与 HLS 播放（需过盾）',
    homepage: BASE,
    domains: ['123av.com', 'sadie-shop.site'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['123av\\.com/(?:en|cn|tw|ja|ko|th|ms|id|fil|hi|vi|de|fr)/v/([a-z0-9][a-z0-9_-]{1,120})(?:[/?#]|$)'],
    idPattern: '^[a-z0-9][a-z0-9_-]{1,120}$',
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
    defaultFeed: 'recommended',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommended', label: '推荐', layout: 'grid', pagination: 'paged' },
      { key: 'hot', label: '热门', layout: 'grid', pagination: 'paged' },
      { key: 'new', label: '最新上市', layout: 'grid', pagination: 'paged' },
      { key: 'recent', label: '最近更新', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'range', label: '分类范围', default: '0', dynamic: true, options: [] },
          { key: 'category', label: '分类', default: '', dynamic: true, dependsOn: ['range'], options: [] },
        ],
      },
    ],
    searchHint: '搜索番号、作品名或演员',
    searchFilters: [
      { key: 'sort', label: '排序', default: 'relevant', options: SORT_OPTIONS },
    ],

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories' || !['range', 'category'].includes(req.filter)) {
        return [];
      }
      const options = await genreDirectory(this);
      const size = 100;
      const groups = Array.from({ length: Math.ceil(options.length / size) }, (_, i) => ({
        value: String(i),
        label: `${i * size + 1} – ${Math.min(options.length, (i + 1) * size)}`,
      }));
      if (req.filter === 'range') return groups;
      const rangeVal = String((req.values && req.values.range) || '0');
      const index = groups.findIndex((g) => g.value === rangeVal);
      if (index < 0) throw Jmlis.error('CONFIG', '筛选参数无效');
      return [{ value: '', label: '全部' }, ...options.slice(index * size, (index + 1) * size)];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (category && !/^[a-z0-9-]{1,100}$/.test(category)) throw Jmlis.error('CONFIG', '筛选参数无效');
        return listing(this, category ? '/cn/genres/' + category : '/cn/recent', req);
      }
      if (key === 'recommended') return recommendations(this, req);
      if (!['hot', 'new', 'recent'].includes(key)) throw Jmlis.error('CONFIG', '未知视频列表');
      return listing(this, '/cn/' + key, req);
    },

    async search(req = {}) {
      const filters = req.filters || {};
      if (typeof filters.category === 'string' && CATEGORY_FILTER_RE.test(filters.category)) {
        return listing(this, filters.category, req);
      }
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      const sort = String(filters.sort || 'relevant');
      if (!VALID_SORTS.includes(sort)) throw Jmlis.error('CONFIG', '筛选参数无效');
      return listing(this, '/cn/search', req, { keyword, sort });
    },

    async detail(value) {
      const id = validId(value);
      const doc = await getPage(this, '/cn/v/' + id);
      const h1 = doc.selectFirst('h1');
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      if (!title) throw Jmlis.error('NOT_FOUND', '影片不存在');

      const episodes = parseEpisodes(doc);
      const firstEpisode = episodes[0];
      const poster = firstEpisode && /[?&]poster=([^&]+)/.exec(firstEpisode.url);
      let cover = '';
      try { cover = poster ? decodeURIComponent(poster[1]) : ''; } catch (_) {}
      let coverUrl = isPublicHttpsUrl(cover);
      if (!coverUrl) {
        const ogImg = doc.selectFirst('meta[property="og:image"]');
        coverUrl = ogImg ? isPublicHttpsUrl(ogImg.attr('content') || '') : null;
      }

      const groupOrder = ['actresses', 'makers', 'series', 'genres', 'tags'];
      const groupLabels = {
        actresses: '女优',
        makers: '厂商',
        series: '系列',
        genres: '类型',
        tags: '标签',
      };
      const buckets = { actresses: [], makers: [], series: [], genres: [], tags: [] };
      const seenByGroup = {
        actresses: new Set(),
        makers: new Set(),
        series: new Set(),
        genres: new Set(),
        tags: new Set(),
      };
      const authors = [];
      let firstActressPath = '';
      let duration = '';
      let uploaded = '';
      for (const row of doc.select('.watch__info-row')) {
        const dt = row.selectFirst('dt');
        const dd = row.selectFirst('dd');
        const name = dt ? Jmlis.utils.collapseWhitespace(dt.text()) : '';
        const val = dd ? Jmlis.utils.collapseWhitespace(dd.text()) : '';
        if (name === '时长') duration = val;
        if (name === '发布日期') uploaded = val;
        for (const a of row.select('a[href]')) {
          const path = a.attr('href') || '';
          const label = Jmlis.utils.collapseWhitespace(a.text());
          const gm = /^\/cn\/(genres|actresses|makers|series|tags)\/[a-z0-9_%+-]+$/i.exec(path);
          if (!gm || !label) continue;
          const kind = gm[1].toLowerCase();
          if (!seenByGroup[kind].has(path)) {
            seenByGroup[kind].add(path);
            buckets[kind].push({ name: label, keyword: '', filters: { category: path } });
            if (kind === 'actresses') {
              authors.push(label);
              if (!firstActressPath) firstActressPath = path;
            }
          }
        }
      }
      const tags = groupOrder
        .filter((k) => buckets[k].length > 0)
        .map((k) => ({ namespace: k, label: groupLabels[k], tags: buckets[k] }));
      const chapters = episodes.length > 1
        ? episodes.map((ep, i) => ({
            id: String(i + 1),
            title: Jmlis.utils.collapseWhitespace(String(ep.name || ep.title || ep.label || `线路 ${i + 1}`)),
            mediaType: 'video',
          }))
        : null;
      const descEl = doc.selectFirst('.watch__desc-text');
      const related = await relatedItems(this, doc, id);
      const detail = {
        id,
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url: `${BASE}/cn/v/${id}`,
        authors,
        duration,
        uploaded,
        description: descEl ? Jmlis.utils.collapseWhitespace(descEl.text()) : '',
        tags,
        chapters,
        singleChapterId: chapters ? null : id,
        mediaType: 'video',
        related,
      };
      if (firstActressPath) {
        detail.authorSearch = { filters: { category: firstActressPath } };
      }
      return detail;
    },

    async related(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (page > 1) return { items: [], page, hasNext: false };
      const doc = await getPage(this, '/cn/v/' + id);
      return { items: await relatedItems(this, doc, id), page, hasNext: false };
    },

    async videos(value, chapterId) {
      const id = validId(value);
      const doc = await getPage(this, '/cn/v/' + id);
      const episodes = parseEpisodes(doc);
      if (!episodes.length) throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
      const rawCh = chapterId == null || chapterId === '' || chapterId === '_' || chapterId === id ? '1' : String(chapterId);
      const idx = /^[1-9][0-9]?$/.test(rawCh) ? Number(rawCh) - 1 : 0;
      const episode = episodes[idx] || episodes[0];
      if (!episode) throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
      const tokenMatch = /\/e\/([a-z0-9_]+)/i.exec(episode.url);
      if (!tokenMatch) throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
      const token = tokenMatch[1];
      const referer = `${MEDIA_ORIGIN}/e/${token}`;
      const r = await this.http.get(`${MEDIA_ORIGIN}/stream`, {
        params: { id: token },
        headers: { Referer: referer },
      });
      const body = String(r.body || '');
      if (r.status < 200 || r.status >= 300 || body.length > 1024 * 1024) {
        throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
      }
      let data;
      try { data = JSON.parse(body); } catch (_) { throw Jmlis.error('PARSE', '播放线路暂不可用'); }
      const url = data && data.media && data.media.stream;
      if (typeof url !== 'string' || !/^https:\/\/[^\s#]+\.m3u8(?:\?[^\s#]*)?$/.test(url)) {
        throw Jmlis.error('UNSUPPORTED', '此影片没有可用的 HLS 清晰度');
      }
      const wanted = Number(this.settings && this.settings.quality) || 1080;
      const headers = { Referer: referer, Origin: MEDIA_ORIGIN };
      const expanded = await expandMasterPlaylist(this, url, headers, wanted);
      if (expanded && expanded.length) return expanded;
      return [{
        url,
        quality: 'auto',
        label: '自动',
        format: 'hls',
        preferred: true,
        headers,
      }];
    },
  });
})();
