(() => {
  const BASE = 'https://live.sooplive.co.kr';
  const PLAY = 'https://play.sooplive.co.kr/';
  const SEARCH_API = 'https://sch.sooplive.co.kr/api.php';
  const ASSIGN_API = 'https://livestream-manager.sooplive.com/broad_stream_assign.html';
  const ID_RE = /^[A-Za-z0-9_]{1,64}\/[1-9]\d{0,11}$/;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
  const FEED_QUERIES = {
    sexy: '섹시',
    sexyDance: '섹시댄스',
    bikini: '비키니',
  };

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

  function matchesFocus(row) {
    const category = Number(row && (row.broad_cate_no != null ? row.broad_cate_no : row.CATE));
    if (category !== 130000 && category !== 30001) return false;
    const values = row && (row.hash_tags != null ? row.hash_tags : row.HASH_TAGS);
    const tags = (Array.isArray(values) ? values : [])
      .filter((x) => typeof x === 'string')
      .map((x) => x.trim());
    const has = (pattern) => tags.some((tag) => pattern.test(tag));
    return (
      has(/^(?:섹시댄스|섹시여캠|섹시남캠)$/) ||
      (has(/^(?:여캠|남캠|신입여캠|신입남캠)$/) &&
        (has(/^(?:비키니|란제리)$/) || (has(/^섹시$/) && has(/^댄스$/))))
    );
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
    if (!isAnonymous(row) || !matchesFocus(row)) return null;
    return {
      id,
      title: String(row.broad_title),
      cover: safeCover(row.broad_thumb || row.broad_img),
      coverAspect: 16 / 9,
      url: PLAY + id,
      authors: row.user_nick ? [String(row.user_nick)] : [],
      views: Number(row.total_view_cnt) || 0,
      tags: formatTags(row.hash_tags),
      mediaType: 'video',
      chapters: null,
    };
  }

  function buildList(rows, page, hasNext) {
    if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '直播数据无效');
    if (
      rows.some(
        (row) => !row || typeof row !== 'object' || !row.user_id || !row.broad_no || !row.broad_title
      )
    ) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
    const items = rows.map(buildItem).filter(Boolean);
    if (rows.length && !items.length && rows.some((row) => matchesFocus(row) && isAnonymous(row))) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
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

  async function fetchChannel(ctx, value) {
    const id = validId(value);
    const [bid, bno] = id.split('/');
    const data = await fetchJson(ctx, `${BASE}/afreeca/player_live_api.php`, { form: { bid } }, true);
    const channel = checkChannel(data && data.CHANNEL);
    if (
      String(channel.BNO) !== bno ||
      String(channel.BJID) !== bid ||
      channel.BSTATUS !== 'BROADING'
    ) {
      throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
    }
    if (!matchesFocus(channel)) {
      throw Jmlis.error('UNSUPPORTED', '直播内容不符合本站点范围');
    }
    return channel;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'soop',
    name: 'SOOP',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'ko',
    color: '#0569FF',
    description: '韩国性感舞蹈与比基尼直播，按原站标签筛选',
    homepage: 'https://www.sooplive.co.kr/',
    domains: ['sooplive.co.kr', 'sooplive.com'],
    network: { mode: 'native', origin: 'https://play.sooplive.co.kr', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: 'https://play.sooplive.co.kr' },
    imageHeaders: { Referer: PLAY },
    idPattern: '^[A-Za-z0-9_]{1,64}/[1-9]\\d{0,11}$',
    linkPatterns: [
      'play\\.sooplive\\.(?:co\\.kr|com)/([A-Za-z0-9_]{1,64}/[1-9]\\d{0,11})(?:[/?#]|$)',
    ],
    defaultFeed: 'sexy',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'sexy', label: '性感直播', layout: 'grid', pagination: 'infinite' },
      { key: 'sexyDance', label: '性感舞蹈', layout: 'grid', pagination: 'infinite' },
      { key: 'bikini', label: '比基尼', layout: 'grid', pagination: 'infinite' },
    ],

    async feed(key, req = {}) {
      if (!Object.prototype.hasOwnProperty.call(FEED_QUERIES, key)) {
        throw Jmlis.error('CONFIG', '未知直播列表');
      }
      return this.search({ ...req, keyword: FEED_QUERIES[key] });
    },

    async search(req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) return { items: [], page, hasNext: false };
      const data = await fetchJson(this, SEARCH_API, {
        params: {
          m: 'liveSearch',
          v: '2.0',
          szKeyword: keyword,
          szOrder: 'view_cnt',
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
      const channel = await fetchChannel(this, id);
      if (!channel.TITLE) throw Jmlis.error('PARSE', '直播数据无效');
      return {
        id,
        title: String(channel.TITLE),
        cover: safeCover(`https://liveimg.sooplive.com/m/${channel.BNO}`),
        coverAspect: 16 / 9,
        url: PLAY + id,
        authors: channel.BJNICK ? [String(channel.BJNICK)] : [],
        tags: formatTags(channel.HASH_TAGS),
        mediaType: 'video',
        chapters: null,
      };
    },

    async videos(value) {
      const channel = await fetchChannel(this, value);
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
          format: 'hls',
          label: '直播',
          preferred: true,
          headers: { Referer: PLAY },
        },
      ];
    },
  });
})();
