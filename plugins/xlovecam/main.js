(() => {
  const BASE = 'https://www.xlovecam.com';
  const ID_RE = /^[A-Za-z0-9_-]{2,80}$/;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
  const MODEL_URI_RE = /^\/en\/models\/[a-z0-9-]{1,100}\/$/;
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
    const coverUrl = publicHttpsUrl(x.profileImg, BASE);
    if (!ID_RE.test(id) || !coverUrl) return null;
    const isLocked = x.showType !== 1;
    const out = {
      id,
      title: id,
      cover: coverUrl.href,
      coverAspect: 4 / 3,
      url: `${BASE}/en/model/${encodeURIComponent(id.toLowerCase())}/`,
      mediaType: 'video',
      chapters: null,
      isLive: true,
      author: { name: id, search: { keyword: id } },
    };
    if (isLocked) out.locked = true;
    const rating = Number(x.rating);
    if (Number.isFinite(rating) && rating > 0) out.rating = rating;
    const views = Number(x.viewerCount != null ? x.viewerCount : x.viewers);
    if (Number.isFinite(views) && views > 0) {
      out.views = Math.floor(views);
      out.stats = { views: Math.floor(views) };
    }
    return out;
  }

  function extractTagsFromPerformer(p, stream) {
    const out = [];
    const seen = new Set();
    const add = (val) => {
      const t = String(val || '').trim();
      if (!t) return;
      const key = t.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(t);
    };
    const country = p && (p.countryName || p.country);
    if (typeof country === 'string') add(country);
    for (const src of [p && p.tags, p && p.categories, stream && stream.tags]) {
      if (!Array.isArray(src)) continue;
      for (const item of src) {
        if (typeof item === 'string') add(item);
        else if (item && typeof item === 'object') add(item.name || item.title || item.label);
        if (out.length >= 20) break;
      }
      if (out.length >= 20) break;
    }
    return out;
  }

  function extractPerformer(data, id) {
    const chatPerf = data && data.chat && data.chat.performerInfo && data.chat.performerInfo.performer;
    const bioPerf = data && data.bioPageData && data.bioPageData.performer;
    const p = chatPerf || bioPerf;
    if (!p || String(p.nickname || '').toLowerCase() !== id.toLowerCase()) return null;
    const stream = p.liveStreamInfo || p.streamInfo || {};
    const rawDesc = p.description || p.bio || p.presentation || p.aboutMe || '';
    const viewsRaw = stream.viewerCount != null ? stream.viewerCount : (stream.viewers != null ? stream.viewers : p.viewerCount);
    const views = Number(viewsRaw);
    return {
      nickname: p.nickname,
      profileImg: p.profileImg || stream.profileImg,
      avatar: p.avatar || p.avatarImg || p.profileImg || stream.profileImg,
      hlsPlaylist: stream.hlsPlaylist || p.hlsPlaylistFree,
      rating: stream.rating != null ? stream.rating : p.rating,
      showType: stream.showType != null ? stream.showType : p.showType,
      online: p.online != null ? p.online : p.isOnline,
      description: rawDesc ? Jmlis.utils.collapseWhitespace(String(rawDesc)) : '',
      tags: extractTagsFromPerformer(p, stream),
      country: typeof (p.countryName || p.country) === 'string' ? String(p.countryName || p.country).trim() : '',
      views: Number.isFinite(views) && views > 0 ? Math.floor(views) : 0,
    };
  }

  function extractSortOptions(data) {
    const sortObj = data && data.online && data.online.sort;
    const raw = sortObj && (Array.isArray(sortObj.data) ? sortObj.data : (Array.isArray(sortObj.items) ? sortObj.items : (Array.isArray(sortObj.list) ? sortObj.list : [])));
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const val = item.id != null ? String(item.id) : (item.value != null ? String(item.value) : '');
      const label = String(item.title || item.label || item.name || val).trim();
      if (!val || seen.has(val)) continue;
      seen.add(val);
      out.push({ value: val, label });
    }
    return out;
  }

  async function postOnlineList(ctx, data, { path = '/en/', page = 1, from = 0, nextData = {}, nickname = '', sortId, vip = 0, recent = 0 }) {
    const token = data && data.Config && data.Config.csrfProtectionToken;
    if (typeof token !== 'string' || !token) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
    const defaultSort = (data && data.online && data.online.sort && data.online.sort.selected) || 35;
    const parsedSort = sortId !== undefined && sortId !== '' && Number.isFinite(Number(sortId))
      ? Number(sortId)
      : defaultSort;
    const input = {
      config: {
        filter: (data && data.online && data.online.filter && data.online.filter.selected) || {},
        nickname: String(nickname || ''),
        favorite: 0,
        recent: recent ? 1 : 0,
        vip: vip ? 1 : 0,
        sort: { id: parsedSort },
      },
      offset: { from, length: 25 },
      origin: from > 0 ? 'btn-more' : 'filter',
      stat: 0,
      data: nextData || {},
      csrfProtectionToken: token,
    };
    const res = await ctx.http.post(
      `${BASE}/performerAction/onlineList/?x-req=${page}&x-off-s=${from}`,
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: `${BASE}${path}`,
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
      return parsed && parsed.content;
    } catch (_) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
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
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'en',
    color: '#990000',
    description: '公开直播间',
    homepage: `${BASE}/en/`,
    domains: ['xlovecam.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/en/` },
    idPattern: '^[A-Za-z0-9_-]{2,80}$',
    linkPatterns: [
      'xlovecam\\.com/(?:[a-z]{2}/)?model/([A-Za-z0-9_-]{2,80})(?:/|[?#]|$)',
    ],
    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    searchHint: '搜索主播昵称',
    searchFilters: [
      { key: 'sort', label: '排序', default: '', dynamic: true, options: [{ value: '', label: '默认' }] },
      {
        key: 'vip',
        label: 'VIP',
        default: '0',
        options: [
          { value: '0', label: '全部' },
          { value: '1', label: '仅 VIP' },
        ],
      },
      {
        key: 'recent',
        label: '新开播',
        default: '0',
        options: [
          { value: '0', label: '全部' },
          { value: '1', label: '仅新开播' },
        ],
      },
    ],
    feeds: [
      {
        key: 'popular',
        label: '热门',
        layout: 'grid',
        pagination: 'infinite',
        options: [
          {
            key: 'group',
            label: '分组',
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
          {
            key: 'sort',
            label: '排序',
            default: '',
            dynamic: true,
            options: [{ value: '', label: '默认' }],
          },
          {
            key: 'vip',
            label: 'VIP',
            default: '0',
            options: [
              { value: '0', label: '全部' },
              { value: '1', label: '仅 VIP' },
            ],
          },
          {
            key: 'recent',
            label: '新开播',
            default: '0',
            options: [
              { value: '0', label: '全部' },
              { value: '1', label: '仅新开播' },
            ],
          },
        ],
      },
    ],

    async filterOptions(req = {}) {
      if (req.filter === 'sort') {
        try {
          const data = await fetchPageData(this, '/en/');
          const opts = extractSortOptions(data);
          return [{ value: '', label: '默认' }, ...opts];
        } catch (_) {
          return [{ value: '', label: '默认' }];
        }
      }
      if (req.scope !== 'feed' || req.feed !== 'popular') return [];
      const data = await fetchPageData(this, '/en/');
      const groups = data && data.online && data.online.filter && data.online.filter.data;
      if (!Array.isArray(groups)) throw Jmlis.error('PARSE', '直播数据无效');
      const usable = (g) =>
        g &&
        Array.isArray(g.itemList) &&
        g.itemList.some((x) => x && MODEL_URI_RE.test(String(x.uri || '')));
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
          .filter((x) => x && MODEL_URI_RE.test(String(x.uri || '')))
          .map((x) => ({ value: String(x.uri), label: String(x.title || x.uri) })),
      ];
    },

    async feed(key, req = {}) {
      if (key !== 'popular') throw Jmlis.error('CONFIG', '未知直播列表');
      const opts = (req && req.options) || {};
      const path = String(opts.category || '/en/');
      if (path !== '/en/' && !MODEL_URI_RE.test(path)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const sort = opts.sort != null ? String(opts.sort) : '';
      const vip = opts.vip === '1' || opts.vip === 1 || opts.vip === true ? 1 : 0;
      const recent = opts.recent === '1' || opts.recent === 1 || opts.recent === true ? 1 : 0;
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
        result = await postOnlineList(this, data, {
          path,
          page,
          from,
          nextData: next,
          sortId: sort,
          vip,
          recent,
        });
      } else if (sort || vip || recent) {
        const initNext = result && result.nextQuery && typeof result.nextQuery === 'object'
          ? { ...result.nextQuery, from: 0 }
          : {};
        result = await postOnlineList(this, data, {
          path,
          page: 1,
          from: 0,
          nextData: initNext,
          sortId: sort,
          vip,
          recent,
        });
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

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (!keyword) return { items: [], page, hasNext: false };
      const filters = (req && req.filters) || {};
      const sort = filters.sort != null ? String(filters.sort) : '';
      const vip = filters.vip === '1' || filters.vip === 1 || filters.vip === true ? 1 : 0;
      const recent = filters.recent === '1' || filters.recent === 1 || filters.recent === true ? 1 : 0;
      const data = await fetchPageData(this, '/en/');
      let from = 0;
      let nextData = {};
      if (page > 1) {
        let next;
        try {
          next = JSON.parse(String((req && req.cursor) || ''));
        } catch (_) {
          throw Jmlis.error('CONFIG', '直播分页参数无效');
        }
        if (
          !next ||
          next.keyword !== keyword ||
          !Number.isInteger(next.from) ||
          next.from < 25 ||
          next.from > 10000 ||
          !Number.isInteger(next.time)
        ) {
          throw Jmlis.error('CONFIG', '直播分页参数无效');
        }
        from = next.from;
        delete next.keyword;
        nextData = next;
      } else {
        const initList = data && data.online && data.online.performerList;
        if (initList && initList.nextQuery && typeof initList.nextQuery === 'object') {
          nextData = { ...initList.nextQuery, from: 0 };
        }
      }
      const result = await postOnlineList(this, data, {
        path: '/en/',
        page,
        from,
        nextData,
        nickname: keyword,
        sortId: sort,
        vip,
        recent,
      });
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
              keyword,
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
      if (!x || !(x.online === 1 || x.online === true)) {
        throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
      }
      const coverUrl = publicHttpsUrl(x.profileImg, BASE);
      const avatarUrl = publicHttpsUrl(x.avatar, BASE);
      const author = { name: id, search: { keyword: id } };
      if (avatarUrl) author.avatar = avatarUrl.href;
      const detail = {
        id,
        title: id,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 4 / 3,
        url: `${BASE}/en/model/${encodeURIComponent(id.toLowerCase())}/`,
        mediaType: 'video',
        chapters: null,
        isLive: true,
        authors: [id],
        author,
        tags: x.tags || [],
        description: x.description || '',
      };
      if (x.country) detail.subtitle = x.country;
      if (x.showType !== 1) detail.locked = true;
      if (x.views > 0) {
        detail.views = x.views;
        detail.stats = { views: x.views };
      }
      return detail;
    },

    async videos(value) {
      const id = validId(value);
      const data = await fetchPageData(this, `/en/model/${encodeURIComponent(id.toLowerCase())}/`);
      const x = extractPerformer(data, id);
      if (!x || !(x.online === 1 || x.online === true)) {
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      if (x.showType !== 1) {
        throw Jmlis.error('LOGIN_REQUIRED', '该直播间为非公开或付费房间');
      }
      const media = publicHttpsUrl(x.hlsPlaylist, BASE);
      if (!media) {
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      return [
        {
          url: media.href,
          quality: 'live',
          format: 'hls',
          label: '直播',
          preferred: true,
          headers: { Referer: `${BASE}/en/` },
        },
      ];
    },
  });
})();
