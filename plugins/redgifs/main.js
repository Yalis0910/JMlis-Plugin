(() => {
  const BASE = 'https://www.redgifs.com';
  const API_BASE = 'https://api.redgifs.com';
  const ID_RE = /^[A-Za-z0-9]{4,64}$/;
  const TAG_TTL_MS = 300000;
  const TAG_PAGE_SIZE = 100;
  const MAX_TAG_PAGES = 500;
  const SORT_OPTIONS = [
    { value: 'trending', label: '热门' },
    { value: 'latest', label: '最新' },
  ];

  let token = null;
  let authPromise = null;
  let tagCache = null;

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '短视频编号无效');
    return id;
  }

  function safeHttps(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    const u = Jmlis.url.parse(s, BASE);
    return u && u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  }

  async function tagDirectory(ctx) {
    if (tagCache && Date.now() - tagCache.time < TAG_TTL_MS) {
      return tagCache.rows;
    }
    let data;
    try {
      data = await ctx.http.json(`${API_BASE}/v1/tags`, { timeout: 30000 });
    } catch (_) {
      data = await apiGet(ctx, '/v1/tags');
    }
    if (!data || !Array.isArray(data.tags)) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    const seen = new Set();
    const rows = [];
    for (const row of data.tags) {
      const name = String((row && row.name) || '').trim();
      if (!name || name.length > 100) continue;
      const lower = name.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      rows.push({ name, count: Number(row.count) || 0 });
    }
    if (!rows.length) throw Jmlis.error('PARSE', '未找到分类');
    tagCache = { time: Date.now(), rows };
    return rows;
  }

  async function ensureAuth(ctx) {
    if (token) return token;
    if (authPromise) return authPromise;
    authPromise = (async () => {
      try {
        const res = await ctx.http.get(`${API_BASE}/v2/auth/temporary`, { timeout: 30000 });
        if (res.status < 200 || res.status >= 300) {
          throw Jmlis.error('HTTP', 'RedGifs 授权失败', { statusCode: res.status });
        }
        let d;
        try {
          d = JSON.parse(String(res.body || ''));
        } catch (_) {
          throw Jmlis.error('PARSE', 'RedGifs 返回的数据无效');
        }
        if (!d || !d.token) {
          throw Jmlis.error('PARSE', 'RedGifs 返回的数据无效');
        }
        token = String(d.token);
        return token;
      } finally {
        authPromise = null;
      }
    })();
    return authPromise;
  }

  async function apiGet(ctx, path, params, retry = true) {
    if (!token) await ensureAuth(ctx);
    const res = await ctx.http.get(`${API_BASE}${path}`, {
      params,
      headers: { Authorization: `Bearer ${token}` },
      timeout: 30000,
    });
    if (res.status === 401 && retry) {
      token = null;
      return apiGet(ctx, path, params, false);
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', 'RedGifs 请求失败', { statusCode: res.status });
    }
    try {
      return JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', 'RedGifs 返回的数据无效');
    }
  }

  function parseItem(g) {
    if (!g || typeof g !== 'object') return null;
    const id = String(g.id || '');
    const rawTitle = String(g.title || '').trim() || String(g.name || '').trim() || id;
    const title = rawTitle.trim();
    const urls = g.urls || {};
    const cover = safeHttps(urls.thumbnail || urls.poster || '');
    if (!ID_RE.test(id) || !title || !cover) return null;
    const w = Number(g.width);
    const h = Number(g.height);
    const aspect = (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) ? (w / h) : 1;
    const durationNum = Number(g.duration);
    const userName = String(g.userName || '').trim();
    const likesNum = Number(g.likes);
    const viewsNum = Number(g.views);
    const item = {
      id,
      title,
      cover,
      coverAspect: aspect,
      url: `${BASE}/watch/${id}`,
      mediaKind: 'video',
      mediaType: 'video',
    };
    if (userName) {
      item.authors = [userName];
      item.author = { name: userName, search: { keyword: userName } };
    }
    if (Number.isFinite(durationNum) && durationNum > 0) {
      item.duration = String(Math.round(durationNum));
    }
    if (Number.isFinite(likesNum) && likesNum > 0) item.likes = String(Math.round(likesNum));
    if (Number.isFinite(viewsNum) && viewsNum > 0) item.views = Math.round(viewsNum);
    if (item.likes || item.views) {
      item.stats = {
        likes: item.likes,
        views: item.views,
      };
    }
    return item;
  }

  async function fetchListing(ctx, req = {}, keyword) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const order = String((req.options && req.options.sort) || 'trending');
    if (order !== 'trending' && order !== 'latest') {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const searchText = keyword === undefined ? '' : String(keyword).slice(0, 100);
    const d = await apiGet(ctx, '/v2/gifs/search', {
      search_text: searchText,
      order,
      count: 20,
      page,
    });
    if (!d || !Array.isArray(d.gifs)) {
      throw Jmlis.error('PARSE', 'RedGifs 返回的数据无效');
    }
    const items = d.gifs.map(parseItem).filter(Boolean);
    if (d.gifs.length > 0 && !items.length) {
      throw Jmlis.error('PARSE', 'RedGifs 返回的数据无效');
    }
    return {
      items,
      page,
      hasNext: (Number(d.pages) || 0) > page || Boolean(d.cursor),
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'redgifs',
    name: 'RedGifs',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'en',
    color: '#E52D27',
    description: '短视频热门、搜索与 MP4 播放',
    homepage: `${BASE}/`,
    domains: ['redgifs.com'],
    network: { mode: 'native', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    idPattern: '^[A-Za-z0-9]{4,64}$',
    defaultFeed: 'trending',
    layout: 'shortVideo',
    pagination: 'infinite',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'trending',
        label: '热门',
        layout: 'shortVideo',
        pagination: 'infinite',
        options: [
          {
            key: 'sort',
            label: '排序',
            default: 'trending',
            options: SORT_OPTIONS,
          },
        ],
      },
      {
        key: 'categories',
        label: '标签',
        layout: 'shortVideo',
        pagination: 'infinite',
        options: [
          {
            key: 'tagGroup',
            label: '索引',
            default: 'popular',
            dynamic: true,
            options: [],
          },
          {
            key: 'tagRange',
            label: '范围',
            default: '1',
            dynamic: true,
            dependsOn: ['tagGroup'],
            options: [],
          },
          {
            key: 'tag',
            label: '标签',
            default: '',
            dynamic: true,
            dependsOn: ['tagGroup', 'tagRange'],
            options: [],
          },
          {
            key: 'sort',
            label: '排序',
            default: 'trending',
            options: SORT_OPTIONS,
          },
        ],
      },
    ],
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'trending',
        options: SORT_OPTIONS,
      },
    ],

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories') return [];
      const rows = await tagDirectory(this);
      const values = req.values || {};
      const group = String(values.tagGroup || 'popular');
      const bucket = (name) => (/^[a-z]/i.test(name) ? name[0].toLowerCase() : '09');
      if (req.filter === 'tagGroup') {
        const groups = new Set(rows.map((row) => bucket(row.name)));
        const keys = ['09', ...'abcdefghijklmnopqrstuvwxyz'.split('')].filter((x) => groups.has(x));
        return [
          { value: 'popular', label: '热门' },
          ...keys.map((x) => ({ value: x, label: x === '09' ? '0–9 / #' : x.toUpperCase() })),
        ];
      }
      if (!/^(popular|09|[a-z])$/.test(group)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const selected = group === 'popular'
        ? [...rows].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        : rows.filter((row) => bucket(row.name) === group).sort((a, b) => a.name.localeCompare(b.name));
      const count = Math.ceil(selected.length / TAG_PAGE_SIZE);
      if (count > MAX_TAG_PAGES) {
        throw Jmlis.error('PARSE', '分类列表解析失败');
      }
      if (req.filter === 'tagRange') {
        return Array.from({ length: count }, (_, i) => ({
          value: String(i + 1),
          label: `${i * TAG_PAGE_SIZE + 1}–${Math.min((i + 1) * TAG_PAGE_SIZE, selected.length)}`,
        }));
      }
      if (req.filter !== 'tag') return [];
      const range = Number(values.tagRange);
      if (!Number.isInteger(range) || range < 1 || range > count) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      return [
        { value: '', label: '全部' },
        ...selected
          .slice((range - 1) * TAG_PAGE_SIZE, range * TAG_PAGE_SIZE)
          .map((row) => ({ value: row.name, label: row.name })),
      ];
    },

    async feed(key, req = {}) {
      if (key !== 'trending' && key !== 'categories') {
        throw Jmlis.error('CONFIG', '未知热门列表');
      }
      const tag = String((req.options && req.options.tag) || '');
      if (key === 'categories' && tag) {
        const rows = await tagDirectory(this);
        if (!rows.some((row) => row.name === tag)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
      }
      return fetchListing(this, req, key === 'categories' ? tag : undefined);
    },

    async search(req = {}) {
      const q = String(req.keyword || '').trim();
      if (!q) return { items: [], page: Math.max(1, Math.floor(Number(req.page) || 1)), hasNext: false };
      return fetchListing(this, { ...req, options: req.filters || {} }, q);
    },

    async detail(value) {
      const id = validId(value);
      const d = await apiGet(this, `/v2/gifs/${id}`);
      const g = (d && d.gif) || d;
      const item = parseItem(g);
      if (!item) throw Jmlis.error('NOT_FOUND', '短视频不存在');
      return {
        ...item,
        description: String((g && g.description) || ''),
        chapters: null,
        singleChapterId: item.id,
        mediaKind: 'video',
        tags: [],
      };
    },

    async videos(value) {
      const id = validId(value);
      const d = await apiGet(this, `/v2/gifs/${id}`);
      const g = (d && d.gif) || d;
      const urls = (g && g.urls) || {};
      const out = [];
      for (const [label, rawUrl] of [['HD', urls.hd], ['SD', urls.sd]]) {
        const url = safeHttps(rawUrl);
        if (!url) continue;
        const u = Jmlis.url.parse(url, BASE);
        const format = u && /\.m3u8$/i.test(u.pathname) ? 'hls' : 'mp4';
        out.push({
          url,
          quality: '0',
          format,
          label,
          headers: { Referer: `${BASE}/` },
          preferred: out.length === 0,
        });
      }
      if (!out.length) throw Jmlis.error('UNSUPPORTED', '此短视频没有可用 MP4');
      return out;
    },
  });
})();
