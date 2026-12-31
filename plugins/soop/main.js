(() => {
  const BASE = 'https://live.sooplive.co.kr';
  const PLAY = 'https://play.sooplive.co.kr/';
  const LOGIN_URL = 'https://login.sooplive.com/';
  const COOKIE_URL = 'https://www.sooplive.com/';
  const SEARCH_API = 'https://sch.sooplive.co.kr/api.php';
  const ASSIGN_API = 'https://livestream-manager.sooplive.com/broad_stream_assign.html';
  const ID_RE = /^[A-Za-z0-9_]{1,64}\/[1-9]\d{0,11}$/;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
  const FEED_QUERIES = {
    sexy: '섹시',
    sexyDance: '섹시댄스',
    bikini: '비키니',
  };
  const SORT_OPTIONS = [
    { value: 'view_cnt', label: '观看最多' },
    { value: 'prefer', label: '推荐排序' },
    { value: 'score', label: '相关度' },
  ];
  const VALID_SORTS = new Set(SORT_OPTIONS.map((o) => o.value));
  const AUTH_COOKIE_NAMES = ['AuthTicket', 'PdboxTicket', 'UserTicket', 'PdboxUser', 'PdboxBbs'];

  function parseCookieHeader(header) {
    const out = {};
    for (const part of String(header || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) out[k] = v;
    }
    return out;
  }

  async function readCookies(ctx, url) {
    try {
      const raw = await ctx.cookies.get(url);
      if (typeof raw === 'string') return parseCookieHeader(raw);
      if (raw && typeof raw === 'object') return raw;
    } catch (_) {}
    return {};
  }

  function isPrivateOrLocalHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h.includes(':')) return true;
    if (!DOMAIN_RE.test(h)) return true;
    return false;
  }

  function publicHttpsUrl(value, base = PLAY) {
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
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
    return id;
  }

  function safeCover(value) {
    const u = publicHttpsUrl(value, PLAY);
    return u ? u.href : '';
  }

  function formatTags(values) {
    const tags = (Array.isArray(values) ? values : [])
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => x.trim());
    return tags;
  }

  function isAnonymous(row) {
    return (
      row &&
      row.is_password !== 'Y' &&
      !(Number(row.subscription_only) > 0) &&
      !(Number(row.broad_grade) > 0)
    );
  }

  function buildItem(row) {
    if (!row || typeof row !== 'object') return null;
    const id = `${String(row.user_id || '')}/${String(row.broad_no || '')}`;
    if (!ID_RE.test(id) || !row.broad_title) return null;
    const views = Number(row.total_view_cnt) || 0;
    const out = {
      id,
      title: String(row.broad_title),
      cover: safeCover(row.broad_thumb || row.broad_img),
      coverAspect: 16 / 9,
      url: PLAY + id,
      authors: row.user_nick ? [String(row.user_nick)] : [],
      views,
      tags: formatTags(row.hash_tags),
      mediaType: 'video',
      chapters: null,
      isLive: true,
    };
    if (!isAnonymous(row)) out.locked = true;
    if (views > 0) out.stats = { views: Math.floor(views) };
    if (row.user_nick) {
      out.author = {
        name: String(row.user_nick),
        handle: String(row.user_id || ''),
        search: { keyword: String(row.user_nick) },
      };
    }
    return out;
  }

  function buildList(rows, page, hasNext) {
    if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '直播数据无效');
    const items = rows.map(buildItem).filter(Boolean);
    return { items, page, hasNext };
  }

  async function fetchJson(ctx, url, opts = {}, isPost = false) {
    const headers = { Referer: PLAY, ...(opts.headers || {}) };
    const reqOpts = { headers, timeout: 15000 };
    if (opts.params) reqOpts.params = opts.params;
    if (isPost) {
      if (opts.form) {
        reqOpts.body = Jmlis.url.buildQuery(opts.form);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
      } else if (opts.body !== undefined) {
        reqOpts.body = opts.body;
      }
    }
    const res = isPost ? await ctx.http.post(url, reqOpts) : await ctx.http.get(url, reqOpts);
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '直播请求失败');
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

  function checkChannel(channel) {
    if (!channel || typeof channel !== 'object') throw Jmlis.error('PARSE', '直播数据无效');
    const result = Number(channel.RESULT);
    if (result === 0) throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
    if (result === -6) throw Jmlis.error('LOGIN_REQUIRED', '直播间需要原站认证或订阅');
    if (result < 0) throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
    if (result !== 1) throw Jmlis.error('PARSE', '直播数据无效');
    if (channel.BPWD === 'Y') throw Jmlis.error('LOGIN_REQUIRED', '直播间需要密码');
    return channel;
  }

  async function fetchChannel(ctx, value, allowLocked = false) {
    const id = validId(value);
    const [bid, bno] = id.split('/');
    const data = await fetchJson(ctx, `${BASE}/afreeca/player_live_api.php`, { form: { bid } }, true);
    const rawChannel = data && data.CHANNEL;
    if (!rawChannel || typeof rawChannel !== 'object') {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
    const result = Number(rawChannel.RESULT);
    if (result === 0) throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
    if (!allowLocked || result !== 1) {
      checkChannel(rawChannel);
    }
    const channel = rawChannel;
    if (
      String(channel.BNO) !== bno ||
      String(channel.BJID) !== bid ||
      channel.BSTATUS !== 'BROADING'
    ) {
      throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
    }
    return channel;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'soop',
    name: 'SOOP',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'ko',
    color: '#0569FF',
    description: '韩国 SOOP 直播间，支持搜索、排序与账号登录观看受限房间',
    homepage: 'https://www.sooplive.co.kr/',
    domains: ['sooplive.co.kr', 'sooplive.com', 'login.sooplive.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: PLAY },
    account: {
      type: 'cookies',
      loginUrl: LOGIN_URL,
      cookieUrl: COOKIE_URL,
    },
    idPattern: '^[A-Za-z0-9_]{1,64}/[1-9]\\d{0,11}$',
    linkPatterns: [
      'play\\.sooplive\\.(?:co\\.kr|com)/([A-Za-z0-9_]{1,64}/[1-9]\\d{0,11})(?:[/?#]|$)',
    ],
    defaultFeed: 'sexy',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    searchFilters: [
      { key: 'sort', label: '排序', default: 'view_cnt', options: SORT_OPTIONS },
    ],
    feeds: [
      {
        key: 'sexy',
        label: '性感直播',
        layout: 'grid',
        pagination: 'infinite',
        options: [{ key: 'sort', label: '排序', default: 'view_cnt', options: SORT_OPTIONS }],
      },
      {
        key: 'sexyDance',
        label: '性感舞蹈',
        layout: 'grid',
        pagination: 'infinite',
        options: [{ key: 'sort', label: '排序', default: 'view_cnt', options: SORT_OPTIONS }],
      },
      {
        key: 'bikini',
        label: '比基尼',
        layout: 'grid',
        pagination: 'infinite',
        options: [{ key: 'sort', label: '排序', default: 'view_cnt', options: SORT_OPTIONS }],
      },
    ],

    async feed(key, req = {}) {
      if (!Object.prototype.hasOwnProperty.call(FEED_QUERIES, key)) {
        throw Jmlis.error('CONFIG', '未知直播列表');
      }
      const sort = String((req.options && req.options.sort) || 'view_cnt');
      return this.search({ ...req, keyword: FEED_QUERIES[key], filters: { sort } });
    },

    async search(req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) return { items: [], page, hasNext: false };
      const rawSort = String((req && req.filters && req.filters.sort) || 'view_cnt');
      const szOrder = VALID_SORTS.has(rawSort) ? rawSort : 'view_cnt';
      const data = await fetchJson(this, SEARCH_API, {
        params: {
          m: 'liveSearch',
          v: '2.0',
          szKeyword: keyword,
          szOrder,
          nPageNo: page,
          nListCnt: 20,
        },
      });
      if (!data || String(data.RESULT) !== '1' || typeof data.HAS_MORE_LIST !== 'boolean') {
        throw Jmlis.error('PARSE', '直播数据无效');
      }
      return buildList(data.REAL_BROAD, page, data.HAS_MORE_LIST);
    },

    async detail(value) {
      const id = validId(value);
      const channel = await fetchChannel(this, id, true);
      if (!channel.TITLE) throw Jmlis.error('PARSE', '直播数据无效');
      const bjNick = channel.BJNICK ? String(channel.BJNICK) : '';
      const bjId = String(channel.BJID || id.split('/')[0]);
      const searchName = bjNick || bjId;
      const descParts = [];
      if (channel.BROAD_MEMO) descParts.push(String(channel.BROAD_MEMO).trim());
      else if (channel.CONTENT) descParts.push(String(channel.CONTENT).trim());
      if (channel.CATE_NM) descParts.push(`分类：${String(channel.CATE_NM).trim()}`);
      const viewsRaw = channel.VIEW_CNT != null ? channel.VIEW_CNT : channel.TOTAL_VIEW_CNT;
      const views = Number(viewsRaw);
      const isLocked =
        channel.BPWD === 'Y' ||
        Number(channel.BROAD_GRADE) > 0 ||
        Number(channel.SUBSCRIPTION_ONLY) > 0;
      const detail = {
        id,
        title: String(channel.TITLE),
        cover: safeCover(`https://liveimg.sooplive.com/m/${channel.BNO}`),
        coverAspect: 16 / 9,
        url: PLAY + id,
        description: descParts.filter(Boolean).join('\n'),
        authors: bjNick ? [bjNick] : [],
        author: bjNick
          ? { name: bjNick, handle: bjId, search: { keyword: searchName } }
          : { name: bjId, handle: bjId, search: { keyword: bjId } },
        tags: formatTags(channel.HASH_TAGS),
        mediaType: 'video',
        chapters: null,
        isLive: true,
      };
      if (isLocked) detail.locked = true;
      if (Number.isFinite(views) && views > 0) {
        detail.views = Math.floor(views);
        detail.stats = { views: Math.floor(views) };
      }
      return detail;
    },

    async videos(value) {
      const channel = await fetchChannel(this, value, false);
      const data = await fetchJson(
        this,
        `${BASE}/afreeca/player_live_api.php`,
        {
          form: {
            bno: channel.BNO,
            stream_type: 'common',
            type: 'aid',
            quality: 'master',
          },
        },
        true
      );
      const token = checkChannel(data && data.CHANNEL);
      if (typeof token.AID !== 'string' || !token.AID || typeof channel.CDN !== 'string' || !channel.CDN) {
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      const assigned = await fetchJson(this, ASSIGN_API, {
        params: {
          return_type: channel.CDN,
          broad_key: `${channel.BNO}-common-master-hls`,
        },
      });
      const url = publicHttpsUrl(assigned && assigned.view_url, PLAY);
      if (!url || !/\.m3u8$/i.test(url.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      url.searchParams.set('aid', token.AID);
      return [
        {
          url: url.href,
          quality: 'live',
          format: 'hls',
          label: '直播',
          preferred: true,
          headers: { Referer: PLAY },
        },
      ];
    },

    async checkAccount() {
      const c1 = await readCookies(this, COOKIE_URL);
      const c2 = await readCookies(this, 'https://www.sooplive.co.kr/');
      const merged = Object.assign({}, c2, c1);
      const hasAuth = AUTH_COOKIE_NAMES.some((k) => Boolean(merged[k]));
      if (!hasAuth) return { loggedIn: false, username: '' };
      return { loggedIn: true, username: '已登录' };
    },

    async logout() {
      if (this.cookies) {
        for (const u of [COOKIE_URL, 'https://www.sooplive.co.kr/', LOGIN_URL]) {
          const cookies = await readCookies(this, u);
          for (const name of Object.keys(cookies)) {
            try { await this.cookies.remove(u, name); } catch (_) {}
          }
        }
        try { await this.cookies.clear(); } catch (_) {}
      }
      return { ok: true };
    },
  });
})();
