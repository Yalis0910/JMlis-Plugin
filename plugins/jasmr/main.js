(() => {
  const BASE = 'https://www.jasmr.net';
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const PAGE_SIZE = 24;
  const ID_RE = /^(?:RJ|BJ|VJ)[0-9]{5,12}$/;
  const LANG_MAP = { JP: 'ja', CN: 'zh', EN: 'en', KO: 'ko', ES: 'es' };
  const ALLOWED_DATES = ['alltime', 'week', 'month', 'year'];
  const ALLOWED_SORTS = ['relevanceDescending', 'dateDescending', 'viewsDescending', 'likesDescending'];
  const ALLOWED_AGES = ['general', 'r15', 'r18'];
  const ALLOWED_TYPES = ['video', 'audio'];
  const ALLOWED_EXTS = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac', 'mp4', 'm3u8'];

  const TYPE_OPTIONS = [
    { value: 'video', label: '视频' },
    { value: 'audio', label: '音频' },
  ];

  const AGE_OPTIONS = [
    { value: 'all', label: '全部' },
    { value: 'general', label: '全年龄' },
    { value: 'r15', label: 'R15' },
    { value: 'r18', label: 'R18' },
  ];
  const DATE_OPTIONS = [
    { value: 'alltime', label: '全部' },
    { value: 'week', label: '本周' },
    { value: 'month', label: '本月' },
    { value: 'year', label: '近一年' },
  ];
  const SORT_OPTIONS = [
    { value: 'relevanceDescending', label: '相关度' },
    { value: 'dateDescending', label: '最新' },
    { value: 'viewsDescending', label: '热门' },
    { value: 'likesDescending', label: '点赞数' },
  ];

  const MIN_OPTIONS = [
    { value: '0', label: '不限' },
    { value: '10', label: '10分钟+' },
    { value: '30', label: '30分钟+' },
    { value: '60', label: '60分钟+' },
    { value: '120', label: '2小时+' },
  ];
  const MAX_OPTIONS = [
    { value: '0', label: '不限' },
    { value: '15', label: '15分钟内' },
    { value: '30', label: '30分钟内' },
    { value: '60', label: '60分钟内' },
    { value: '120', label: '2小时内' },
  ];
  const TRACKS_OPTIONS = [
    { value: 'false', label: '仅搜标题' },
    { value: 'true', label: '含曲目名' },
  ];

  function buildFilters(defaultSort) {
    return [
      { key: 'type', label: '类型', default: 'video', options: TYPE_OPTIONS },
      { key: 'age', label: '分级', default: 'all', options: AGE_OPTIONS },
      { key: 'date', label: '发布时间', default: 'alltime', options: DATE_OPTIONS },
      { key: 'sort', label: '排序', default: defaultSort, options: SORT_OPTIONS },
      { key: 'min', label: '最短时长', default: '0', options: MIN_OPTIONS },
      { key: 'max', label: '最长时长', default: '0', options: MAX_OPTIONS },
      { key: 'tracks', label: '搜索范围', default: 'false', options: TRACKS_OPTIONS },
    ];
  }

  function validId(value) {
    const id = String(value || '').trim().toUpperCase();
    if (!ID_RE.test(id)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return id;
  }

  function publicUrl(raw) {
    if (typeof raw !== 'string' || !raw) return '';
    const u = Jmlis.url.parse(raw, BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || u.hash) {
      return '';
    }
    const host = String(u.hostname || '').toLowerCase();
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
      return '';
    }
    return u.href;
  }

  function formatDuration(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s)) return s;
    const total = Math.floor(Number(s));
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const ss = String(sec).padStart(2, '0');
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
    return `${m}:${ss}`;
  }

  function getTitle(value) {
    if (typeof value === 'string') return value.trim();
    if (!value || typeof value !== 'object') return '';
    return String(value.japanese || value.english || value.chinese || '').trim();
  }

  function extOfUrl(urlStr) {
    const u = Jmlis.url.parse(urlStr, BASE);
    if (!u) return '';
    const parts = String(u.pathname || '').split('.');
    return parts.length > 1 ? parts.pop().toLowerCase() : '';
  }

  async function fetchJson(ctx, path, params) {
    const res = await ctx.http.get(BASE + path, { params });
    if (res.status === 401 || res.status === 403) {
      throw Jmlis.error('LOGIN_REQUIRED', '需要登录');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `HTTP ${res.status}`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    try {
      return JSON.parse(body);
    } catch (_) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
  }

  function normalizeAges(raw) {
    if (Array.isArray(raw)) return raw.map((v) => String(v || '').trim()).filter(Boolean);
    const s = String(raw == null ? 'all' : raw).trim();
    if (!s || s === 'all') return ALLOWED_AGES.slice();
    return [s];
  }

  function mapItem(value) {
    const id = validId(value && value.rjCode);
    const title = getTitle(value && value.title);
    if (!title) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    const cover = publicUrl((value && (value.image || value.thumbnail)) || '');
    const language = LANG_MAP[value && value.language] || '';
    const item = {
      id,
      title,
      cover,
      coverAspect: 1,
      duration: formatDuration(value && value.duration),
    };
    if (language) item.language = language;
    return item;
  }

  async function listing(ctx, req, defaultSort, keyword) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const selected = (req && (req.filters || req.options)) || {};
    const type = String(selected.type || 'video').trim().toLowerCase();
    const ages = normalizeAges(selected.age);
    const date = String(selected.date || 'alltime');
    const sort = String(selected.sort || defaultSort);
    const minRaw = selected.min;
    const min = minRaw === undefined || minRaw === null || String(minRaw).trim() === '' ? 0 : Number(String(minRaw).trim());
    const maxRaw = selected.max;
    const maxParsed = maxRaw === undefined || maxRaw === null || String(maxRaw).trim() === '' ? 0 : Number(String(maxRaw).trim());
    const max = maxParsed === 0 ? 6000 : maxParsed;
    const tracksRaw = selected.tracks;
    const tracks = tracksRaw === true || String(tracksRaw || '').trim().toLowerCase() === 'true';

    if (
      !ALLOWED_TYPES.includes(type) ||
      ages.some((age) => !ALLOWED_AGES.includes(age)) ||
      !ALLOWED_DATES.includes(date) ||
      !ALLOWED_SORTS.includes(sort) ||
      !Number.isSafeInteger(min) ||
      !Number.isSafeInteger(max) ||
      min < 0 ||
      max > 6000 ||
      min > max
    ) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    if (!ages.length) {
      return { items: [], page, totalPages: 1, hasNext: false };
    }

    const params = {
      page,
      limit: PAGE_SIZE,
      r18: ages.includes('r18'),
      r15: ages.includes('r15'),
      all: ages.includes('general'),
      type,
      date,
      min,
      max,
      tracks,
      exclude: '',
      sort,
    };
    if (keyword) params.search = keyword;

    const data = await fetchJson(ctx, '/api/v1/search', params);
    const totalCount = Number(data && data.totalCount);
    if (!data || !Array.isArray(data.results) || !Number.isFinite(totalCount)) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return {
      items: data.results.map(mapItem),
      page,
      total: totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / PAGE_SIZE)),
      hasNext: page * PAGE_SIZE < totalCount,
    };
  }

  async function fetchWork(ctx, workId) {
    const id = validId(workId);
    const value = await fetchJson(ctx, '/api/v1/videos', { code: id });
    if (!value || value.rjCode !== id || !getTitle(value.title)) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return value;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'jasmr',
    name: 'JASMR',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'asmr',
    language: 'ja',
    color: '#675B83',
    description: '日语同人音声与视频，外挂字幕暂不可用',
    homepage: BASE,
    domains: ['jasmr.net'],
    network: { mode: 'native', vpnHint: true },
    account: {
      type: 'cookies',
      loginUrl: BASE,
      cookieUrl: BASE,
    },
    imageHeaders: { Referer: `${BASE}/` },
    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'popular', label: '热门', options: buildFilters('viewsDescending'), layout: 'grid', pagination: 'paged' },
      { key: 'new', label: '最新', options: buildFilters('dateDescending'), layout: 'grid', pagination: 'paged' },
    ],
    searchFilters: buildFilters('relevanceDescending'),
    linkPatterns: ['jasmr\\.net/watch/((?:RJ|BJ|VJ)[0-9]{5,12})(?:/|[?#]|$)'],
    idPattern: '^((?:RJ|BJ|VJ)[0-9]{5,12})$',

    async feed(key, req) {
      if (key !== 'popular' && key !== 'new') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      return listing(this, req, key === 'popular' ? 'viewsDescending' : 'dateDescending', '');
    },

    async search(req) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) {
        return { items: [], page: 1, hasNext: false };
      }
      return listing(this, req, 'relevanceDescending', keyword);
    },

    async filterOptions(req) {
      const filter = req && req.filter;
      if (filter === 'type') return TYPE_OPTIONS;
      if (filter === 'age') return AGE_OPTIONS;
      if (filter === 'date') return DATE_OPTIONS;
      if (filter === 'sort') return SORT_OPTIONS;
      if (filter === 'min') return MIN_OPTIONS;
      if (filter === 'max') return MAX_OPTIONS;
      if (filter === 'tracks') return TRACKS_OPTIONS;
      return [];
    },

    async detail(workId) {
      const value = await fetchWork(this, workId);
      const item = mapItem(value);
      const circle = value.circle && typeof value.circle === 'object' ? value.circle : {};
      const authors = [circle.kana || circle.romaji].filter(Boolean);
      const out = {
        id: item.id,
        title: item.title,
        cover: item.cover,
        coverAspect: 1,
        duration: item.duration,
        url: `${BASE}/watch/${item.id}`,
        authors,
        description: getTitle(value.description),
        locked: value.earlyAccessLocked === true,
        chapters: null,
        singleChapterId: '_',
      };
      if (item.language) out.language = item.language;
      if (authors.length) out.authorSearch = { keyword: authors[0] };
      const uploaded = value.releaseDate || value.publishedAt || value.uploadDate || value.date || value.createdAt;
      if (typeof uploaded === 'string' && uploaded.trim()) {
        out.uploaded = uploaded.trim();
        out.publishedAt = uploaded.trim();
      }
      const stats = {};
      const viewsRaw = value.views ?? value.viewCount ?? value.plays;
      if (viewsRaw !== undefined && viewsRaw !== null && Number.isFinite(Number(viewsRaw))) {
        const views = Number(viewsRaw);
        if (views >= 0) {
          out.views = views;
          stats.views = views;
        }
      }
      const likesRaw = value.likes ?? value.likeCount ?? value.upvotes;
      if (likesRaw !== undefined && likesRaw !== null && String(likesRaw).trim() !== '') {
        out.likes = String(likesRaw);
        const likesNum = Number(likesRaw);
        if (Number.isFinite(likesNum) && likesNum >= 0) stats.likes = likesNum;
      }
      if (Object.keys(stats).length) out.stats = stats;
      if (Array.isArray(value.tags) && value.tags.length) {
        const tags = value.tags
          .map((t) => (typeof t === 'string' ? t : getTitle(t && (t.name || t))))
          .filter(Boolean);
        if (tags.length) out.tags = tags;
      }
      return out;
    },

    async videos(workId) {
      const value = await fetchWork(this, workId);
      if (value.earlyAccessLocked === true) {
        throw Jmlis.error('LOGIN_REQUIRED', '需要登录');
      }
      const url = publicUrl(value.source);
      if (!url) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      const ext = extOfUrl(url);
      if (!ALLOWED_EXTS.includes(ext)) {
        throw Jmlis.error('UNSUPPORTED', '媒体格式不支持');
      }
      return [
        {
          quality: '原画',
          url,
          format: ext === 'm3u8' ? 'hls' : ext,
          label: '原画',
          preferred: true,
          headers: { Referer: `${BASE}/` },
        },
      ];
    },

    async checkAccount() {
      try {
        const raw = await this.cookies.get(`${BASE}/`);
        const names = raw && typeof raw === 'object'
          ? Object.keys(raw)
          : String(raw || '').split(';').map((p) => p.split('=')[0].trim()).filter(Boolean);
        const loggedIn = names.some((n) => /(?:next-auth|session|auth|token|jwt|user|login|sid)/i.test(n));
        return { loggedIn };
      } catch (_) {
        return { loggedIn: false };
      }
    },

    async logout() {
      try {
        const raw = await this.cookies.get(`${BASE}/`);
        const names = raw && typeof raw === 'object'
          ? Object.keys(raw)
          : String(raw || '').split(';').map((p) => p.split('=')[0].trim()).filter(Boolean);
        for (const name of names) {
          try { await this.cookies.remove(`${BASE}/`, name); } catch (_) {}
        }
      } catch (_) {}
      try {
        await this.cookies.clear();
      } catch (_) {}
      return { ok: true };
    },
  });
})();
