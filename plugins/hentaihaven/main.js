(() => {
  const BASE = 'https://hentaihaven.xxx';
  const API = `${BASE}/api/manga/`;
  const IMG_BASE = 'https://img.hentaihaven.xxx/';
  const PER_PAGE = 20;

  function decodeEntities(raw) {
    return String(raw == null ? '' : raw)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const cp = parseInt(hex, 16);
        return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);/g, (_, n) => {
        const cp = Number(n);
        return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
      });
  }

  function isPublicHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') || /^[\d.]+$/.test(h)) return false;
    return h.includes('.');
  }

  function safeHttpsUrl(raw, base) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHostname(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function extractJsonLd(html) {
    const out = [];
    const re = /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(String(html || '')))) {
      try {
        out.push(JSON.parse(m[1].trim()));
      } catch (_) {}
    }
    return out;
  }

  function validId(v) {
    const id = String(v == null ? '' : v);
    if (!/^[a-z0-9-]{1,240}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '作品编号无效');
    }
    return id;
  }

  function normalizeCover(rawPath) {
    const p = String(rawPath == null ? '' : rawPath).trim();
    if (!p) return '';
    const candidate = /^https?:\/\//i.test(p) ? p : `${IMG_BASE}${p.replace(/^\/+/, '')}`;
    const u = safeHttpsUrl(candidate, BASE);
    return u ? u.href : '';
  }

  async function apiGet(ctx, params) {
    const res = await ctx.http.get(API, { params, timeout: 30000 });
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error(
        res.status === 403 ? 'CONFIRM_REQUIRED' : 'HTTP',
        'HentaiHaven 请求失败',
        { statusCode: res.status }
      );
    }
    try {
      const data = JSON.parse(String(res.body || ''));
      if (!data || !Array.isArray(data.data)) throw new Error('Invalid data');
      return data.data;
    } catch (_) {
      throw Jmlis.error('PARSE', 'HentaiHaven 返回的数据无效');
    }
  }

  function toItem(v) {
    const slug = validId(v && v.slug);
    const titleRaw = (v && v.title && v.title.rendered) || (v && v.title) || '';
    const title = decodeEntities(String(titleRaw)).trim();
    if (!title) return null;
    const thumbPath = v && v.meta ? v.meta.vraven_remote_thumbnail : '';
    return {
      id: slug,
      title,
      cover: normalizeCover(thumbPath),
      coverAspect: 16 / 9,
      url: `${BASE}/watch/${slug}/`,
      description: '',
      chapters: null,
      mediaKind: 'video',
    };
  }

  async function fetchListing(ctx, req = {}, query) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const params = query === undefined
      ? { trending_period: 'monthly', per_page: PER_PAGE, page }
      : { search: String(query).slice(0, 100), per_page: PER_PAGE, page };
    const rows = await apiGet(ctx, params);
    const items = [];
    for (const row of rows) {
      try {
        const mapped = toItem(row);
        if (mapped) items.push(mapped);
      } catch (_) {}
    }
    return { items, page, hasNext: rows.length >= PER_PAGE };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'hentaihaven',
    name: 'HentaiHaven',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'anime',
    language: 'en',
    color: '#9c4dcc',
    description: '里番热门、搜索与 HLS 播放',
    homepage: `${BASE}/`,
    domains: ['hentaihaven.xxx'],
    network: { mode: 'browser', origin: BASE, vpnHint: true },
    media: { mode: 'native', origin: BASE, scope: 'session' },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[a-z0-9-]{1,240}$',
    defaultFeed: 'trending',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [{ key: 'trending', label: '热门', layout: 'grid', pagination: 'paged' }],
    searchHint: '搜索作品名称或关键词',

    async feed(key, req = {}) {
      if (key !== 'trending') {
        throw Jmlis.error('CONFIG', '未知热门列表');
      }
      return fetchListing(this, req, undefined);
    },

    async search(req = {}) {
      const q = String(req.keyword || '').trim();
      if (!q) return { items: [], page: 1, hasNext: false };
      return fetchListing(this, req, q);
    },

    async detail(value) {
      const id = validId(value);
      const url = `${BASE}/watch/${id}/`;
      const res = this.http.ensureOk(await this.http.get(url));
      const doc = await Jmlis.html.parse(String(res.body || ''));
      const titleEl = doc.selectFirst('h1, .entry-title');
      const title = (titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '') || id;
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const coverUrl = ogImg ? safeHttpsUrl(ogImg.attr('content'), url) : null;

      const chapters = [];
      const seen = new Set();
      for (const a of doc.select(`a[href*="/watch/${id}/episode-"]`)) {
        const href = a.attr('href');
        const u = Jmlis.url.parse(href, url);
        if (!u || u.origin !== BASE) continue;
        const m = u.pathname.match(/episode-(\d+)/);
        if (!m || seen.has(m[1])) continue;
        seen.add(m[1]);
        chapters.push({
          id: m[1],
          title: `第 ${m[1]} 集`,
          url: u.href,
        });
      }
      chapters.sort((a, b) => Number(a.id) - Number(b.id));

      return {
        id,
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url,
        chapters: chapters.length ? chapters : null,
        singleChapterId: chapters.length ? chapters[0].id : id,
        mediaKind: 'video',
        tags: [],
        authors: [],
      };
    },

    async videos(value, episodeId) {
      const detail = await this.detail(value);
      const episode = episodeId && episodeId !== '_' && episodeId !== detail.id
        ? (detail.chapters ? detail.chapters.find((row) => String(row.id) === String(episodeId)) : null)
        : (detail.chapters ? detail.chapters[0] : { id: detail.id, url: detail.url });
      if (!episode) {
        throw Jmlis.error('NOT_FOUND', '分集不存在');
      }

      const res = this.http.ensureOk(await this.http.get(episode.url));
      const html = String(res.body || '');
      const candidates = [];
      function visit(node) {
        if (!node || typeof node !== 'object') return;
        if (node['@type'] === 'VideoObject' && typeof node.contentUrl === 'string') {
          candidates.push(node.contentUrl);
        }
        if (Array.isArray(node)) {
          for (const item of node) visit(item);
        }
        if (Array.isArray(node['@graph'])) {
          for (const item of node['@graph']) visit(item);
        }
      }
      for (const parsed of extractJsonLd(html)) {
        visit(parsed);
      }

      let picked = null;
      for (const cand of candidates) {
        const u = safeHttpsUrl(cand, episode.url);
        if (u && /\.m3u8$/i.test(u.pathname)) {
          picked = u;
          break;
        }
      }
      if (!picked) {
        throw Jmlis.error('UNSUPPORTED', '此分集没有可用 HLS');
      }
      return [{
        url: picked.href,
        format: 'hls',
        label: episode.title,
        preferred: true,
        headers: { Referer: episode.url },
      }];
    },
  });
})();
