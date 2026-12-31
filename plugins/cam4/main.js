(() => {
  const BASE = 'https://www.cam4.com';
  const ID_RE = /^[A-Za-z0-9_]{1,80}$/;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
  const GENDER_PATH_RE = /^\/(female|male|transgender|couple)$/;
  const ALLOWED_GENDERS = ['female', 'male', 'transgender', 'couple'];
  const DEFAULT_GENDER_OPTIONS = [
    { value: 'female', label: 'Female' },
    { value: 'male', label: 'Male' },
    { value: 'transgender', label: 'Transgender' },
    { value: 'couple', label: 'Couple' },
  ];
  const TRENDING_QUERY =
    'query getTrendingCamsData($input: BroadcastsInput) { broadcasts(input: $input) {total items {id username showType viewers preview {src poster}}} }';
  const roomCache = Jmlis.utils.lruMap(200);

  function isPrivateOrLocalHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h.includes(':')) return true;
    if (!DOMAIN_RE.test(h)) return true;
    return false;
  }

  function publicHttpsUrl(value, base = BASE) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (isPrivateOrLocalHost(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function validId(value) {
    const id = String(value || '');
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '直播间不存在');
    return id;
  }

  function buildItem(row) {
    const id = String((row && row.username) || '');
    if (!ID_RE.test(id) || !row) return null;
    const coverUrl = publicHttpsUrl(row.preview && row.preview.poster, BASE);
    const cover = coverUrl ? coverUrl.href : '';
    const isLocked = Boolean(row.showType && row.showType !== 'PUBLIC_SHOW');
    const viewers = Number(row.viewers);
    const cached = {
      cover,
      views: Number.isFinite(viewers) && viewers > 0 ? Math.floor(viewers) : 0,
      locked: isLocked,
      at: Date.now(),
    };
    roomCache.set(id.toLowerCase(), cached);
    const out = {
      id,
      title: id,
      cover,
      coverAspect: 16 / 9,
      url: `${BASE}/${id}`,
      mediaType: 'video',
      chapters: null,
      isLive: true,
      author: { name: id, handle: '@' + id, search: { keyword: id } },
    };
    if (isLocked) out.locked = true;
    if (cached.views > 0) {
      out.views = cached.views;
      out.stats = { views: cached.views };
    }
    return out;
  }

  async function fetchList(ctx, page = 1, gender = 'female') {
    if (!ALLOWED_GENDERS.includes(gender)) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const payload = JSON.stringify({
      query: TRENDING_QUERY,
      variables: {
        input: {
          cursor: { first: 20, offset: (page - 1) * 20 },
          filters: [],
          gender,
          orderBy: 'trending',
        },
      },
    });
    const res = await ctx.http.post(`${BASE}/graph`, {
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        Referer: `${BASE}/`,
      },
      body: payload,
      timeout: 30000,
    });
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '直播请求失败');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '直播请求失败', { statusCode: res.status });
    }
    let data;
    try {
      data = JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
    const broadcasts = data && data.data && data.data.broadcasts;
    const rows = broadcasts && broadcasts.items;
    if (!Array.isArray(rows)) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
    return {
      items: rows.map(buildItem).filter(Boolean),
      page,
      hasNext: page * 20 < Number(broadcasts.total),
    };
  }

  async function fetchStreamInfo(ctx, id, includeNotFoundStatus) {
    const res = await ctx.http.get(`${BASE}/rest/v1.0/profile/${encodeURIComponent(id)}/streamInfo`, {
      timeout: 30000,
    });
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '直播请求失败');
    }
    if (res.status === 404) {
      throw Jmlis.error(
        'NOT_FOUND',
        '直播间不存在',
        includeNotFoundStatus ? { statusCode: 404 } : undefined
      );
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '直播请求失败', { statusCode: res.status });
    }
    try {
      return JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'cam4',
    name: 'CAM4',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'en',
    color: '#ff5a5f',
    description: '公开直播间',
    homepage: `${BASE}/`,
    domains: ['cam4.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[A-Za-z0-9_]{1,80}$',
    linkPatterns: [
      'cam4\\.com/(?!(?:female|male|transgender|couple|login|signup|graph|rest|directory|tags|about|terms|privacy)(?:[/?#]|$))([A-Za-z0-9_]{1,80})(?:[/?#]|$)',
    ],
    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'popular',
        label: '热门',
        layout: 'grid',
        pagination: 'infinite',
        options: [
          {
            key: 'gender',
            label: '分类',
            default: 'female',
            dynamic: true,
            options: DEFAULT_GENDER_OPTIONS,
          },
        ],
      },
    ],

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'popular' || req.filter !== 'gender') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      try {
        const res = this.http.ensureOk(await this.http.get(`${BASE}/`, { timeout: 20000 }));
        const doc = await Jmlis.html.parse(String(res.body || ''));
        const values = new Map();
        for (const a of doc.select('a[href]')) {
          const href = a.attr('href');
          if (!href) continue;
          const u = Jmlis.url.parse(href, BASE);
          if (!u || u.origin !== BASE) continue;
          const m = GENDER_PATH_RE.exec(u.pathname);
          if (!m) continue;
          const label = Jmlis.utils.collapseWhitespace(a.text());
          if (label) values.set(m[1], label);
        }
        if (values.size >= 2) {
          return [...values.entries()].map(([value, label]) => ({ value, label }));
        }
      } catch (_) {}
      return DEFAULT_GENDER_OPTIONS;
    },

    async feed(key, req = {}) {
      if (key !== 'popular') throw Jmlis.error('CONFIG', '未知直播列表');
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const gender = String((req && req.options && req.options.gender) || 'female');
      return fetchList(this, page, gender);
    },

    async detail(value) {
      const id = validId(value);
      const cached = roomCache.get(id.toLowerCase()) || null;
      const freshCache = cached && Date.now() - Number(cached.at || 0) < 10 * 60 * 1000 ? cached : null;
      let d = null;
      let fetchErr = null;
      try {
        d = await fetchStreamInfo(this, id, false);
      } catch (err) {
        fetchErr = err;
      }
      const cdn = d ? publicHttpsUrl(d.cdnURL, BASE) : null;
      const edge = d ? publicHttpsUrl(d.edgeURL, BASE) : null;
      const hasMedia = Boolean(cdn || edge);
      if (!hasMedia && !freshCache) {
        if (fetchErr) throw fetchErr;
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      const coverUrl = publicHttpsUrl(
        (d && (d.previewImage || d.thumbnail || d.poster || d.snapshot)) || (freshCache && freshCache.cover) || '',
        BASE
      );
      const viewersRaw = d && d.viewers != null ? d.viewers : (freshCache && freshCache.views);
      const viewers = Number(viewersRaw);
      const tags = [];
      const seenTags = new Set();
      const addTag = (val) => {
        const t = String(val || '').trim();
        if (!t) return;
        const key = t.toLowerCase();
        if (seenTags.has(key)) return;
        seenTags.add(key);
        tags.push(t);
      };
      if (d) {
        if (Array.isArray(d.tags)) {
          for (const t of d.tags) addTag(typeof t === 'string' ? t : (t && t.name));
        }
        if (Array.isArray(d.languages)) {
          for (const l of d.languages) addTag(typeof l === 'string' ? l : (l && l.name));
        }
        if (typeof d.country === 'string') addTag(d.country);
      }
      const isLocked = Boolean((freshCache && freshCache.locked) || (d && d.showType && d.showType !== 'PUBLIC_SHOW') || (!hasMedia && d));
      const detail = {
        id,
        title: id,
        url: `${BASE}/${id}`,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        description: d && typeof d.status === 'string' ? d.status : '',
        tags,
        chapters: null,
        mediaType: 'video',
        isLive: true,
        author: { name: id, handle: '@' + id, search: { keyword: id } },
      };
      if (isLocked) detail.locked = true;
      if (Number.isFinite(viewers) && viewers > 0) {
        detail.views = Math.floor(viewers);
        detail.stats = { views: Math.floor(viewers) };
      }
      return detail;
    },

    async videos(value) {
      const id = validId(value);
      const d = await fetchStreamInfo(this, id, true);
      const cdn = d ? publicHttpsUrl(d.cdnURL, BASE) : null;
      const edge = d ? publicHttpsUrl(d.edgeURL, BASE) : null;
      const sources = [];
      const seen = new Set();
      if (cdn && !seen.has(cdn.href)) {
        seen.add(cdn.href);
        sources.push({
          url: cdn.href,
          quality: 'live',
          format: 'hls',
          label: '主线路 (CDN)',
          preferred: true,
          headers: { Referer: `${BASE}/` },
        });
      }
      if (edge && !seen.has(edge.href)) {
        seen.add(edge.href);
        sources.push({
          url: edge.href,
          quality: 'live',
          format: 'hls',
          label: sources.length ? '备用线路 (Edge)' : '直播 (Edge)',
          preferred: sources.length === 0,
          headers: { Referer: `${BASE}/` },
        });
      }
      if (!sources.length) {
        if (d && d.showType && d.showType !== 'PUBLIC_SHOW') {
          throw Jmlis.error('LOGIN_REQUIRED', '该直播间为非公开或付费房间');
        }
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      return sources;
    },
  });
})();
