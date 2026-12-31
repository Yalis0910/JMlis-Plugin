(() => {
  const BASE = 'https://zh.stripchat.com';
  const STATIC_COVER_BASE = 'https://static-proxy.strpst.com';
  const ID_RE = /^[1-9]\d{5,11}$/;
  const STREAM_RE = /^\d{6,12}$/;
  const ASIAN_COUNTRY_RE = /^(?:cn|tw|jp|kr|hk|mo|sg|my)$/;
  const ASIAN_TAG_RE = /(?:chinese|japanese|korean|taiwan|asian|hong[ -]?kong|singapore|malaysia|中国|中文|日本|韩国|台湾|亞洲|亚洲)/i;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
  const HOST_RE = /^[a-z0-9.-]+$/i;
  const ROOM_TTL_MS = 15 * 60 * 1000;
  const ROOM_CACHE_LIMIT = 300;
  const HLS_DOMAIN_TTL_MS = 6 * 3600 * 1000;
  const DEFAULT_HLS_DOMAIN = 'doppiocdn.org';
  const PKEY = 'B0p93vi8Uj6AYyZb';

  function isPrivateOrLocalHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h.includes(':')) return true;
    if (!DOMAIN_RE.test(h)) return true;
    return false;
  }

  function publicHttpsUrl(value, base) {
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
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '直播间编号无效');
    return id;
  }

  function safeCover(value) {
    const u = publicHttpsUrl(value, STATIC_COVER_BASE);
    return u ? u.href : '';
  }

  function isAsian(row, context = '') {
    const gender = String((row && (row.broadcastGender || row.gender)) || '').toLowerCase();
    if (gender !== 'female' && gender !== 'females') return false;
    const country = String((row && row.country) || '').toLowerCase();
    if (ASIAN_COUNTRY_RE.test(country)) return true;
    const parts = [];
    if (row && Array.isArray(row.tags)) parts.push(...row.tags);
    if (row && Array.isArray(row.lastTagsAliases)) parts.push(...row.lastTagsAliases);
    if (row && Array.isArray(row.tagGroups)) {
      for (const grp of row.tagGroups) {
        if (grp && Array.isArray(grp.tags)) parts.push(...grp.tags);
      }
    }
    if (context) parts.push(String(context));
    return ASIAN_TAG_RE.test(parts.join(' ').toLowerCase());
  }

  function buildItem(row, context = '') {
    const id = String((row && row.id) || '');
    if (!ID_RE.test(id) || !row || !row.username || row.status !== 'public' || row.isLive !== true) {
      return null;
    }
    if (!isAsian(row, context)) return null;
    const cover = safeCover(row.previewUrlThumbSmall || row.previewUrlThumbBig || row.avatarUrl);
    const out = {
      id,
      title: String(row.username),
      cover,
      coverAspect: 16 / 9,
      url: `${BASE}/${encodeURIComponent(row.username)}`,
      mediaType: 'video',
      chapters: null,
    };
    const viewers = Number(row.viewersCount);
    if (Number.isFinite(viewers) && viewers > 0) out.views = viewers;
    return out;
  }

  function isCloudflareResponse(res) {
    if (!res || (res.status !== 403 && res.status !== 503)) return false;
    const server = String((res.headers && res.headers.server) || '').toLowerCase();
    const body = String(res.body || '').toLowerCase();
    return (
      server.includes('cloudflare') ||
      body.includes('attention required') ||
      body.includes('you have been blocked') ||
      body.includes('cf-browser-verification') ||
      body.includes('challenges.cloudflare.com')
    );
  }

  async function fetchJson(ctx, path) {
    const res = await ctx.http.get(BASE + path, {
      headers: { Referer: `${BASE}/` },
      timeout: 20000,
    });
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '直播请求失败');
    }
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '直播间不存在', { statusCode: 404 });
    }
    if (isCloudflareResponse(res)) {
      throw Jmlis.error('CLOUDFLARE', '站点触发 Cloudflare 安全验证，请完成验证后重试', {
        statusCode: res.status,
      });
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `直播请求失败 (HTTP ${res.status})`, { statusCode: res.status });
    }
    try {
      return JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
  }

  async function rememberRooms(ctx, rows) {
    let saved = {};
    try {
      const existing = await ctx.store.get('rooms');
      if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        saved = existing;
      }
    } catch (_) {}
    const now = Date.now();
    for (const row of rows) {
      const id = String((row && row.id) || '');
      const stream = String((row && row.streamName) || id);
      if (!ID_RE.test(id) || !STREAM_RE.test(stream)) continue;
      delete saved[id];
      const title = String((row && row.username) || '').trim();
      const cover = safeCover(
        row && (row.previewUrlThumbBig || row.previewUrlThumbSmall || row.avatarUrl)
      );
      const viewers = Number(row && row.viewersCount);
      const entry = {
        stream,
        hls: String((row && row.hlsPlaylist) || ''),
        at: now,
      };
      if (title) entry.title = title;
      if (cover) entry.cover = cover;
      if (Number.isFinite(viewers) && viewers > 0) entry.views = viewers;
      saved[id] = entry;
    }
    const ids = Object.keys(saved);
    const excess = Math.max(0, ids.length - ROOM_CACHE_LIMIT);
    for (let i = 0; i < excess; i++) {
      delete saved[ids[i]];
    }
    try {
      await ctx.store.set('rooms', saved);
    } catch (_) {}
  }

  async function getCachedRoom(ctx, id) {
    try {
      const saved = await ctx.store.get('rooms');
      const room = saved && typeof saved === 'object' ? saved[id] : null;
      if (room && Date.now() - Number(room.at || 0) < ROOM_TTL_MS) {
        return room;
      }
    } catch (_) {}
    return null;
  }

  async function fetchRoom(ctx, value) {
    const id = validId(value);
    const data = await fetchJson(ctx, `/api/front/v2/models/${id}/cam`);
    const profile = data && data.user;
    const user = profile && profile.user;
    const cam = data && data.cam;
    if (!user || String(user.id) !== id || user.isDeleted === true) {
      throw Jmlis.error('NOT_FOUND', '直播间不存在');
    }
    const tagged = {
      ...user,
      tags: profile.tags || user.tags,
      tagGroups: profile.tagGroups || user.tagGroups,
      lastTagsAliases: profile.lastTagsAliases || user.lastTagsAliases,
    };
    if (
      user.status !== 'public' ||
      user.isLive !== true ||
      !isAsian(tagged) ||
      !cam ||
      cam.isCamAvailable !== true
    ) {
      throw Jmlis.error('UNSUPPORTED', '直播间暂不可用');
    }
    return { id, user, cam };
  }

  async function getHlsDomains(ctx) {
    try {
      const cached = await ctx.store.get('hlsDomains');
      if (
        cached &&
        typeof cached === 'object' &&
        Array.isArray(cached.domains) &&
        Date.now() - Number(cached.at || 0) < HLS_DOMAIN_TTL_MS
      ) {
        return cached.domains;
      }
    } catch (_) {}
    let fallback = [];
    try {
      const config = JSON.stringify(await fetchJson(ctx, '/api/front/v3/config/static'));
      const m = config.match(/"fallbackDomains":(\[[^\]]*\])/);
      const parsed = JSON.parse(m ? m[1] : '[]');
      if (Array.isArray(parsed)) {
        fallback = parsed.filter((d) => typeof d === 'string' && DOMAIN_RE.test(d));
      }
    } catch (_) {}
    const domains = [...new Set([...fallback, DEFAULT_HLS_DOMAIN])];
    try {
      await ctx.store.set('hlsDomains', { at: Date.now(), domains });
    } catch (_) {}
    return domains;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'stripchat_asia',
    name: 'Stripchat 亚洲直播',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'en',
    color: '#ff4d7d',
    description: '中国与亚洲公开直播间',
    homepage: `${BASE}/`,
    domains: ['stripchat.com'],
    network: { mode: 'browser', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[1-9]\\d{5,11}$',
    defaultFeed: 'asia',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [{ key: 'asia', label: '亚洲', layout: 'grid', pagination: 'infinite' }],

    async feed(key, req = {}) {
      if (key !== 'asia') throw Jmlis.error('CONFIG', '未知直播列表');
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const tags = ['tagLanguageChinese', 'tagLanguageJapanese', 'tagLanguageKorean'];
      const responses = await Promise.all(
        tags.map(async (tag) => {
          const filter = encodeURIComponent(JSON.stringify([[tag]]));
          const data = await fetchJson(
            this,
            `/api/front/models?limit=20&offset=${(page - 1) * 20}&primaryTag=girls&filterGroupTags=${filter}`
          );
          if (!data || !Array.isArray(data.models)) {
            throw Jmlis.error('PARSE', '直播数据无效');
          }
          return { tag, data };
        })
      );
      const entries = [];
      for (const { tag, data } of responses) {
        for (const row of data.models) {
          entries.push({ row, context: tag });
        }
      }
      if (
        !entries.length &&
        !responses.some(({ data }) => Number.isFinite(Number(data && data.totalCount)))
      ) {
        throw Jmlis.error('PARSE', '直播数据无效');
      }
      const unique = new Map();
      for (const entry of entries) {
        const item = buildItem(entry.row, entry.context);
        if (item && !unique.has(item.id)) unique.set(item.id, item);
      }
      await rememberRooms(
        this,
        entries.map((entry) => entry.row).filter((row) => unique.has(String((row && row.id) || '')))
      );
      return {
        items: [...unique.values()],
        page,
        hasNext: responses.some(({ data }) => data.models.length === 20),
      };
    },

    async detail(value) {
      const id = validId(value);
      const cached = await getCachedRoom(this, id);
      if (cached && cached.title) {
        const out = {
          id,
          title: String(cached.title),
          cover: safeCover(cached.cover),
          coverAspect: 16 / 9,
          url: `${BASE}/${encodeURIComponent(cached.title)}`,
          description: '',
          authors: [],
          tags: [],
          chapters: null,
          mediaType: 'video',
        };
        const views = Number(cached.views);
        if (Number.isFinite(views) && views > 0) out.views = views;
        return out;
      }
      const { user } = await fetchRoom(this, value);
      return {
        id,
        title: String(user.username || user.name || id),
        cover: safeCover(user.previewUrlThumbBig || user.previewUrlThumbSmall),
        coverAspect: 16 / 9,
        url: `${BASE}/${encodeURIComponent(user.username || id)}`,
        description: String(user.description || ''),
        authors: [],
        tags: [],
        chapters: null,
        mediaType: 'video',
      };
    },

    async videos(value) {
      const id = validId(value);
      const cached = await getCachedRoom(this, id);
      const stream = cached
        ? cached.stream
        : String((await fetchRoom(this, value)).cam.streamName || id);
      if (!STREAM_RE.test(stream)) {
        throw Jmlis.error('PARSE', '直播数据无效');
      }
      let current = '';
      if (cached && cached.hls) {
        const u = Jmlis.url.parse(cached.hls);
        if (u && u.protocol === 'https:' && HOST_RE.test(u.hostname)) {
          current = u.hostname;
        }
      }
      const domains = await getHlsDomains(this);
      const hosts = [
        ...new Set([current, ...domains.map((domain) => `edge-hls.${domain}`)].filter(Boolean)),
      ];
      return hosts.map((host, index) => ({
        url: `https://${host}/hls/${stream}/master/${stream}_auto.m3u8?pkey=${PKEY}`,
        format: 'hls',
        label: '直播',
        preferred: index === 0,
        headers: { Referer: `${BASE}/` },
      }));
    },
  });
})();
