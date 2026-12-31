(() => {
  const BASE = 'https://missav.ai';
  const CATALOG_LEAF_RE = /^\/(?:dm\d*\/)?cn\/genres\/[a-zA-Z0-9_%+-]+\/?$/;
  const CATALOG_INDEX_RE = /^\/(?:dm\d*\/)?cn\/genres\/?$/;
  const ID_RE = /^[a-z0-9][a-z0-9-]{1,120}$/;
  const CATEGORY_FILTER_RE = /^\/(?:dm\d*\/)?cn\/(?:genres|actresses|makers|series|directors|labels)\/[^?#]+$/;
  const SORTS = [
    { value: 'released_at', label: '发行日期' },
    { value: 'published_at', label: '最近更新' },
    { value: 'saved', label: '收藏最多' },
  ];
  const FEED_KEYS = new Set(['new', 'release', 'today-hot', 'weekly-hot', 'categories']);

  let categoryCache = null;
  let recombeeClient = null;
  let recombeeUser = '';

  function isChallengeHtml(body) {
    return /just a moment|cf-browser-verification|challenge-running/i.test(String(body || ''));
  }

  function isPublicHttpsUrl(raw, base = BASE) {
    const u = Jmlis.url.parse(String(raw || '').trim(), base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = String(u.hostname || '').toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return null;
    return u;
  }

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

  function validId(id) {
    const value = String(id || '').trim().toLowerCase();
    if (!ID_RE.test(value)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return value;
  }

  function editionBadge(id, label = '') {
    const text = id + ' ' + label;
    const parts = [];
    if (/uncensored-leak|无码流出|無碼流出/i.test(text)) parts.push('无码流出');
    else if (/uncensored|无码|無碼|無修正/i.test(text)) parts.push('无码');
    if (/chinese-subtitle|中文字幕|中文\s*字幕/i.test(text)) parts.push('中字');
    else if (/english-subtitle|英文字幕/i.test(text)) parts.push('英字');
    return parts.join(' ');
  }

  function formatDuration(seconds) {
    const n = Number(seconds) || 0;
    if (n <= 0) return '';
    return `${Math.floor(n / 3600)}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  }

  function visibleSpanText(node) {
    const out = [];
    function walk(n, inSpan) {
      if (!n) return;
      if (typeof n === 'string') {
        if (inSpan) out.push(n);
        return;
      }
      const tag = String(n.t || '').toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript' || tag === 'svg') return;
      const attrs = n.a || {};
      if (Object.prototype.hasOwnProperty.call(attrs, 'hidden')) return;
      if (/display\s*:\s*none/i.test(String(attrs.style || ''))) return;
      const nextSpan = inSpan || tag === 'span';
      const ch = n.c;
      if (!ch) return;
      for (let i = 0; i < ch.length; i++) walk(ch[i], nextSpan);
    }
    walk(node, false);
    return Jmlis.utils.collapseWhitespace(out.join(' '));
  }

  function parseCards(doc) {
    const out = [];
    const seen = new Set();
    for (const card of doc.select('.thumbnail')) {
      const a = card.selectFirst('a.text-secondary[href]') || card.selectFirst('a[href]');
      const img = card.selectFirst('img');
      const m = a && /\/(?:dm\d*\/)?(?:cn\/)?([a-z0-9][a-z0-9-]{1,120})(?:[?#]|$)/.exec(a.attr('href') || '');
      if (!m || !img || seen.has(m[1])) continue;
      const title = Jmlis.utils.collapseWhitespace(a.text() || img.attr('alt') || '');
      const coverRaw = img.attr('data-src') || img.attr('src') || '';
      const coverUrl = isPublicHttpsUrl(coverRaw);
      if (!title || !coverUrl) continue;
      seen.add(m[1]);
      const duration = (card.text().match(/\b(?:\d+:)?\d{1,2}:\d{2}\b/) || [''])[0];
      const editionLabels = card.__raw ? visibleSpanText(card.__raw) : '';
      const badge = editionBadge(m[1], editionLabels);
      const item = {
        id: m[1],
        title,
        cover: coverUrl.href,
        coverAspect: 16 / 9,
        duration,
        mediaType: 'video',
      };
      if (badge) item.badge = badge;
      out.push(item);
    }
    return out;
  }

  function unpackLiteral(value) {
    return String(value || '').replace(/\\(u[0-9a-f]{4}|x[0-9a-f]{2}|[\\'"nrt])/gi, (_, esc) => {
      if (esc[0] === 'u' || esc[0] === 'x') return String.fromCharCode(parseInt(esc.slice(1), 16));
      return ({ n: '\n', r: '\r', t: '\t' })[esc] || esc;
    });
  }

  function packedMedia(html) {
    if (html.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    const candidates = [];
    const packed = /\}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g;
    let m;
    while ((m = packed.exec(html)) !== null) {
      const radix = Number(m[2]);
      const count = Number(m[3]);
      if (radix < 2 || radix > 62 || count > 10000) continue;
      const words = unpackLiteral(m[4]).split('|');
      const payloadRaw = unpackLiteral(m[1]);
      const encode = (n) => (n < radix
        ? (n > 35 ? String.fromCharCode(n + 29) : n.toString(36))
        : encode(Math.floor(n / radix)) + encode(n % radix));
      const dictionary = new Map();
      for (let i = 0; i < count; i++) {
        if (words[i]) dictionary.set(encode(i), words[i]);
      }
      candidates.push(payloadRaw.replace(/\b[0-9a-zA-Z]+\b/g, (w) => dictionary.get(w) || w));
    }
    return candidates;
  }

  function mediaSources(html) {
    const found = new Map();
    const re = /https:\/\/[^'"\s;]+\/(\d{3,4})p\/[^'"\s;]+\.m3u8(?:\?[^'"\s;]*)?/g;
    for (const payload of packedMedia(html)) {
      let match;
      while ((match = re.exec(payload)) !== null) {
        const quality = Number(match[1]);
        if (quality >= 240 && quality <= 2160 && !found.has(quality)) {
          found.set(quality, match[0]);
        }
      }
      re.lastIndex = 0;
    }
    return [...found.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([quality, url]) => ({ quality, url }));
  }

  async function expandMasterPlaylist(ctx, masterUrl, headers, wantedQuality) {
    try {
      const res = await ctx.http.get(masterUrl, { headers, timeout: 8000 });
      const body = String((res && res.body) || '');
      if (
        !res ||
        res.status < 200 ||
        res.status >= 300 ||
        !/^\uFEFF?#EXTM3U/.test(body) ||
        !/#EXT-X-STREAM-INF/i.test(body)
      ) {
        return null;
      }
      const lines = body.replace(/\r/g, '').split('\n');
      const byQuality = new Map();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
        let uri = '';
        for (let j = i + 1; j < lines.length; j++) {
          const next = lines[j].trim();
          if (!next) continue;
          if (next.startsWith('#')) {
            if (next.startsWith('#EXT-X-STREAM-INF:')) break;
            continue;
          }
          uri = next;
          break;
        }
        if (!uri) continue;
        const resolved = isPublicHttpsUrl(uri, masterUrl);
        if (!resolved) continue;
        const resMatch = /RESOLUTION=\s*(\d+)\s*x\s*(\d+)/i.exec(line);
        const bwMatch = /BANDWIDTH=\s*(\d+)/i.exec(line);
        let qNum = resMatch ? Number(resMatch[2]) : 0;
        if (!qNum || qNum < 144 || qNum > 4320) {
          if (bwMatch) {
            const bw = Number(bwMatch[1]);
            if (bw >= 4000000) qNum = 1080;
            else if (bw >= 1800000) qNum = 720;
            else if (bw >= 900000) qNum = 480;
            else qNum = 360;
          } else {
            continue;
          }
        }
        const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
        const prev = byQuality.get(qNum);
        if (!prev || bandwidth > prev.bandwidth) {
          byQuality.set(qNum, { quality: qNum, url: resolved.href, bandwidth });
        }
      }
      if (!byQuality.size) return null;
      const sorted = [...byQuality.values()].sort((a, b) => b.quality - a.quality);
      const wanted = Number(wantedQuality) || 1080;
      const preferredQ = (sorted.find((s) => s.quality <= wanted) || sorted[sorted.length - 1]).quality;
      return sorted.map((s) => ({
        url: s.url,
        quality: String(s.quality),
        label: `${s.quality}P`,
        format: 'hls',
        preferred: s.quality === preferredQ,
        headers,
      }));
    } catch (_) {
      return null;
    }
  }

  // Pure JS UTF-8 + SHA-1 + HMAC-SHA1 (for Recombee frontend_sign)
  function utf8Bytes(str) {
    const s = String(str || '');
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const c2 = s.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          i++;
        }
      }
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c < 0x10000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else {
        out.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 0x3f),
          0x80 | ((c >> 6) & 0x3f),
          0x80 | (c & 0x3f)
        );
      }
    }
    return out;
  }

  function sha1Bytes(msgBytes) {
    const ml = msgBytes.length * 8;
    const padded = msgBytes.slice();
    padded.push(0x80);
    while ((padded.length % 64) !== 56) padded.push(0);
    const high = Math.floor(ml / 0x100000000);
    const low = ml >>> 0;
    padded.push(
      (high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff,
      (low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff
    );
    let h0 = 0x67452301;
    let h1 = 0xefcdab89;
    let h2 = 0x98badcfe;
    let h3 = 0x10325476;
    let h4 = 0xc3d2e1f0;
    const w = new Array(80);
    const rotl = (x, n) => (x << n) | (x >>> (32 - n));
    for (let i = 0; i < padded.length; i += 64) {
      for (let t = 0; t < 16; t++) {
        w[t] = (padded[i + t * 4] << 24) |
          (padded[i + t * 4 + 1] << 16) |
          (padded[i + t * 4 + 2] << 8) |
          padded[i + t * 4 + 3];
      }
      for (let t = 16; t < 80; t++) {
        w[t] = rotl(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let t = 0; t < 80; t++) {
        let f, k;
        if (t < 20) { f = (b & c) | ((~b) & d); k = 0x5a827999; }
        else if (t < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (t < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        const temp = (rotl(a, 5) + f + e + k + w[t]) | 0;
        e = d; d = c; c = rotl(b, 30); b = a; a = temp;
      }
      h0 = (h0 + a) | 0;
      h1 = (h1 + b) | 0;
      h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0;
    }
    const out = [];
    for (const h of [h0, h1, h2, h3, h4]) {
      out.push((h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff);
    }
    return out;
  }

  function hmacSha1Hex(key, text) {
    let k = utf8Bytes(key);
    if (k.length > 64) k = sha1Bytes(k);
    const block = k.concat(new Array(64 - k.length).fill(0));
    const inner = sha1Bytes(block.map((b) => b ^ 0x36).concat(utf8Bytes(text)));
    const outer = sha1Bytes(block.map((b) => b ^ 0x5c).concat(inner));
    return outer.map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function randomUuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
      const r = (Math.random() * 16) | 0;
      const v = ch === 'x' ? r : ((r & 0x3) | 0x8);
      return v.toString(16);
    });
  }

  async function getPage(ctx, path, params) {
    const res = await ctx.http.get(`${BASE}${path}`, { params: params || {} });
    const body = String(res.body || '');
    if (res.status === 403 && isChallengeHtml(body)) {
      throw Jmlis.error('CLOUDFLARE', '需要完成 Cloudflare 安全验证');
    }
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `MissAV 返回 HTTP ${res.status}`, { statusCode: res.status });
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    return { html: body, doc: await Jmlis.html.parse(body) };
  }

  async function getSavedPage(ctx, page) {
    const params = page > 1 ? { page: String(page) } : {};
    const res = await ctx.http.get(`${BASE}/cn/saved`, { params, followRedirects: false });
    const body = String((res && res.body) || '');
    if (res.status === 403 && isChallengeHtml(body)) {
      throw Jmlis.error('CLOUDFLARE', '需要完成 Cloudflare 安全验证');
    }
    if (res.status === 401 || res.status === 403) {
      throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = String((res.headers && (res.headers.location || res.headers.Location)) || '');
      if (/login|signin|auth/i.test(loc)) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
      }
      const next = isPublicHttpsUrl(loc, `${BASE}/cn/saved`);
      if (!next || next.origin !== BASE) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
      }
      const follow = await ctx.http.get(next.href);
      const followBody = String((follow && follow.body) || '');
      if (follow.status === 403 && isChallengeHtml(followBody)) {
        throw Jmlis.error('CLOUDFLARE', '需要完成 Cloudflare 安全验证');
      }
      if (follow.status === 401 || follow.status === 403 || /\/login/i.test(String(follow.url || ''))) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
      }
      if (follow.status < 200 || follow.status >= 300) {
        throw Jmlis.error('HTTP', `MissAV 返回 HTTP ${follow.status}`, { statusCode: follow.status });
      }
      const followDoc = await Jmlis.html.parse(followBody);
      if (followDoc.selectFirst('input[type="password"]')) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
      }
      return { html: followBody, doc: followDoc };
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `MissAV 返回 HTTP ${res.status}`, { statusCode: res.status });
    }
    if (/\/login/i.test(String(res.url || ''))) {
      throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    const doc = await Jmlis.html.parse(body);
    if (doc.selectFirst('input[type="password"]')) {
      throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
    }
    return { html: body, doc };
  }

  async function categoryDirectory(ctx) {
    if (categoryCache && Date.now() - categoryCache.time < 120000) return categoryCache.values;
    const values = new Map();
    const indexes = new Set();
    const collect = (doc) => {
      for (const a of doc.select('a[href]')) {
        const u = Jmlis.url.parse(a.attr('href') || '', BASE);
        if (!u || u.origin !== BASE || u.username || u.password || u.search || u.hash) continue;
        if (/%2f|%5c|%2e|%00/i.test(u.pathname)) continue;
        try {
          if (/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(u.pathname))) continue;
        } catch (_) {
          continue;
        }
        const label = Jmlis.utils.collapseWhitespace(a.text());
        if (CATALOG_LEAF_RE.test(u.pathname) && label && label.length <= 256 && !values.has(u.pathname)) {
          values.set(u.pathname, label);
        } else if (CATALOG_INDEX_RE.test(u.pathname)) {
          indexes.add(u.pathname);
        }
      }
    };
    collect((await getPage(ctx, '/cn/new')).doc);
    for (const path of [...indexes].slice(0, 1)) {
      collect((await getPage(ctx, path)).doc);
    }
    if (!values.size || values.size > 499) throw Jmlis.error('PARSE', '分类列表解析失败');
    const rows = [...values.entries()].map(([value, label]) => ({ value, label }));
    categoryCache = { time: Date.now(), values: rows };
    return rows;
  }

  async function listing(ctx, path, req, params = {}) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const query = Object.assign({}, params);
    if (page > 1) query.page = String(page);
    const { doc } = await getPage(ctx, path, query);
    const items = parseCards(doc);
    let totalPages = page;
    for (const a of doc.select('a[href]')) {
      const m = /[?&]page=(\d+)/.exec(a.attr('href') || '');
      if (m) totalPages = Math.max(totalPages, Number(m[1]));
    }
    return { items, page, totalPages, hasNext: page < totalPages };
  }

  async function getRecombeeClient(ctx, doc) {
    let script = '';
    for (const s of doc.select('script[src]')) {
      const src = s.attr('src') || '';
      if (/^https:\/\/missav\.ai\/build\/assets\/app[.-][A-Za-z0-9_-]+\.js$/.test(src)) {
        script = src;
        break;
      }
    }
    if (!script) return null;
    if (recombeeClient && recombeeClient.script === script) return recombeeClient;
    const r = await ctx.http.get(script);
    const body = String(r.body || '');
    if (r.status < 200 || r.status >= 300 || body.length > 4 * 1024 * 1024) return null;
    const m = /\.ApiClient\("([a-z0-9-]{1,64})","([A-Za-z0-9]{16,128})",\{baseUri:"([a-z0-9-]+\.recombee\.com)"\}/.exec(body);
    if (!m) return null;
    recombeeClient = { script, database: m[1], token: m[2], base: 'https://' + m[3] };
    return recombeeClient;
  }

  async function relatedItems(ctx, doc, id) {
    const client = await getRecombeeClient(ctx, doc);
    if (!client) return [];
    let path = `/${client.database}/recomms/items/${encodeURIComponent(id)}/items/?frontend_timestamp=${Math.floor(Date.now() / 1000)}`;
    path += '&frontend_sign=' + hmacSha1Hex(client.token, path);
    if (!recombeeUser) recombeeUser = randomUuid();
    const r = await ctx.http.post(client.base + path, {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        targetUserId: recombeeUser,
        count: 16,
        scenario: 'mobile-watch-next',
        returnProperties: true,
        includedProperties: ['title_cn', 'duration'],
        cascadeCreate: true,
      }),
    });
    ctx.http.ensureOk(r);
    const body = String(r.body || '');
    if (body.length > 1024 * 1024) throw Jmlis.error('PARSE', '站点返回了无效结果');
    let data;
    try { data = JSON.parse(body); } catch (_) { throw Jmlis.error('PARSE', '站点返回了无效结果'); }
    if (!Array.isArray(data && data.recomms)) throw Jmlis.error('PARSE', '站点返回了无效结果');
    const out = [];
    const seen = new Set();
    for (const recomm of data.recomms.slice(0, 50)) {
      const itemId = String((recomm && recomm.id) || '').toLowerCase();
      const vals = (recomm && recomm.values) || {};
      if (!ID_RE.test(itemId) || itemId === id || seen.has(itemId)) continue;
      seen.add(itemId);
      const code = itemId.toUpperCase().replace(/-(?:UNCENSORED-LEAK|CHINESE-SUBTITLE|ENGLISH-SUBTITLE)$/, '');
      const badge = editionBadge(itemId);
      const item = {
        id: itemId,
        title: vals.title_cn ? `${code} ${vals.title_cn}` : code,
        cover: `https://fourhoi.com/${itemId}/cover-t.jpg`,
        coverAspect: 16 / 9,
        duration: formatDuration(vals.duration),
        mediaType: 'video',
      };
      if (badge) item.badge = badge;
      out.push(item);
    }
    return out;
  }

  async function interactionState(ctx, id) {
    const { html } = await getPage(ctx, '/cn/' + validId(id));
    const match = /\/api\/items\/([a-zA-Z0-9_-]+)\/view/.exec(html);
    if (!match) throw Jmlis.error('PARSE', '原站互动数据无效');
    const state = await ctx.http.json(`${BASE}/api/items/${match[1]}/view`);
    if (typeof state.saved !== 'boolean') throw Jmlis.error('PARSE', '原站互动数据无效');
    return { item: match[1], user: state.user, saved: state.saved };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'missav',
    name: 'MissAV',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'jav',
    language: 'zh',
    color: '#EF4444',
    description: '真人成人视频，支持多清晰度 HLS 播放、分类筛选、相关推荐与原站收藏（需过盾）',
    homepage: BASE,
    domains: ['missav.ai', 'recombee.com'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    account: {
      type: 'cookies',
      loginUrl: BASE,
      cookieUrl: BASE,
      requiredCookies: [],
    },
    linkPatterns: [
      'missav\\.ai/(?:dm\\d*/)?(?:(?:cn|ja|en|ko|zh)/)?(?!(?:new|release|today-hot|weekly-hot|monthly-hot|genres|actresses|makers|series|directors|labels|search|saved|login|logout|register|settings|playlist|playlists|chinese-subtitle|english-subtitle|uncensored-leak|uncensored|dm\\d+|cn|ja|en|ko|zh)(?:[/?#]|$))([a-z0-9][a-z0-9-]{1,120})(?:[?#]|$)',
    ],
    idPattern: '^[a-z0-9][a-z0-9-]{1,120}$',
    settings: [
      {
        key: 'quality',
        type: 'select',
        label: '默认清晰度',
        default: '1080',
        options: [
          { value: '1080', label: '1080P' },
          { value: '720', label: '720P' },
          { value: '480', label: '480P' },
        ],
      },
    ],
    defaultFeed: 'today-hot',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'new', label: '最近更新', layout: 'grid', pagination: 'paged' },
      { key: 'release', label: '最新上市', layout: 'grid', pagination: 'paged' },
      { key: 'today-hot', label: '今日热门', layout: 'grid', pagination: 'paged' },
      { key: 'weekly-hot', label: '本周热门', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'category', label: '分类', default: '', dynamic: true, options: [] },
        ],
      },
    ],
    searchHint: '搜索番号、作品名或演员',
    searchFilters: [
      { key: 'sort', label: '排序', default: 'released_at', options: SORTS },
    ],

    async filterOptions(req = {}) {
      if (req.filter !== 'category') throw Jmlis.error('CONFIG', '筛选参数无效');
      const rows = await categoryDirectory(this);
      return [{ value: '', label: '全部' }, ...rows];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (!category) return this.feed('today-hot', req);
        const choices = await this.filterOptions({ filter: 'category', values: req.options || {} });
        if (!choices.some((o) => o.value === category)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        return listing(this, category, req);
      }
      if (!FEED_KEYS.has(key)) throw Jmlis.error('CONFIG', '未知视频列表');
      return listing(this, '/cn/' + key, req);
    },

    async search(req = {}) {
      const filters = req.filters || {};
      const sort = ['released_at', 'published_at', 'saved'].includes(filters.sort) ? filters.sort : 'released_at';
      const sortParams = sort === 'released_at' ? {} : { sort };
      if (typeof filters.category === 'string' && CATEGORY_FILTER_RE.test(filters.category)) {
        return listing(this, filters.category, req, sortParams);
      }
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      return listing(this, '/cn/search/' + encodeURIComponent(keyword), req, sortParams);
    },

    async detail(value) {
      const id = validId(value);
      const { html, doc } = await getPage(this, '/cn/' + id);
      const meta = (prop) => {
        const el = doc.selectFirst(`meta[property="${prop}"]`);
        return el ? el.attr('content') : '';
      };
      const h1 = doc.selectFirst('h1');
      const title = Jmlis.utils.collapseWhitespace((h1 ? h1.text() : '') || meta('og:title'));
      if (!title) throw Jmlis.error('NOT_FOUND', '影片不存在');

      const groupOrder = ['actresses', 'makers', 'series', 'genres', 'directors', 'labels'];
      const groupLabels = {
        actresses: '女优',
        makers: '厂商',
        series: '系列',
        genres: '类型',
        directors: '导演',
        labels: '标签',
      };
      const buckets = {
        actresses: [],
        makers: [],
        series: [],
        genres: [],
        directors: [],
        labels: [],
      };
      const seenByGroup = {
        actresses: new Set(),
        makers: new Set(),
        series: new Set(),
        genres: new Set(),
        directors: new Set(),
        labels: new Set(),
      };
      const actors = [];
      let firstActressPath = '';
      for (const a of doc.select('.space-y-2 a[href]')) {
        const href = a.attr('href') || '';
        const match = /^https:\/\/missav\.ai(\/(?:dm\d*\/)?cn\/(genres|actresses|makers|series|directors|labels)\/[^?#]+)$/.exec(href);
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!match || !name) continue;
        const kind = match[2];
        if (!seenByGroup[kind].has(match[1])) {
          seenByGroup[kind].add(match[1]);
          buckets[kind].push({ name, keyword: '', filters: { category: match[1] } });
          if (kind === 'actresses') {
            actors.push(name);
            if (!firstActressPath) firstActressPath = match[1];
          }
        }
      }
      const tags = groupOrder
        .filter((k) => buckets[k].length > 0)
        .map((k) => ({ namespace: k, label: groupLabels[k], tags: buckets[k] }));

      const coverUrl = isPublicHttpsUrl(meta('og:image'));
      const timeEl = doc.selectFirst('time[datetime]');
      const uploaded = timeEl ? String(timeEl.attr('datetime') || '').slice(0, 10) : '';

      let isFavorited = null;
      const viewMatch = /\/api\/items\/([a-zA-Z0-9_-]+)\/view/.exec(html);
      if (viewMatch) {
        try {
          const state = await this.http.json(`${BASE}/api/items/${viewMatch[1]}/view`);
          if (state && state.user && typeof state.saved === 'boolean') {
            isFavorited = state.saved;
          }
        } catch (_) {}
      }

      const detail = {
        id,
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url: `${BASE}/cn/${id}`,
        authors: actors,
        description: meta('og:description'),
        uploaded,
        duration: formatDuration(meta('og:video:duration')),
        tags,
        chapters: null,
        singleChapterId: id,
        mediaType: 'video',
      };
      if (firstActressPath) {
        detail.authorSearch = { filters: { category: firstActressPath } };
      }
      if (isFavorited !== null) {
        detail.isFavorited = isFavorited;
      }
      return detail;
    },

    async related(value, req = {}) {
      const id = validId(value);
      const page = Number(req.page || 1);
      if (!Number.isSafeInteger(page) || page < 1) throw Jmlis.error('CONFIG', '站点返回了无效结果');
      if (page > 1) return { items: [], page, hasNext: false };
      const { doc } = await getPage(this, '/cn/' + id);
      return { items: await relatedItems(this, doc, id), page, hasNext: false };
    },

    async videos(value) {
      const id = validId(value);
      const { html } = await getPage(this, '/cn/' + id);
      const wanted = Number(this.settings && this.settings.quality) || 1080;
      const headers = { Referer: `${BASE}/cn/${id}`, Origin: BASE };
      const master = packedMedia(html)
        .map((payload) => (payload.match(/https:\/\/[^'"\s;]+\/playlist\.m3u8(?:\?[^'"\s;]*)?/) || [])[0])
        .find(Boolean);
      if (master) {
        const expanded = await expandMasterPlaylist(this, master, headers, wanted);
        if (expanded && expanded.length) return expanded;
        const fallbackSources = mediaSources(html);
        if (fallbackSources.length) {
          const preferred = (fallbackSources.find((s) => s.quality <= wanted) || fallbackSources[fallbackSources.length - 1]).quality;
          return fallbackSources.map((s) => ({
            url: s.url,
            quality: String(s.quality),
            label: `${s.quality}P`,
            format: 'hls',
            preferred: s.quality === preferred,
            headers,
          }));
        }
        return [{
          url: master,
          quality: 'auto',
          label: '自动',
          format: 'hls',
          preferred: true,
          headers,
        }];
      }
      const sources = mediaSources(html);
      if (!sources.length) throw Jmlis.error('UNSUPPORTED', '此影片没有可用的 HLS 清晰度');
      const preferred = (sources.find((s) => s.quality <= wanted) || sources[sources.length - 1]).quality;
      return sources.map((s) => ({
        url: s.url,
        quality: String(s.quality),
        label: `${s.quality}P`,
        format: 'hls',
        preferred: s.quality === preferred,
        headers,
      }));
    },

    async favoriteFolders() {
      await getSavedPage(this, 1);
      return [{ id: 'saved', name: '原站收藏' }];
    },

    async favorites(req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const { doc } = await getSavedPage(this, page);
      const items = parseCards(doc);
      let totalPages = page;
      for (const a of doc.select('a[href]')) {
        const m = /[?&]page=(\d+)/.exec(a.attr('href') || '');
        if (m) totalPages = Math.max(totalPages, Number(m[1]));
      }
      return { items, page, totalPages, hasNext: page < totalPages };
    },

    async checkAccount() {
      const { doc } = await getPage(this, '/cn/new');
      const first = parseCards(doc)[0];
      if (!first) throw Jmlis.error('PARSE', '原站互动数据无效');
      const state = await interactionState(this, first.id);
      const loggedIn = Boolean(state.user);
      const username = loggedIn ? String((state.user && (state.user.username || state.user.name)) || '已登录') : '';
      return { loggedIn, username };
    },

    async logout() {
      const cookies = await readCookies(this, BASE);
      const headers = { Accept: 'application/json', Referer: `${BASE}/` };
      if (cookies['XSRF-TOKEN']) {
        try {
          headers['X-XSRF-TOKEN'] = decodeURIComponent(cookies['XSRF-TOKEN']);
        } catch (_) {}
      }
      try {
        await this.http.post(`${BASE}/logout`, { headers });
      } catch (_) {}
      if (this.cookies) {
        for (const name of Object.keys(cookies)) {
          try { await this.cookies.remove(BASE, name); } catch (_) {}
        }
        try { await this.cookies.clear(); } catch (_) {}
      }
      categoryCache = null;
      recombeeUser = '';
      return { ok: true };
    },

    async interaction(workId, req = {}) {
      const id = validId(workId);
      if (req.value !== undefined && req.type !== 'favorite') {
        throw Jmlis.error('CONFIG', '原站互动数据无效');
      }
      let state = await interactionState(this, id);
      if (!state.user) throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
      if (req.value !== undefined) {
        if (typeof req.value !== 'boolean') throw Jmlis.error('CONFIG', '原站互动数据无效');
        if (state.saved !== req.value) {
          const cookies = await readCookies(this, BASE);
          const headers = { Accept: 'application/json', Referer: `${BASE}/cn/${id}` };
          if (cookies['XSRF-TOKEN']) {
            try {
              headers['X-XSRF-TOKEN'] = decodeURIComponent(cookies['XSRF-TOKEN']);
            } catch (_) {
              throw Jmlis.error('LOGIN_REQUIRED', '原站操作未成功，请重试');
            }
          }
          const saveUrl = `${BASE}/api/items/${state.item}/save`;
          const res = req.value
            ? await this.http.post(saveUrl, { headers })
            : await this.http.delete(saveUrl, { headers });
          if (res.status === 401) throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
          if (res.status < 200 || res.status >= 300) {
            throw Jmlis.error('HTTP', `HTTP ${res.status}`, { statusCode: res.status });
          }
          state = await interactionState(this, id);
          if (!state.user || state.saved !== req.value) {
            throw Jmlis.error('HTTP', '原站操作未成功，请重试');
          }
        }
      }
      return { ok: true, favorited: state.saved };
    },
  });
})();
