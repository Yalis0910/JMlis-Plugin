(() => {
  const BASE = 'https://sinparty.com';
  const API_BASE = 'https://api.sinparty.com/v2/web/live-cams/web-rtc';
  const DOMAINS = ['sinparty.com'];
  const PAGE_SIZE = 20;
  const ID_RE = /^user[0-9a-f]{8,64}$/;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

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

  function sameDomainHttpsUrl(value, base, domains) {
    const u = publicHttpsUrl(value, base);
    if (!u) return null;
    const host = String(u.hostname || '').toLowerCase();
    const matched = (domains || []).some((d) => {
      const dl = String(d || '').toLowerCase();
      return host === dl || host.endsWith(`.${dl}`);
    });
    return matched ? u : null;
  }

  function validId(value) {
    const id = String(value || '');
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '直播间不存在');
    return id;
  }

  function buildItem(x) {
    if (
      !x ||
      !x.creator_user_hash ||
      !x.model_hash ||
      !x.slug ||
      (x.live_status !== true && x.isLive !== true)
    ) {
      return null;
    }
    const coverUrl = publicHttpsUrl(x.thumbnail_url, BASE);
    if (!coverUrl) return null;
    const views = Number(x.viewers) || 0;
    const rel = String(x.live_url || `/${x.slug}`);
    const resolvedUrl = publicHttpsUrl(Jmlis.url.resolve(BASE, rel), BASE);
    const out = {
      id: String(x.creator_user_hash),
      title: String(x.title || x.username || x.name || x.slug),
      cover: coverUrl.href,
      coverAspect: 16 / 9,
      subtitle: String(x.country || ''),
      views,
      url: resolvedUrl ? resolvedUrl.href : Jmlis.url.resolve(BASE, `/${x.slug}`),
      mediaType: 'video',
      chapters: null,
      isLive: true,
    };
    if (x.type && x.type !== 'public') out.locked = true;
    if (views > 0) out.stats = { views: Math.floor(views) };
    const authorName = String(x.username || x.name || x.slug || '').trim();
    if (authorName) {
      out.authors = [authorName];
      out.author = {
        name: authorName,
        handle: String(x.slug || ''),
        search: { keyword: authorName },
      };
    }
    return out;
  }

  async function fetchApi(ctx, path, opts = {}) {
    const res = await ctx.http.get(API_BASE + path, { ...opts, timeout: 30000 });
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '直播请求失败');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '直播请求失败', { statusCode: res.status });
    }
    try {
      const parsed = JSON.parse(String(res.body || ''));
      return parsed && parsed.data;
    } catch (_) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'sinparty',
    name: 'SinParty',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'en',
    color: '#e83e8c',
    description: '自营公开直播间',
    homepage: `${BASE}/`,
    domains: DOMAINS,
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^user[0-9a-f]{8,64}$',
    linkPatterns: ['sinparty\\.com/(user[0-9a-f]{8,64})(?:[/?#]|$)'],
    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [{ key: 'popular', label: '热门', layout: 'grid', pagination: 'infinite' }],

    async feed(key, req = {}) {
      if (key !== 'popular') throw Jmlis.error('CONFIG', '未知直播列表');
      const startPage = Math.max(1, Math.floor(Number(req && req.page) || 1));
      let curPage = startPage;
      let hasNext = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const data = await fetchApi(this, '', { params: { page: curPage } });
        if (!data || !Array.isArray(data.items)) {
          throw Jmlis.error('PARSE', '直播数据无效');
        }
        const rawCount = data.items.length;
        const total = Number(data.total);
        hasNext = rawCount > 0 && Number.isFinite(total) && total > 0
          ? ((curPage - 1) * PAGE_SIZE + rawCount < total)
          : rawCount >= PAGE_SIZE;
        const candidates = data.items.map(buildItem).filter(Boolean);
        const checked = await Jmlis.utils.mapLimit(candidates, 4, async (item) => {
          try {
            const room = await fetchApi(this, `/${encodeURIComponent(item.id)}`);
            if (!room || room.user_hash !== item.id || room.isLive !== true) {
              return null;
            }
            const isLocked = room.type !== 'public';
            if (!isLocked && !publicHttpsUrl(room.playback_url, BASE)) {
              return null;
            }
            return isLocked ? { ...item, locked: true } : item;
          } catch (err) {
            if (err && (err.code === 'HTTP' || err.code === 'NOT_FOUND')) {
              return null;
            }
            throw err;
          }
        });
        const items = checked.filter(Boolean);
        if (items.length || !hasNext) {
          return { items, page: curPage, hasNext };
        }
        curPage++;
      }
      return { items: [], page: curPage, hasNext };
    },

    async detail(value) {
      const id = validId(value);
      const d = await fetchApi(this, `/${encodeURIComponent(id)}`);
      if (!d || d.user_hash !== id || !d.isLive) {
        throw Jmlis.error('NOT_FOUND', '直播间不存在或已下线');
      }
      const path = String(d.live_url || '');
      const validUrl = path ? sameDomainHttpsUrl(path, BASE, DOMAINS) : null;
      const slug = String(d.slug || path.split('/').filter(Boolean).pop() || '').trim();
      const title = String(d.title || d.username || d.name || slug || id).trim();
      const coverUrl = publicHttpsUrl(d.thumbnail_url || d.snapshot, BASE);
      const authorName = String(d.username || d.name || slug || '').trim();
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
      if (d.country) addTag(d.country);
      if (Array.isArray(d.tags)) {
        for (const t of d.tags) {
          addTag(typeof t === 'string' ? t : (t && t.name));
        }
      }
      const views = Number(d.viewers);
      const detail = {
        id,
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url: validUrl ? validUrl.href : '',
        mediaType: 'video',
        chapters: null,
        description: String(d.details || ''),
        tags,
        isLive: true,
      };
      if (d.type !== 'public') detail.locked = true;
      if (authorName) {
        detail.authors = [authorName];
        const author = { name: authorName, search: { keyword: authorName } };
        if (slug) author.handle = slug;
        detail.author = author;
      }
      if (Number.isFinite(views) && views > 0) {
        detail.views = Math.floor(views);
        detail.stats = { views: Math.floor(views) };
      }
      return detail;
    },

    async videos(value) {
      const id = validId(value);
      const d = await fetchApi(this, `/${encodeURIComponent(id)}`);
      if (!d || d.user_hash !== id || d.isLive !== true) {
        throw Jmlis.error('UNSUPPORTED', '直播间暂无可用播放地址');
      }
      if (d.type !== 'public') {
        throw Jmlis.error('LOGIN_REQUIRED', '该直播间为非公开或付费房间');
      }
      const media = publicHttpsUrl(d.playback_url, BASE);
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
          headers: { Referer: `${BASE}/` },
        },
      ];
    },
  });
})();
