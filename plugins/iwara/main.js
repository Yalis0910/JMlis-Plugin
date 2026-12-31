(() => {
  const BASE = 'https://www.iwara.tv';
  const API = 'https://api.iwara.tv';
  const PAGE_SIZE = 20;
  const VERSION_SALT = 'mSvL05GfEmeEmsEYfGCnVpEjYgTJraJN';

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

  function validId(v) {
    const id = String(v == null ? '' : v);
    if (!/^[A-Za-z0-9]{8,32}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '视频编号无效');
    }
    return id;
  }

  // ===== Pure-JS UTF-8 + SHA-1 (FIPS 180-4, QuickJS safe) =====
  function utf8Encode(str) {
    const s = String(str || '');
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          c = 0x10000 + ((c - 0xD800) << 10) + (next - 0xDC00);
          i++;
        }
      }
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      } else if (c < 0x10000) {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      } else {
        out.push(
          0xF0 | (c >> 18),
          0x80 | ((c >> 12) & 0x3F),
          0x80 | ((c >> 6) & 0x3F),
          0x80 | (c & 0x3F)
        );
      }
    }
    return out;
  }

  function rotl(x, n) {
    return ((x << n) | (x >>> (32 - n))) >>> 0;
  }

  function sha1Hex(input) {
    const bytes = utf8Encode(input);
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    bytes.push(
      (hi >>> 24) & 0xFF, (hi >>> 16) & 0xFF, (hi >>> 8) & 0xFF, hi & 0xFF,
      (lo >>> 24) & 0xFF, (lo >>> 16) & 0xFF, (lo >>> 8) & 0xFF, lo & 0xFF
    );

    let h0 = 0x67452301;
    let h1 = 0xEFCDAB89;
    let h2 = 0x98BADCFE;
    let h3 = 0x10325476;
    let h4 = 0xC3D2E1F0;
    const w = new Array(80);

    for (let i = 0; i < bytes.length; i += 64) {
      for (let t = 0; t < 16; t++) {
        const j = i + t * 4;
        w[t] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let t = 16; t < 80; t++) {
        w[t] = rotl(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;

      for (let t = 0; t < 80; t++) {
        let f;
        let k;
        if (t < 20) {
          f = (b & c) | ((~b) & d);
          k = 0x5A827999;
        } else if (t < 40) {
          f = b ^ c ^ d;
          k = 0x6ED9EBA1;
        } else if (t < 60) {
          f = (b & c) | (b & d) | (c & d);
          k = 0x8F1BBCDC;
        } else {
          f = b ^ c ^ d;
          k = 0xCA62C1D6;
        }
        const temp = (rotl(a, 5) + f + e + k + w[t]) >>> 0;
        e = d;
        d = c;
        c = rotl(b, 30);
        b = a;
        a = temp;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
    }

    function toHex8(n) {
      return ('00000000' + (n >>> 0).toString(16)).slice(-8);
    }
    return toHex8(h0) + toHex8(h1) + toHex8(h2) + toHex8(h3) + toHex8(h4);
  }

  function normalizeCommentText(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function apiGet(ctx, path, params) {
    const res = await ctx.http.get(`${API}${path}`, { params, timeout: 30000 });
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error(
        res.status === 403 ? 'CONFIRM_REQUIRED' : 'HTTP',
        'Iwara 请求失败',
        { statusCode: res.status }
      );
    }
    try {
      return JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', 'Iwara 返回的数据无效');
    }
  }

  function toItem(v) {
    const id = validId(v && v.id);
    const title = String((v && v.title) || '').trim();
    const f = (v && v.file) || {};
    if (!title || !f.id) return null;
    const cover = `https://files.iwara.tv/image/thumbnail/${encodeURIComponent(String(f.id))}/thumbnail-00.jpg`;
    const rating = String((v && v.rating) || 'unknown');
    const authorName = String((v && v.user && (v.user.name || v.user.username)) || '');
    const tags = Array.isArray(v && v.tags)
      ? v.tags
        .map((x) => {
          const name = String((x && x.id) || '').trim();
          return name ? { name, keyword: name } : null;
        })
        .filter(Boolean)
      : [];
    const descBase = String((v && v.body) || '');
    return {
      id,
      title,
      subtitle: authorName,
      authors: authorName ? [authorName] : [],
      cover,
      coverAspect: 16 / 9,
      url: `${BASE}/video/${id}/${(v && v.slug) || ''}`,
      duration: Number(f.duration) || 0,
      description: `${descBase}${descBase ? '\n' : ''}rating:${rating}`,
      contentRating: rating,
      tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
      chapters: null,
      singleChapterId: id,
      mediaKind: 'video',
    };
  }

  async function fetchListing(ctx, req = {}, query) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const data = query === undefined
      ? await apiGet(ctx, '/videos', { sort: 'views', page: page - 1, limit: PAGE_SIZE })
      : await apiGet(ctx, '/search', { type: 'videos', query: String(query).slice(0, 100), page: page - 1, limit: PAGE_SIZE });
    const rows = Array.isArray(data && data.results) ? data.results : [];
    const items = [];
    for (const row of rows) {
      try {
        const mapped = toItem(row);
        if (mapped) items.push(mapped);
      } catch (_) {}
    }
    return { items, page, hasNext: rows.length >= PAGE_SIZE };
  }

  async function fetchMediaList(ctx, v) {
    const rawUrl = String((v && v.fileUrl) || '').trim();
    if (!rawUrl) return [];
    const u = Jmlis.url.parse(rawUrl, API);
    if (!u || u.protocol !== 'https:') {
      throw Jmlis.error('PARSE', 'Iwara 返回的数据无效');
    }
    const expires = u.searchParams.get('expires') || '';
    const segs = u.pathname.split('/').filter(Boolean);
    const segment = segs.length ? segs[segs.length - 1] : '';
    const version = sha1Hex(`${segment}_${expires}_${VERSION_SALT}`);
    const res = await ctx.http.get(u.href, { headers: { 'X-Version': version }, timeout: 30000 });
    ctx.http.ensureOk(res);
    try {
      const data = JSON.parse(String(res.body || ''));
      if (Array.isArray(data)) return data;
    } catch (_) {}
    throw Jmlis.error('PARSE', 'Iwara 返回的数据无效');
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'iwara',
    name: 'Iwara',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'anime',
    language: 'en',
    color: '#f06b8d',
    description: '动画与创作视频，支持热门、搜索、评论与多清晰度播放',
    homepage: `${BASE}/`,
    domains: ['iwara.tv'],
    network: { mode: 'browser', origin: API, vpnHint: true },
    media: { mode: 'native', origin: BASE, scope: 'session' },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['iwara\\.tv/video/([A-Za-z0-9]{8,32})'],
    idPattern: '^[A-Za-z0-9]{8,32}$',
    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [{ key: 'popular', label: '热门', layout: 'grid', pagination: 'paged' }],
    searchHint: '搜索 MMD、动画或作者',

    async feed(key, req = {}) {
      if (key !== 'popular') {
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
      const v = await apiGet(this, `/video/${id}`);
      const item = toItem(v);
      if (!item) throw Jmlis.error('NOT_FOUND', '视频不存在');
      return item;
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const parentId = req.parentId == null || String(req.parentId).trim() === '' ? null : String(req.parentId).trim();
      if (parentId && !/^[a-zA-Z0-9_-]{1,64}$/.test(parentId)) {
        throw Jmlis.error('CONFIG', '评论数据无效');
      }
      const params = { page: page - 1 };
      if (parentId) params.parent = parentId;
      const data = await apiGet(this, `/video/${id}/comments`, params);
      if (
        !data ||
        !Array.isArray(data.results) ||
        !Number.isSafeInteger(data.count) ||
        data.count < 0 ||
        !Number.isSafeInteger(data.limit) ||
        data.limit < 1 ||
        data.page !== page - 1
      ) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }

      const seen = new Set();
      const items = [];
      for (const row of data.results) {
        const cid = String((row && row.id) || '');
        const parent = row && row.parent != null ? String(row.parent.id || '') : null;
        if (
          !/^[a-zA-Z0-9_-]{1,64}$/.test(cid) ||
          typeof (row && row.body) !== 'string' ||
          row.videoId !== id ||
          parent !== parentId
        ) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        if (seen.has(cid)) continue;
        seen.add(cid);
        const body = normalizeCommentText(row.body);
        if (!body) continue;
        const replyCount = Math.max(0, Math.floor(Number(row.numReplies) || 0));
        const entry = {
          id: cid,
          author: {
            name: String((row.user && (row.user.name || row.user.username)) || ''),
          },
          body,
          date: String(row.createdAt || ''),
          likes: 0,
          replyCount,
          repliesAvailable: replyCount > 0,
          replies: [],
        };
        if (parent) entry.parentId = parent;
        items.push(entry);
      }

      return {
        items,
        page,
        total: data.count,
        hasNext: data.results.length > 0 && page * data.limit < data.count,
      };
    },

    async videos(value) {
      const id = validId(value);
      const v = await apiGet(this, `/video/${id}`);
      const rows = await fetchMediaList(this, v);
      const out = [];
      for (const row of rows) {
        const src = (row && row.src && (row.src.view || row.src.download)) || (row && row.url);
        const url = safeHttpsUrl(src, BASE);
        if (!url) continue;
        const label = String((row && (row.name || row.quality)) || '原站');
        const qm = label.match(/\d+/);
        const quality = qm ? Number(qm[0]) : 0;
        const isHls = /\.m3u8$/i.test(url.pathname);
        out.push({
          url: url.href,
          format: isHls ? 'hls' : 'mp4',
          label,
          quality,
          headers: { Referer: `${BASE}/` },
        });
      }
      out.sort((a, b) => b.quality - a.quality);
      if (!out.length) {
        throw Jmlis.error('UNSUPPORTED', '此视频没有可用播放地址');
      }
      out[0].preferred = true;
      return out;
    },
  });
})();
