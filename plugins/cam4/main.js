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
    if (!ID_RE.test(id) || !row || row.showType !== 'PUBLIC_SHOW') return null;
    const cover = String((row.preview && row.preview.poster) || '');
    return {
      id,
      title: id,
      cover,
      coverAspect: 16 / 9,
      url: `${BASE}/${id}`,
      mediaType: 'video',
      chapters: null,
    };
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
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'en',
    color: '#ff5a5f',
    description: '公开直播间',
    homepage: `${BASE}/`,
    domains: ['cam4.com'],
    network: { mode: 'native', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[A-Za-z0-9_]{1,80}$',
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
      if (values.size < 2) {
        throw Jmlis.error('PARSE', '分类列表解析失败');
      }
      return [...values.entries()].map(([value, label]) => ({ value, label }));
    },

    async feed(key, req = {}) {
      if (key !== 'popular') throw Jmlis.error('CONFIG', '未知直播列表');
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const gender = String((req && req.options && req.options.gender) || 'female');
      return fetchList(this, page, gender);
    },

    async detail(value) {
      const id = validId(value);
      const d = await fetchStreamInfo(this, id, false);
      const media = publicHttpsUrl(d && (d.cdnURL || d.edgeURL), BASE);
      if (!media) throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      return {
        id,
        title: id,
        url: `${BASE}/${id}`,
        cover: '',
        description: '',
        tags: [],
        chapters: null,
        mediaType: 'video',
      };
    },

    async videos(value) {
      const id = validId(value);
      const d = await fetchStreamInfo(this, id, true);
      const media = publicHttpsUrl(d && (d.cdnURL || d.edgeURL), BASE);
      if (!media) throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      return [
        {
          url: media.href,
          format: 'hls',
          label: '直播',
          preferred: true,
          headers: { Referer: `${BASE}/` },
        },
      ];
    },
  });
})();
