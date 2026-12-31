(() => {
  'use strict';

  const SITE = {
    key: 'feedmrds',
    name: '每日大赛',
    homepage: 'https://mrdsk.com',
    home: 'https://www.mrds66.com',
    domain: 'mrds66.com',
    archive: false,
    articleTags: true,
    release: 'https://mrdsk.com/',
    encodedRelease: true,
    releaseSelector: 'a[href]',
    hostPattern: /^(?:www\.)?mrds[0-9]+\.com$/i,
    linkPattern: '(?:www\\.)?mrds[0-9]+\\.com',
  };

  // UTF-8 bytes of the site's public AES-CBC image key/iv encoded as Base64
  const IMAGE_DECRYPT_KEY_B64 = 'ZjVkOTY1ZGY3NTMzNjI3MA==';
  const IMAGE_DECRYPT_IV_B64 = 'OTdiNjAzOTRhYmMyZmJlMQ==';

  const CATALOG_TTL_MS = 120000;
  const ORIGIN_CACHE_TTL_MS = 10 * 60 * 1000;
  const ORIGIN_STORE_KEY = 'resolved_origin';
  const MAX_BODY_CHARS = 2097152;
  const MAX_COMMENTS_BYTES = 4 * 1024 * 1024;
  const BODY_SELECTOR = '.post-content[itemprop="articleBody"]';
  const IGNORED_TAGS = new Set(['script', 'style', 'iframe', 'nav', 'form', 'template', 'noscript', 'svg']);
  const IGNORED_CLASSES = new Set([
    'post-actions', 'post-near', 'hot-news-section', 'content-tabs',
    'tags', 'article-download', 'article-ads-btn', 'txt-apps',
  ]);
  const SKIP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
  const PARAGRAPH_RE = /^(?:p|blockquote|h[1-6]|li|figcaption)$/i;
  const ARTICLE_ID_RE = /^[1-9]\d{0,14}$/;
  const VIDEO_ID_RE = /^[1-9]\d{0,20}(?:_\d{1,8})?$/;
  const ARCHIVE_PATH_RE = /^\/archives\/([1-9]\d{0,14})(?:\.html|\/)$/i;
  const PLACEHOLDER_IMG_RE = /\/(?:zw|placeholder)\.(?:png|gif)/i;
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  const TAG_PAGE_OPTIONS = Array.from({ length: 20 }, (_, i) => ({
    value: String(i + 1),
    label: `第 ${i + 1} 页`,
  }));

  const catalogCache = new Map();
  let cachedOrigin = '';
  let cachedOriginAt = 0;

  function hasOwn(obj, key) {
    return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function hasClass(raw, cls) {
    const val = raw && raw.a && raw.a['class'];
    if (!val) return false;
    return (` ${String(val).replace(/\s+/g, ' ').trim()} `).indexOf(` ${cls} `) >= 0;
  }

  function decodeBase64Utf8(input) {
    const clean = String(input || '').replace(/[^A-Za-z0-9+/]/g, '');
    const bytes = [];
    let buffer = 0;
    let bits = 0;
    for (let i = 0; i < clean.length; i++) {
      const idx = B64_CHARS.indexOf(clean[i]);
      if (idx < 0) continue;
      buffer = (buffer << 6) | idx;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 255);
      }
    }
    let out = '';
    for (let i = 0; i < bytes.length;) {
      const b = bytes[i++];
      if (b < 0x80) {
        out += String.fromCharCode(b);
      } else if (b >= 0xc0 && b < 0xe0 && i < bytes.length) {
        out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i++] & 0x3f));
      } else if (b >= 0xe0 && b < 0xf0 && i + 1 < bytes.length) {
        const b2 = bytes[i++];
        const b3 = bytes[i++];
        out += String.fromCharCode(((b & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
      } else if (b >= 0xf0 && b < 0xf8 && i + 2 < bytes.length) {
        const b2 = bytes[i++];
        const b3 = bytes[i++];
        const b4 = bytes[i++];
        let cp = ((b & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f);
        cp -= 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else {
        out += '\ufffd';
      }
    }
    return out;
  }

  function decodeHtmlEntities(s) {
    return String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);/g, (_, num) => {
        const cp = Number(num);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      });
  }

  function htmlToPlainText(rawHtml) {
    let s = String(rawHtml || '');
    s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, '\n');
    s = s.replace(/<[^>]+>/g, '');
    s = decodeHtmlEntities(s);
    s = s.replace(/\r\n?/g, '\n');
    s = s.split('\n').map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim()).join('\n');
    s = s.replace(/\n{3,}/g, '\n\n').trim();
    return s;
  }

  function stripHtmlInline(rawHtml) {
    const s = htmlToPlainText(rawHtml);
    return Jmlis.utils.collapseWhitespace(s);
  }

  function isBadHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || !h.includes('.') || h.includes(' ') || h.includes('/')) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h.startsWith('[')) return true;
    return false;
  }

  function parsePublicHttpsUrl(raw, base, allowedDomain) {
    const str = String(raw == null ? '' : raw).trim();
    if (!str || /[\x00-\x1f\x7f\\]/.test(str)) return null;
    const u = Jmlis.url.parse(str, base);
    if (!u || u.protocol !== 'https:') return null;
    if (u.username || u.password || u.port) return null;
    if (isBadHostname(u.hostname)) return null;
    if (allowedDomain) {
      const d = String(allowedDomain).toLowerCase();
      const h = u.hostname.toLowerCase();
      if (h !== d && !h.endsWith('.' + d)) return null;
    }
    u.hash = '';
    return u;
  }

  const MIRROR_DOMAINS = [
    'always.cqfdkkcg.cc',
    'argue.cqfdkkcg.cc',
    'analyze.cqfdkkcg.cc',
    'cake.rgviaktae.cc',
    'aware.rgviaktae.cc',
    'catch.rgviaktae.cc',
  ];
  const MIRROR_PARENT_DOMAINS = [
    'cqfdkkcg.cc',
    'rgviaktae.cc',
    'cekzdpaek.cc',
  ];
  const DECLARED_DOMAINS = [
    SITE.domain,
    'mrdsk.com',
    ...MIRROR_PARENT_DOMAINS,
  ];

  function isDeclaredDomain(hostname) {
    const h = String(hostname || '').toLowerCase();
    return DECLARED_DOMAINS.some((d) => h === d || h.endsWith('.' + d));
  }

  function isContentHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!isDeclaredDomain(h)) return false;
    if (SITE.hostPattern.test(h)) return true;
    return MIRROR_PARENT_DOMAINS.some((d) => h === d || h.endsWith('.' + d));
  }

  const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  function rotr32(value, bits) {
    return ((value >>> bits) | (value << (32 - bits))) >>> 0;
  }

  function sha256Hex(input) {
    const text = String(input || '');
    const bytes = [];
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    bytes.push(0, 0, 0, 0);
    bytes.push((bitLen >>> 24) & 0xff, (bitLen >>> 16) & 0xff, (bitLen >>> 8) & 0xff, bitLen & 0xff);
    const hash = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    const w = new Array(64);
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) {
        const p = off + i * 4;
        w[i] = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15];
        const y = w[i - 2];
        const s0 = (rotr32(x, 7) ^ rotr32(x, 18) ^ (x >>> 3)) >>> 0;
        const s1 = (rotr32(y, 17) ^ rotr32(y, 19) ^ (y >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = hash[0];
      let b = hash[1];
      let c = hash[2];
      let d = hash[3];
      let e = hash[4];
      let f = hash[5];
      let g = hash[6];
      let h = hash[7];
      for (let i = 0; i < 64; i++) {
        const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
        const ch = ((e & f) ^ ((~e) & g)) >>> 0;
        const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const t2 = (s0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      hash[0] = (hash[0] + a) >>> 0;
      hash[1] = (hash[1] + b) >>> 0;
      hash[2] = (hash[2] + c) >>> 0;
      hash[3] = (hash[3] + d) >>> 0;
      hash[4] = (hash[4] + e) >>> 0;
      hash[5] = (hash[5] + f) >>> 0;
      hash[6] = (hash[6] + g) >>> 0;
      hash[7] = (hash[7] + h) >>> 0;
    }
    let out = '';
    for (let i = 0; i < 8; i++) out += (hash[i] >>> 0).toString(16).padStart(8, '0');
    return out;
  }

  function detectPowChallenge(response) {
    if (!response || Number(response.status) !== 403 || typeof response.body !== 'string') return null;
    const body = response.body;
    if (body.length > 65536 || body.indexOf('sha256') < 0 || body.indexOf('document.cookie') < 0) return null;
    const cMatch = /\bvar\s+c\s*=\s*["']([^"']{1,128})["']/.exec(body);
    if (!cMatch) return null;
    const rule = /sha256\s*\(\s*c\s*\+\s*["']:["']\s*\+\s*n\s*\)\s*\.slice\s*\(\s*0\s*,\s*(\d+)\s*\)\s*===?\s*["']([0-9a-fA-F]+)["']/.exec(body);
    const prefixLen = rule ? Number(rule[1]) : 3;
    const target = rule ? rule[2].toLowerCase() : '000';
    if (!Number.isSafeInteger(prefixLen) || prefixLen < 1 || prefixLen > 8) return null;
    if (!/^[0-9a-f]+$/.test(target) || target.length !== prefixLen) return null;
    const cookieMatch = /document\.cookie\s*=\s*["']([^="']+)=["']\s*\+\s*n\b/.exec(body);
    const cookieName = cookieMatch ? cookieMatch[1] : 'mdv';
    if (!/^[A-Za-z0-9_$-]{1,64}$/.test(cookieName)) return null;
    return { seed: cMatch[1], prefixLen, target, cookieName };
  }

  function solvePowChallenge(challenge, deadlineMs) {
    const prefix = challenge.prefixLen;
    const target = challenge.target;
    const base = challenge.seed + ':';
    const maxIterations = Math.pow(16, prefix) * 8;
    const deadline = Date.now() + (deadlineMs || 8000);
    for (let n = 0; n < maxIterations; n++) {
      if ((n & 255) === 0 && Date.now() > deadline) return null;
      if (sha256Hex(base + n).slice(0, prefix) === target) return n;
    }
    return null;
  }

  async function applyPowChallenge(ctx, url, response) {
    const challenge = detectPowChallenge(response);
    if (!challenge) return false;
    const parsed = Jmlis.url.parse(String(url || ''));
    if (!parsed || parsed.protocol !== 'https:') return false;
    const nonce = solvePowChallenge(challenge, 8000);
    if (nonce === null) return false;
    try {
      await ctx.cookies.set(parsed.origin + '/', challenge.cookieName + '=' + nonce + '; Path=/; Max-Age=86400; Secure; SameSite=Lax');
      return true;
    } catch (_) {
      return false;
    }
  }

  async function httpGet(ctx, url, opts) {
    let response = await ctx.http.get(url, opts);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!detectPowChallenge(response)) break;
      const solved = await applyPowChallenge(ctx, url, response);
      if (!solved) break;
      response = await ctx.http.get(url, opts);
    }
    return response;
  }

  function isAcceptedOrigin(origin) {
    const u = Jmlis.url.parse(String(origin || ''));
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    return isContentHost(u.hostname);
  }

  function isRetryableError(err) {
    if (!err) return false;
    const code = String(err.code || '').toUpperCase();
    if (code === 'TIMEOUT' || code === 'NETWORK' || code === 'CLOUDFLARE') return true;
    const status = Number(err.statusCode || (err.extra && err.extra.statusCode) || 0);
    return status === 403 || status === 502 || status === 503 || status === 504;
  }

  async function verifyHomepage(body) {
    if (typeof body !== 'string' || body.length > MAX_BODY_CHARS) return false;
    const doc = await Jmlis.html.parse(body);
    return Boolean(doc.selectFirst('nav a[href*="/category/"]')) &&
      Boolean(doc.selectFirst('article .post-card'));
  }

  async function discoverOrigins(ctx) {
    const res = await httpGet(ctx, SITE.release, { followRedirects: false, timeout: 15000 });
    ctx.http.ensureOk(res);
    if (res.url !== SITE.release || typeof res.body !== 'string' || res.body.length > MAX_BODY_CHARS) {
      throw Jmlis.error('PARSE', '加载失败');
    }
    let html = res.body;
    if (SITE.encodedRelease) {
      const m = /document\.write\(Base64\.decode\(['"]([A-Za-z0-9+/=]+)['"]\)\)/.exec(html);
      if (m && m[1]) {
        if (m[1].length > MAX_BODY_CHARS) throw Jmlis.error('PARSE', '加载失败');
        try {
          html = decodeBase64Utf8(m[1]);
        } catch (_) {
          throw Jmlis.error('PARSE', '加载失败');
        }
      }
    }
    const doc = await Jmlis.html.parse(html);
    const found = new Set();
    for (const node of doc.select(SITE.releaseSelector)) {
      const href = node.attr('href');
      if (!href) continue;
      const candidate = Jmlis.url.parse(href, SITE.release);
      if (!candidate) continue;
      if (candidate.protocol === 'https:' && !candidate.username && !candidate.password && !candidate.port &&
          candidate.pathname === '/' && !candidate.search && !candidate.hash &&
          isContentHost(candidate.hostname)) {
        found.add(candidate.origin);
      }
    }
    return Array.from(found);
  }

  async function getCurrentOrigin(ctx) {
    const now = Date.now();
    if (cachedOrigin && now - cachedOriginAt < ORIGIN_CACHE_TTL_MS && isAcceptedOrigin(cachedOrigin)) {
      return cachedOrigin;
    }
    try {
      const stored = await ctx.store.get(ORIGIN_STORE_KEY);
      if (typeof stored === 'string' && isAcceptedOrigin(stored)) {
        cachedOrigin = stored;
        cachedOriginAt = now;
        return stored;
      }
    } catch (_) {}
    cachedOrigin = SITE.home;
    cachedOriginAt = now;
    return SITE.home;
  }

  async function setCurrentOrigin(ctx, origin) {
    cachedOrigin = origin;
    cachedOriginAt = Date.now();
    try {
      await ctx.store.set(ORIGIN_STORE_KEY, origin);
    } catch (_) {}
  }

  async function requestWithResolver(ctx, path, opts) {
    const reqOpts = Object.assign({ timeout: 20000 }, opts || {});
    const primary = await getCurrentOrigin(ctx);
    const firstUrl = Jmlis.url.resolve(primary, path);
    try {
      const response = await httpGet(ctx, firstUrl, reqOpts);
      ctx.http.ensureOk(response);
      return { response, origin: primary };
    } catch (err) {
      if (!isRetryableError(err) || !SITE.release) throw err;
      let candidates = [];
      try {
        candidates = await discoverOrigins(ctx);
      } catch (_) {
        candidates = [];
      }
      for (const mirror of MIRROR_DOMAINS) {
        const origin = 'https://' + mirror;
        if (!candidates.includes(origin)) candidates.push(origin);
      }
      if (primary !== SITE.home && !candidates.includes(SITE.home)) {
        candidates.push(SITE.home);
      }
      for (const candidate of candidates) {
        if (candidate === primary || !isAcceptedOrigin(candidate)) continue;
        try {
          const homeRes = await httpGet(ctx, candidate + '/', { timeout: 12000 });
          if (homeRes.status < 200 || homeRes.status >= 300) continue;
          if (!(await verifyHomepage(homeRes.body))) continue;
          const targetUrl = Jmlis.url.resolve(candidate, path);
          const targetRes = path === '/' ? homeRes : await httpGet(ctx, targetUrl, reqOpts);
          ctx.http.ensureOk(targetRes);
          await setCurrentOrigin(ctx, candidate);
          return { response: targetRes, origin: candidate };
        } catch (_) {
          // Try next candidate origin.
        }
      }
      throw err;
    }
  }

  function imageUrl(value, base) {
    if (!value) return '';
    const parsed = parsePublicHttpsUrl(String(value).trim(), base);
    return parsed ? parsed.href : '';
  }

  function idValue(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ARTICLE_ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '内容不存在');
    return id;
  }

  function validTagPath(pathname) {
    if (typeof pathname !== 'string' || !/^\/tag\/[^/]+\/$/.test(pathname)) return false;
    try {
      const name = decodeURIComponent(pathname.slice(5, -1));
      return Boolean(name) && name.length <= 200 && !/[\/\\\x00-\x1f\x7f]/.test(name);
    } catch (_) {
      return false;
    }
  }

  function articlePath(id) {
    return '/archives/' + id + '/';
  }

  function pageValue(value) {
    const raw = value === undefined ? 1 : value;
    const page = Number(raw);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw Jmlis.error('CONFIG', '访问受限');
    }
    return page;
  }

  function itemId(href, base) {
    if (!href) return '';
    const u = Jmlis.url.parse(String(href).trim(), base);
    if (!u || u.origin !== base) return '';
    if (!parsePublicHttpsUrl(u.href, base)) return '';
    const m = ARCHIVE_PATH_RE.exec(u.pathname);
    return m ? m[1] : '';
  }

  function imageFromAttrs(attrs, base) {
    if (!attrs) return '';
    const preferred = ['x-bg-loader-url', 'z-bg-loader-url', 'z-image-loader-url', 'data-src', 'data-original', 'src'];
    for (const name of preferred) {
      const value = hasOwn(attrs, name) ? String(attrs[name] || '') : '';
      if (value && !PLACEHOLDER_IMG_RE.test(value)) {
        const url = imageUrl(value, base);
        if (url) return url;
      }
    }
    const keys = Object.keys(attrs);
    for (const key of keys) {
      const value = String(attrs[key] || '');
      if (/^data-/i.test(key) && /^https:\/\//i.test(value)) {
        const url = imageUrl(value, base);
        if (url) return url;
      }
    }
    return '';
  }

  function imageFromNode(node, base) {
    if (!node || !node.__raw) return '';
    return imageFromAttrs(node.__raw.a, base);
  }

  function rawScriptText(node) {
    const out = [];
    function walk(raw) {
      if (!raw) return;
      if (typeof raw === 'string') {
        out.push(raw);
        return;
      }
      if (Array.isArray(raw.c)) {
        for (let i = 0; i < raw.c.length; i++) walk(raw.c[i]);
      }
    }
    walk(node && node.__raw);
    return out.join('');
  }

  function coverOfCard(card, base) {
    for (const node of card.select('[x-bg-loader-url], [z-bg-loader-url], [z-image-loader-url], img')) {
      const direct = imageFromNode(node, base);
      if (direct) return direct;
    }
    for (const script of card.select('script')) {
      const match = /loadBannerDirect\(\s*['"]([^'"]+)['"]/.exec(rawScriptText(script));
      if (match) return imageUrl(match[1], base);
    }
    return '';
  }

  function coverImagesOfCard(card, base) {
    const found = new Set();
    for (const node of card.select('[x-bg-loader-url], [z-bg-loader-url], [z-image-loader-url], img')) {
      const url = imageFromNode(node, base);
      if (url) found.add(url);
      if (found.size >= 6) break;
    }
    return Array.from(found);
  }

  function textSkippingClass(raw, skipClass) {
    const parts = [];
    function walk(node) {
      if (!node) return;
      if (typeof node === 'string') {
        parts.push(node);
        return;
      }
      if (node.t && SKIP_TEXT_TAGS.has(node.t)) return;
      if (skipClass && hasClass(node, skipClass)) return;
      const ch = node.c || [];
      for (let i = 0; i < ch.length; i++) walk(ch[i]);
    }
    walk(raw);
    return Jmlis.utils.collapseWhitespace(parts.join(''));
  }

  function isIgnoredRaw(raw) {
    if (!raw || !raw.t) return false;
    if (IGNORED_TAGS.has(raw.t)) return true;
    const cls = raw.a && raw.a['class'];
    if (!cls) return false;
    const parts = String(cls).trim().split(/\s+/);
    for (const part of parts) {
      if (IGNORED_CLASSES.has(part)) return true;
    }
    return false;
  }

  function isPlayerRaw(raw) {
    if (!raw || !raw.t) return false;
    if (hasClass(raw, 'dplayer')) return true;
    const attrs = raw.a || {};
    return hasOwn(attrs, 'data-video_id') && (hasOwn(attrs, 'config') || hasOwn(attrs, 'data-config'));
  }

  function countHttpsLinks(raw) {
    let count = 0;
    function walk(node) {
      if (!node || typeof node === 'string') return;
      if (node.t === 'a' && node.a && /^https:\/\//i.test(String(node.a.href || ''))) {
        count++;
      }
      const ch = node.c || [];
      for (let i = 0; i < ch.length; i++) walk(ch[i]);
    }
    walk(raw);
    return count;
  }

  function parsePlayer(raw, base) {
    const attrs = raw.a || {};
    const id = String(attrs['data-video_id'] || '');
    if (!VIDEO_ID_RE.test(id)) throw Jmlis.error('PARSE', '加载失败');
    let data;
    try {
      data = JSON.parse(attrs['data-config'] || attrs['config'] || '{}');
    } catch (_) {}
    const videoObj = data && data.video ? data.video : null;
    const url = imageUrl(videoObj && videoObj.url, base);
    const parsedUrl = url ? Jmlis.url.parse(url) : null;
    const pathname = parsedUrl ? parsedUrl.pathname : '';
    const format = /\.m3u8$/i.test(pathname) ? 'hls' : (/\.mp4$/i.test(pathname) ? 'mp4' : '');
    const preview = imageUrl(
      (videoObj && (videoObj.pic || videoObj.poster)) ||
      (data && (data.pic || data.poster)) ||
      attrs['poster'] ||
      attrs['data-poster'] ||
      '',
      base
    );
    return { id, url, format, preview };
  }

  function parseArticleBody(doc, base) {
    const root = doc.selectFirst(BODY_SELECTOR);
    if (!root || !root.__raw) throw Jmlis.error('PARSE', '加载失败');
    const rootRaw = root.__raw;
    const blocks = [];
    const videosMap = new Map();
    const videoOrder = [];
    const images = [];
    let ended = false;
    let pending = '';

    function flush() {
      const value = pending.replace(/\s+/g, ' ').trim();
      if (value) blocks.push({ type: 'text', text: value });
      pending = '';
    }

    function walk(node, inText, parentIsRoot, inFigure) {
      if (ended || node == null) return;
      if (typeof node === 'string') {
        if (inText) pending += node;
        return;
      }
      if (!node.t || node.t === '#root') return;
      const attrs = node.a || {};
      if (hasOwn(attrs, 'data-reading-content-end')) {
        ended = true;
        return;
      }
      if (isIgnoredRaw(node)) return;
      const tag = node.t.toLowerCase();
      if (tag === 'blockquote' && countHttpsLinks(node) > 1) return;
      if (isPlayerRaw(node)) {
        flush();
        const video = parsePlayer(node, base);
        if (!videosMap.has(video.id)) videoOrder.push(video.id);
        videosMap.set(video.id, video);
        blocks.push({ type: 'video', id: video.id, preview: video.preview });
        return;
      }
      if (tag === 'img') {
        if (!inText && !parentIsRoot && !inFigure) return;
        flush();
        const url = imageFromAttrs(attrs, base);
        if (url) {
          blocks.push({ type: 'image', url });
          images.push(url);
        }
        return;
      }
      if (inText && tag === 'br') {
        pending += ' ';
        return;
      }
      const isParagraph = PARAGRAPH_RE.test(tag);
      const nextInFigure = inFigure || tag === 'figure';
      if (isParagraph) flush();
      const children = node.c || [];
      for (let i = 0; i < children.length; i++) {
        walk(children[i], inText || isParagraph, false, nextInFigure);
        if (ended) break;
      }
      if (isParagraph) flush();
    }

    const topChildren = rootRaw.c || [];
    for (let i = 0; i < topChildren.length; i++) {
      if (typeof topChildren[i] === 'string') continue;
      walk(topChildren[i], false, true, false);
      if (ended) break;
    }

    const videoList = videoOrder.map((vid) => videosMap.get(vid)).filter(Boolean);
    return { root, blocks, images, videos: videosMap, videoList };
  }

  function parseCards(doc, base, page) {
    const items = [];
    const seen = new Set();
    for (const article of doc.select('article')) {
      const card = article.selectFirst('.post-card');
      if (!card) continue;
      const link = article.selectFirst('a[href*="/archives/"]');
      const id = itemId(link ? link.attr('href') : '', base);
      const titleNode = card.selectFirst('[itemprop="headline"], .post-card-bottom-title, h2');
      if (!id || !titleNode || !titleNode.__raw || seen.has(id)) continue;
      const title = textSkippingClass(titleNode.__raw, 'wrap');
      if (!title) continue;
      seen.add(id);
      const dateEl = card.selectFirst('[itemprop="datePublished"]');
      const uploaded = dateEl ? String(dateEl.attr('content') || '') : '';
      const cover = coverOfCard(card, base);
      const coverImgs = coverImagesOfCard(card, base);
      const media = (coverImgs.length ? coverImgs : (cover ? [cover] : [])).map((u) => ({
        type: 'image',
        url: u,
        preview: u,
      }));
      items.push({
        id,
        title,
        cover,
        coverImages: coverImgs,
        mediaType: 'comic',
        detailLayout: 'article',
        uploaded,
        publishedAt: uploaded || undefined,
        media,
      });
    }
    if (items.length === 0 && !doc.selectFirst('#archive, .page-nav')) {
      throw Jmlis.error('PARSE', '加载失败');
    }
    const hasNext = Boolean(doc.selectFirst('link[rel="next"], .page-navigator .next a'));
    return { items, page, hasNext };
  }

  function normalizeSelectedValues(raw) {
    if (raw == null || raw === '') return [];
    if (typeof raw === 'string') return raw.trim() ? [raw.trim()] : [];
    if (Array.isArray(raw)) {
      if (raw.some((v) => typeof v !== 'string')) throw Jmlis.error('CONFIG', '访问受限');
      return raw.map((v) => v.trim()).filter(Boolean);
    }
    throw Jmlis.error('CONFIG', '访问受限');
  }

  function stableHash(value) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    const input = String(value || '');
    for (let i = 0; i < input.length; i++) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  async function fetchDocument(ctx, path) {
    const { response, origin } = await requestWithResolver(ctx, path, { timeout: 20000 });
    const doc = await Jmlis.html.parse(response.body);
    return { doc, origin };
  }

  async function fetchCatalog(ctx, kind, page) {
    const p = page || 1;
    const cacheKey = `${kind}:${p}`;
    const cached = catalogCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CATALOG_TTL_MS) {
      return cached.values;
    }
    const tagsPath = p === 1 ? '/tags.html' : `/tags/${p}/`;
    const { doc, origin: base } = await fetchDocument(ctx, kind === 'category' ? '/' : tagsPath);
    const selector = kind === 'category' ? 'nav a[href*="/category/"]' : 'a[href*="/tag/"]';
    const pattern = kind === 'category' ? /^\/category\/[a-z0-9_-]+\/$/i : /^\/tag\/[^/]+\/$/i;
    const found = new Map();
    for (const node of doc.select(selector)) {
      const href = node.attr('href');
      if (!href) continue;
      const u = Jmlis.url.parse(href, base);
      if (!u || u.origin !== base || u.search || u.hash) continue;
      if (!pattern.test(u.pathname)) continue;
      const label = node.text() || Jmlis.utils.collapseWhitespace(node.attr('title') || '');
      if (label && label.length <= 256 && !/[\x00-\x1f\x7f]/.test(label)) {
        found.set(u.pathname, label);
      }
    }
    const values = Array.from(found, ([value, label]) => ({ value, label }));
    if (!values.length || values.length > 500) throw Jmlis.error('PARSE', '加载失败');
    catalogCache.set(cacheKey, { at: Date.now(), values });
    return values;
  }

  Jmlis.register({
    apiVersion: 1,
    key: SITE.key,
    name: SITE.name,
    version: '1.1.0',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'feed',
    language: 'zh',
    color: '#488A7B',
    description: '吃瓜图文，支持分类、标签、搜索、视频与评论',
    homepage: SITE.homepage,
    domains: DECLARED_DOMAINS,
    network: { mode: 'browser', vpnHint: true },
    imageDecrypt: {
      type: 'aes-cbc',
      keyBase64: IMAGE_DECRYPT_KEY_B64,
      ivBase64: IMAGE_DECRYPT_IV_B64,
    },
    media: { mode: 'native', scope: 'session', origin: SITE.home },
    linkPatterns: [SITE.linkPattern + '/archives/([1-9]\\d{0,14})(?:\\.html|/)(?:[?#]|$)'],
    idPattern: '^([1-9]\\d{0,14})$',
    defaultFeed: 'recommend',
    layout: 'timeline',
    pagination: 'infinite',
    detailLayout: 'article',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'timeline', pagination: 'infinite', detailLayout: 'article' },
      {
        key: 'category',
        label: '分类',
        layout: 'timeline',
        pagination: 'infinite',
        detailLayout: 'article',
        options: [
          { key: 'category', label: '分类', default: '', dynamic: true, options: [] },
        ],
      },
      {
        key: 'tag',
        label: '标签',
        layout: 'timeline',
        pagination: 'infinite',
        detailLayout: 'article',
        options: [
          { key: 'tagPage', label: '标签页', default: '1', options: TAG_PAGE_OPTIONS },
          { key: 'tag', label: '标签', default: '', dynamic: true, dependsOn: ['tagPage'], options: [] },
        ],
      },
    ],
    searchHint: '搜索每日大赛图文或视频',

    async filterOptions(req) {
      const request = req && typeof req === 'object' ? req : {};
      const values = request.values && typeof request.values === 'object' ? request.values : {};
      if (request.scope !== 'feed' || !['category', 'tag'].includes(request.filter) || request.feed !== request.filter) {
        throw Jmlis.error('CONFIG', '访问受限');
      }
      const choices = await fetchCatalog(this, request.filter, request.filter === 'tag' ? pageValue(values.tagPage) : 1);
      return [{ value: '', label: '全部' }, ...choices];
    },

    async feed(key, req = {}) {
      const opts = req && typeof req === 'object' ? req : {};
      const page = pageValue(opts.page);
      const options = opts.options && typeof opts.options === 'object' ? opts.options : {};
      const cursor = opts.cursor;

      if (key === 'category' || key === 'tag') {
        const selected = normalizeSelectedValues(options[key]);
        if (selected.length > 0) {
          const choices = await fetchCatalog(this, key, key === 'tag' ? pageValue(options.tagPage) : 1);
          if (selected.some((v) => !choices.some((c) => c.value === v))) {
            throw Jmlis.error('CONFIG', '访问受限');
          }
          const paths = Array.from(new Set(selected));
          if (paths.length === 1) {
            const targetPath = paths[0] + (page === 1 ? '' : `${page}/`);
            const { doc, origin } = await fetchDocument(this, targetPath);
            return parseCards(doc, origin, page);
          }
          let state = { paths, pages: paths.map(() => 1), seen: [] };
          if (cursor) {
            try {
              state = JSON.parse(cursor);
            } catch (_) {
              throw Jmlis.error('CONFIG', '访问受限');
            }
            if (JSON.stringify(state.paths) !== JSON.stringify(paths) ||
                !Array.isArray(state.pages) || state.pages.length !== paths.length ||
                state.pages.some((p) => !Number.isSafeInteger(p) || p < 0 || p > 10000) ||
                !Array.isArray(state.seen) || state.seen.some((id) => !ARTICLE_ID_RE.test(id))) {
              throw Jmlis.error('CONFIG', '访问受限');
            }
          } else if (page !== 1) {
            throw Jmlis.error('CONFIG', '访问受限');
          }
          const seen = new Set(state.seen);
          const positivePages = state.pages.filter((p) => p > 0);
          if (!positivePages.length) return { items: [], page, hasNext: false };
          const nextPage = Math.min(...positivePages);
          const branch = state.pages.findIndex((p) => p > 0 && p === nextPage);
          if (branch < 0) return { items: [], page, hasNext: false };
          const branchPage = state.pages[branch];
          const branchPath = paths[branch] + (branchPage === 1 ? '' : `${branchPage}/`);
          const { doc, origin } = await fetchDocument(this, branchPath);
          const result = parseCards(doc, origin, page);
          const items = [];
          for (const item of result.items) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              items.push(item);
            }
          }
          state.pages[branch] = result.hasNext ? branchPage + 1 : 0;
          state.seen = Array.from(seen);
          const hasNext = state.pages.some((p) => p > 0);
          return { items, page, hasNext, cursor: hasNext ? JSON.stringify(state) : undefined };
        }
      } else if (key !== 'recommend') {
        throw Jmlis.error('CONFIG', '访问受限');
      }

      const path = page === 1 ? '/' : `/page/${page}/`;
      const { doc, origin } = await fetchDocument(this, path);
      return parseCards(doc, origin, page);
    },

    async search(req = {}) {
      const opts = req && typeof req === 'object' ? req : {};
      const page = pageValue(opts.page);
      const keyword = String(opts.keyword || '').trim();
      if (!keyword || keyword.length > 200) throw Jmlis.error('CONFIG', '访问受限');
      const mediaType = String(opts.mediaType || '').trim().toLowerCase();
      if (mediaType && mediaType !== 'comic' && mediaType !== 'video') {
        return { items: [], page, hasNext: false };
      }
      const path = `/search/${encodeURIComponent(keyword)}/${page === 1 ? '' : `${page}/`}`;
      const { doc, origin } = await fetchDocument(this, path);
      return parseCards(doc, origin, page);
    },

    async detail(workId) {
      const id = idValue(workId);
      const path = articlePath(id);
      const { doc, origin: base } = await fetchDocument(this, path);
      const h1 = doc.selectFirst('h1.post-title');
      const headlineMeta = doc.selectFirst('article.post meta[itemprop="headline"]');
      const title = (h1 ? h1.text() : '') || (headlineMeta ? String(headlineMeta.attr('content') || '').trim() : '');
      const parsed = parseArticleBody(doc, base);
      if (!title || !parsed.blocks.length) throw Jmlis.error('PARSE', '加载失败');

      const tagItems = [];
      const seenPaths = new Set();
      const seenNames = new Set();
      const tagNodes = doc.select('.tags a[href*="/tag/"], .article-tag-list a[href], .keywords a[href], article a[rel=tag][href]');
      for (const node of tagNodes) {
        const href = node.attr('href');
        const name = node.text();
        if (!href || !name || name.length > 256 || /[\x00-\x1f\x7f]/.test(name)) continue;
        const tag = Jmlis.url.parse(href, base);
        if (!tag || tag.protocol !== 'https:' || tag.origin !== base ||
            tag.username || tag.password || tag.port || tag.search || tag.hash ||
            !validTagPath(tag.pathname)) {
          continue;
        }
        const nameKey = name.toLowerCase();
        if (seenPaths.has(tag.pathname) || seenNames.has(nameKey)) continue;
        seenPaths.add(tag.pathname);
        seenNames.add(nameKey);
        tagItems.push({ name, keyword: name });
      }

      const isNoiseText = (txt) => {
        const s = String(txt || '').trim();
        if (!s) return true;
        if (/^(?:正文内容|热门大赛|发现更多热门内容|热门吃瓜|相关推荐|精彩推荐|猜你喜欢)$/.test(s)) return true;
        if (/^下载(?:每日大赛|51吃瓜|黑料(?:网|不打烊)?)\s*APP/i.test(s)) return true;
        return false;
      };
      const cleanedBlocks = parsed.blocks.filter((b) => b.type !== 'text' || !isNoiseText(b.text));
      const textBlocks = cleanedBlocks.filter((b) => b.type === 'text');
      const description = textBlocks.length
        ? textBlocks.map((b) => b.text).join('\n\n')
        : parsed.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');

      const chapters = [];
      if (parsed.images.length > 0) {
        chapters.push({
          id: 'images',
          title: parsed.images.length > 1 ? `图集（${parsed.images.length}P）` : '图集',
          mediaType: 'comic',
        });
      }
      for (let i = 0; i < parsed.videoList.length; i++) {
        const v = parsed.videoList[i];
        chapters.push({
          id: `video:${v.id}`,
          title: parsed.videoList.length > 1 ? `视频 ${i + 1}` : '视频',
          mediaType: 'video',
        });
      }

      const metaImage = doc.selectFirst('meta[itemprop="image"]');
      const standardCover = metaImage ? imageUrl(metaImage.attr('content'), base) : '';
      const firstVideoPreview = parsed.videoList.length ? parsed.videoList[0].preview : '';
      const cover = standardCover || parsed.images[0] || firstVideoPreview || '';
      const metaDate = doc.selectFirst('meta[itemprop="datePublished"]');
      const uploaded = metaDate ? String(metaDate.attr('content') || '') : '';
      const workMediaType = parsed.images.length > 0
        ? 'comic'
        : (parsed.videoList.length > 0 ? 'video' : 'comic');

      const detailBlocks = (cleanedBlocks.length ? cleanedBlocks : parsed.blocks).map((b) => {
        if (b.type === 'text') return { type: 'text', text: b.text };
        if (b.type === 'image') return { type: 'image', url: b.url, preview: b.url };
        return {
          type: 'video',
          preview: b.preview || cover || undefined,
          chapterId: `video:${b.id}`,
        };
      });
      const detailMedia = [];
      for (const v of parsed.videoList) {
        detailMedia.push({
          type: 'video',
          preview: v.preview || cover || undefined,
          chapterId: `video:${v.id}`,
        });
      }
      for (const imgUrl of parsed.images) {
        detailMedia.push({ type: 'image', url: imgUrl, preview: imgUrl });
      }

      const result = {
        id,
        mediaType: workMediaType,
        detailLayout: 'article',
        title,
        cover,
        url: base + path,
        content: description,
        description,
        uploaded,
        publishedAt: uploaded || undefined,
        media: detailMedia,
        blocks: detailBlocks,
        tags: tagItems.length ? [{ label: '标签', tags: tagItems }] : [],
        chapters,
      };
      if (parsed.images.length > 0) result.pages = parsed.images.length;
      if (chapters.length === 1) result.singleChapterId = chapters[0].id;
      return result;
    },

    async comments(workId, req = {}) {
      const id = idValue(workId);
      const request = req && typeof req === 'object' ? req : {};
      const page = pageValue(request.page);
      if (page > 1) return { items: [], page, hasNext: false };
      const rawParent = request.parentId == null ? '' : String(request.parentId).trim();
      const requestedParent = rawParent === '0' ? '' : rawParent;
      if (requestedParent.length > 256) throw Jmlis.error('CONFIG', '访问受限');

      const { response: res } = await requestWithResolver(this, `/comment/${id}.json`, { timeout: 20000 });
      if (typeof res.body !== 'string' || res.body.length > MAX_COMMENTS_BYTES) {
        throw Jmlis.error('PARSE', '加载失败');
      }
      let raw;
      try {
        raw = JSON.parse(res.body);
      } catch (_) {
        throw Jmlis.error('PARSE', '加载失败');
      }
      if (!Array.isArray(raw)) throw Jmlis.error('PARSE', '加载失败');

      const seenIds = new Set();
      const counts = new Map();
      let requestedReplies;

      function parseList(list, parentId, depth) {
        const result = [];
        if (!Array.isArray(list) || depth > 5) return result;
        for (const row of list) {
          if (seenIds.size >= 2000) throw Jmlis.error('PARSE', '加载失败');
          if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
          const author = stripHtmlInline(typeof row.author === 'string' ? row.author : '').slice(0, 200);
          const date = typeof row.date === 'string' ? row.date.trim().slice(0, 100) : '';
          const rawText = typeof row.text === 'string' ? row.text : '';
          const body = htmlToPlainText(rawText);
          if (!body) continue;

          const supplied = row.id !== undefined ? row.id
            : (row.cid !== undefined ? row.cid
              : (row.comment_id !== undefined ? row.comment_id : row.commentId));
          let local = '';
          if ((typeof supplied === 'string' || typeof supplied === 'number') &&
              /^[A-Za-z0-9_-]{1,64}$/.test(String(supplied))) {
            local = String(supplied);
          } else {
            local = 'h' + stableHash(JSON.stringify([author, date, rawText]));
          }
          const baseId = parentId ? `${parentId}.${local}` : local;
          let commentId = baseId;
          let suffix = counts.get(baseId) || 1;
          while (seenIds.has(commentId)) {
            commentId = `${baseId}-${++suffix}`;
          }
          counts.set(baseId, suffix);
          seenIds.add(commentId);

          const replies = depth < 5 ? parseList(row.children, commentId, depth + 1) : [];
          if (commentId === requestedParent) requestedReplies = replies;

          const item = {
            id: commentId,
            author: { name: author || '匿名' },
            body,
            date,
            likes: 0,
            replyCount: replies.length,
            repliesAvailable: replies.length > 0,
            replies,
          };
          if (parentId) item.parentId = parentId;
          result.push(item);
        }
        return result;
      }

      const items = parseList(raw, '', 0);
      if (requestedParent && !requestedReplies) {
        throw Jmlis.error('NOT_FOUND', '内容不存在');
      }
      return {
        items: requestedReplies || items,
        page,
        hasNext: false,
      };
    },

    async chapter(workId) {
      const id = idValue(workId);
      const { doc, origin: base } = await fetchDocument(this, articlePath(id));
      const parsed = parseArticleBody(doc, base);
      if (!parsed.images.length) {
        throw Jmlis.error('NOT_FOUND', '该文章不包含图片');
      }
      return {
        pages: parsed.images.map((url) => ({ url })),
      };
    },

    async videos(workId, chapterId) {
      const id = idValue(workId);
      const { doc, origin: base } = await fetchDocument(this, articlePath(id));
      const parsed = parseArticleBody(doc, base);
      let episode = String(chapterId == null ? '' : chapterId).trim();
      if (episode.startsWith('video:')) episode = episode.slice(6);

      let video = null;
      if (!episode || episode === '_' || episode === id) {
        video = parsed.videoList.find((v) => Boolean(v.format)) || null;
      } else {
        if (!VIDEO_ID_RE.test(episode)) throw Jmlis.error('NOT_FOUND', '内容不存在');
        video = parsed.videos.get(episode) || null;
      }

      if (!video || !video.format || !video.url) {
        throw Jmlis.error('UNSUPPORTED', '该媒体暂不支持，请在原站打开');
      }
      const source = {
        quality: 0,
        label: '原画',
        url: video.url,
        format: video.format,
        preferred: true,
      };
      source.headers = { Referer: base + articlePath(id) };
      return [source];
    },
  });
})();
