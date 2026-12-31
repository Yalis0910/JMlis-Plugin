(() => {
  const BASE = 'https://www.xlovecam.com';
  const ID_RE = /^[A-Za-z0-9_-]{2,80}$/;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
  const MODEL_URI_RE = /^\/en\/models\/[a-z0-9-]{1,100}\/$/;
  const MODEL_URI_ANY_RE = /^\/en\/models\/[a-z0-9-]+\/$/;
  const APP_DATA_RE = /<script[^>]+id=["']app-data["'][^>]*>([\s\S]*?)<\/script>/i;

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

  function parseAppData(html) {
    const m = String(html || '').match(APP_DATA_RE);
    if (!m) throw Jmlis.error('PARSE', '直播数据无效');
    try {
      return JSON.parse(m[1]);
    } catch (_) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
  }

  async function fetchPageData(ctx, path) {
    const res = await ctx.http.get(BASE + path, { timeout: 30000 });
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '直播请求失败');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '直播请求失败', { statusCode: res.status });
    }
    return parseAppData(res.body);
  }

  function buildItem(x) {
    if (!x || typeof x !== 'object') return null;
    const id = String(x.nickname || '');
    const cover = String(x.profileImg || '');
    const hls = String(x.hlsPlaylist || '');
    if (!ID_RE.test(id) || !cover || !hls || x.showType !== 1) return null;
    const out = {
      id,
      title: id,
      cover,
      coverAspect: 4 / 3,
      url: `${BASE}/en/model/${encodeURIComponent(id.toLowerCase())}/`,
      mediaType: 'video',
      chapters: null,
    };
    const rating = Number(x.rating);
    if (Number.isFinite(rating) && rating > 0) out.rating = rating;
    return out;
  }

  function extractPerformer(data, id) {
    const chatPerf = data && data.chat && data.chat.performerInfo && data.chat.performerInfo.performer;
    const bioPerf = data && data.bioPageData && data.bioPageData.performer;
    const p = chatPerf || bioPerf;
    if (!p || String(p.nickname || '').toLowerCase() !== id.toLowerCase()) return null;
    const stream = p.liveStreamInfo || p.streamInfo || {};
    return {
      nickname: p.nickname,
      profileImg: p.profileImg || stream.profileImg,
      hlsPlaylist: stream.hlsPlaylist || p.hlsPlaylistFree,
      rating: stream.rating,
      showType: stream.showType != null ? stream.showType : p.showType,
      online: p.online != null ? p.online : p.isOnline,
    };
  }

  function encodeNestedForm(input) {
    const pairs = [];
    function add(prefix, value) {
      if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
          add(prefix ? `${prefix}[${k}]` : k, v);
        }
      } else if (value !== undefined) {
        pairs.push(
          `${encodeURIComponent(prefix)}=${encodeURIComponent(value == null ? '' : String(value))}`
        );
      }
    }
    for (const [k, v] of Object.entries(input)) {
      add(k, v);
    }
    return pairs.join('&');
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'xlovecam',
    name: 'XloveCam',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'en',
    color: '#990000',
    description: '公开直播间',
    homepage: `${BASE}/en/`,
    domains: ['xlovecam.com'],
    network: { mode: 'native', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/en/` },
    idPattern: '^[A-Za-z0-9_-]{2,80}$',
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
            key: 'group',
            label: '分类',
            default: '10',
            dynamic: true,
            options: [],
          },
          {
            key: 'category',
            label: '分类',
            default: '',
            dynamic: true,
            dependsOn: ['group'],
            options: [{ value: '', label: '全部' }],
          },
        ],
      },
    ],

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'popular') return [];
      const data = await fetchPageData(this, '/en/');
      const groups = data && data.online && data.online.filter && data.online.filter.data;
      if (!Array.isArray(groups)) throw Jmlis.error('PARSE', '直播数据无效');
      const usable = (g) =>
        g &&
        Array.isArray(g.itemList) &&
        g.itemList.some((x) => x && MODEL_URI_ANY_RE.test(String(x.uri || '')));
      if (req.filter === 'group') {
        return groups.filter(usable).map((g) => ({ value: String(g.id), label: String(g.title || g.id) }));
      }
      if (req.filter !== 'category') return [];
      const groupId = String((req.values && req.values.group) || '10');
      const group = groups.find((g) => String(g && g.id) === groupId);
      const list = group && Array.isArray(group.itemList) ? group.itemList : [];
      return [
        { value: '', label: '全部' },
        ...list
          .filter((x) => x && MODEL_URI_ANY_RE.test(String(x.uri || '')))
          .map((x) => ({ value: String(x.uri), label: String(x.title || x.uri) })),
      ];
    },

    async feed(key, req = {}) {
      if (key !== 'popular') throw Jmlis.error('CONFIG', '未知直播列表');
      const path = String((req && req.options && req.options.category) || '/en/');
      if (path !== '/en/' && !MODEL_URI_RE.test(path)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const data = await fetchPageData(this, path);
      let result = data && data.online && data.online.performerList;
      if (page > 1) {
        let next;
        try {
          next = JSON.parse(String((req && req.cursor) || ''));
        } catch (_) {
          throw Jmlis.error('CONFIG', '直播分页参数无效');
        }
        if (
          !next ||
          next.path !== path ||
          !Number.isInteger(next.from) ||
          next.from < 25 ||
          next.from > 10000 ||
          !Number.isInteger(next.time)
        ) {
          throw Jmlis.error('CONFIG', '直播分页参数无效');
        }
        const from = next.from;
        delete next.path;
        const token = data && data.Config && data.Config.csrfProtectionToken;
        if (typeof token !== 'string' || !token) {
          throw Jmlis.error('PARSE', '直播数据无效');
        }
        const input = {
          config: {
            filter: (data && data.online && data.online.filter && data.online.filter.selected) || {},
            nickname: '',
            favorite: 0,
            recent: 0,
            vip: 0,
            sort: {
              id: (data && data.online && data.online.sort && data.online.sort.selected) || 35,
            },
          },
          offset: { from, length: 25 },
          origin: 'btn-more',
          stat: 0,
          data: next,
          csrfProtectionToken: token,
        };
        const res = await this.http.post(
          `${BASE}/performerAction/onlineList/?x-req=${page}&x-off-s=${from}`,
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-Requested-With': 'XMLHttpRequest',
              Referer: `${BASE}/en/`,
            },
            body: encodeNestedForm(input),
            timeout: 30000,
          }
        );
        if (!res || typeof res.status !== 'number') {
          throw Jmlis.error('NETWORK', '直播请求失败');
        }
        if (res.status < 200 || res.status >= 300) {
          throw Jmlis.error('HTTP', '直播请求失败', { statusCode: res.status });
        }
        try {
          const parsed = JSON.parse(String(res.body || ''));
          result = parsed && parsed.content;
        } catch (_) {
          throw Jmlis.error('PARSE', '直播数据无效');
        }
      }
      if (!result || !Array.isArray(result.performerList)) {
        throw Jmlis.error('PARSE', '直播数据无效');
      }
      const next = result.nextQuery;
      const hasNext =
        result.moreItemAvailable === true &&
        Boolean(next) &&
        Number.isInteger(next.from) &&
        Number.isInteger(next.time);
      return {
        items: result.performerList.map(buildItem).filter(Boolean),
        page,
        hasNext,
        cursor: hasNext
          ? JSON.stringify({
              path,
              from: next.from,
              time: next.time,
              off: next.off != null ? next.off : null,
            })
          : null,
      };
    },

    async detail(value) {
      const id = validId(value);
      const data = await fetchPageData(this, `/en/model/${encodeURIComponent(id.toLowerCase())}/`);
      const x = extractPerformer(data, id);
      if (!x || x.showType !== 1 || !(x.online === 1 || x.online === true)) {
        throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
      }
      const row = buildItem(x) || {
        id,
        title: id,
        cover: String(x.profileImg || ''),
        coverAspect: 4 / 3,
        url: `${BASE}/en/model/${encodeURIComponent(id.toLowerCase())}/`,
        mediaType: 'video',
        chapters: null,
      };
      return { ...row, tags: [], description: '' };
    },

    async videos(value) {
      const id = validId(value);
      const data = await fetchPageData(this, `/en/model/${encodeURIComponent(id.toLowerCase())}/`);
      const x = extractPerformer(data, id);
      const media = x ? publicHttpsUrl(x.hlsPlaylist, BASE) : null;
      if (!media || x.showType !== 1 || !(x.online === 1 || x.online === true)) {
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      return [
        {
          url: media.href,
          format: 'hls',
          label: '直播',
          preferred: true,
          headers: { Referer: `${BASE}/en/` },
        },
      ];
    },
  });
})();
