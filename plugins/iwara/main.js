(() => {
  const BASE_MAIN = 'https://www.iwara.tv';
  const BASE_AI = 'https://www.iwara.ai';
  const API_PRIMARY = 'https://api.iwara.tv';
  const API_BACKUP = 'https://apiq.iwara.tv';
  const IMG_BASE = 'https://i.iwara.tv';
  const FILES_BASE = 'https://files.iwara.tv';
  const PAGE_SIZE = 20;
  const VERSION_SALT = 'mSvL05GfEmeEmsEYfGCnVpEjYgTJraJN';

  const STORE_REFRESH = '__auth_refresh_token';
  const STORE_ACCESS = '__auth_access_token';
  const STORE_META = 'iwara_account_meta';

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SAFE_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
  const WORK_ID_PART_RE = /^[A-Za-z0-9_-]{4,32}$/;
  const USER_SLUG_RE = /^[A-Za-z0-9_.-]{2,40}$/;
  const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|mkv|avi)$/i;
  const YOUTUBE_ID_RE = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:.*[?&]v=|embed\/|v\/|shorts\/|live\/))([\w-]{11})/i;

  const SORT_OPTIONS = [
    { value: 'views', label: '最多观看' },
    { value: 'trending', label: '趋势热门' },
    { value: 'date', label: '最新发布' },
    { value: 'popularity', label: '人气流行' },
    { value: 'likes', label: '最多点赞' },
  ];
  const RATING_OPTIONS = [
    { value: 'all', label: '全部' },
    { value: 'general', label: '全年龄' },
    { value: 'ecchi', label: 'Ecchi' },
  ];
  const FEED_RATING_OPTIONS = [
    { value: '@setting', label: '跟随设置' },
    ...RATING_OPTIONS,
  ];
  const DATE_OPTIONS = [
    { value: '', label: '全部时间' },
    { value: '2026', label: '2026 年' },
    { value: '2025', label: '2025 年' },
    { value: '2024', label: '2024 年' },
    { value: '2023', label: '2023 年' },
    { value: '2022', label: '2022 年' },
    { value: '2021', label: '2021 年' },
    { value: '2020', label: '2020 年' },
    { value: '2019', label: '2019 年' },
    { value: '2018', label: '2018 年' },
    { value: '2017', label: '2017 年' },
    { value: '2016', label: '2016 年' },
  ];
  const SEARCH_SCOPE_OPTIONS = [
    { value: 'auto', label: '综合 (视频+作者)' },
    { value: 'videos', label: '仅视频' },
    { value: 'user', label: '按作者' },
    { value: 'tag', label: '按标签' },
    { value: 'images', label: '图集' },
  ];
  const SUB_CONTENT_OPTIONS = [
    { value: 'videos', label: '视频' },
    { value: 'images', label: '图集' },
  ];

  const ALLOWED_SORTS = new Set(SORT_OPTIONS.map((o) => o.value));
  const ALLOWED_RATINGS = new Set(RATING_OPTIONS.map((o) => o.value));
  const ALLOWED_DATES = new Set(DATE_OPTIONS.map((o) => o.value).filter(Boolean));
  const ALLOWED_SCOPES = new Set(SEARCH_SCOPE_OPTIONS.map((o) => o.value));

  // Bounded LRU caches (QuickJS safe)
  const userHandleToId = Jmlis.utils.lruMap(256);
  const workMetaCache = Jmlis.utils.lruMap(256);
  const autoUserFallbackCache = Jmlis.utils.lruMap(64);

  function isPublicHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.home.arpa')) {
      return false;
    }
    if (h.startsWith('[') || /^[\d.]+$/.test(h)) return false;
    return h.includes('.');
  }

  function safeHttpsUrl(raw, base) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base || BASE_MAIN);
    if (!u || u.protocol !== 'https:' || u.username || u.password) return null;
    if (u.port && String(u.port) !== '443') return null;
    if (!isPublicHostname(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function isUuid(v) {
    return UUID_RE.test(String(v == null ? '' : v).trim());
  }

  function validSafeId(v, label) {
    const id = String(v == null ? '' : v).trim();
    if (!SAFE_ID_RE.test(id)) {
      throw Jmlis.error('NOT_FOUND', `${label || '编号'}无效`);
    }
    return id;
  }

  function parseWorkId(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) throw Jmlis.error('NOT_FOUND', '作品编号无效');

    const urlVideo = /\/videos?\/([A-Za-z0-9_-]{4,32})(?:[/?#]|$)/i.exec(s);
    if (urlVideo && /^https?:\/\//i.test(s)) {
      return { kind: 'video', id: urlVideo[1] };
    }
    const urlImage = /\/image\/([A-Za-z0-9_-]{4,32})(?:[/?#]|$)/i.exec(s);
    if (urlImage && /^https?:\/\//i.test(s)) {
      return { kind: 'image', id: urlImage[1] };
    }

    const prefixed = /^(video|image)[:/]([A-Za-z0-9_-]{4,32})$/i.exec(s);
    if (prefixed) {
      return { kind: prefixed[1].toLowerCase(), id: prefixed[2] };
    }

    if (WORK_ID_PART_RE.test(s)) {
      return { kind: 'video', id: s };
    }
    throw Jmlis.error('NOT_FOUND', '作品编号无效');
  }

  function resolveSite(ctx, siteOverride) {
    const raw = siteOverride || (ctx && ctx.settings && ctx.settings.site) || 'main';
    const key = String(raw).trim().toLowerCase();
    if (key === 'ai' || key === 'iwara_ai' || key === 'www.iwara.ai' || key === 'iwara.ai') {
      return { siteKey: 'ai', host: 'www.iwara.ai', base: BASE_AI };
    }
    return { siteKey: 'main', host: 'www.iwara.tv', base: BASE_MAIN };
  }

  function resolveApiBase(ctx) {
    const raw = ctx && ctx.settings && ctx.settings.apiHost;
    return String(raw || '').trim().toLowerCase() === 'apiq' ? API_BACKUP : API_PRIMARY;
  }

  function resolveDefaultRating(ctx, rawVal) {
    const v = String(rawVal == null ? '' : rawVal).trim();
    if (v && v !== '@setting' && ALLOWED_RATINGS.has(v)) return v;
    const s = String((ctx && ctx.settings && ctx.settings.rating) || 'all').trim();
    return ALLOWED_RATINGS.has(s) ? s : 'all';
  }

  // ===== Pure-JS UTF-8 + SHA-1 + Base64URL (QuickJS safe) =====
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

  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function base64UrlDecodeAscii(input) {
    let s = String(input || '').replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
    while (s.length % 4) s += '=';
    let out = '';
    for (let i = 0; i < s.length; i += 4) {
      const c1 = B64_CHARS.indexOf(s[i]);
      const c2 = B64_CHARS.indexOf(s[i + 1]);
      const c3 = s[i + 2] === '=' ? -1 : B64_CHARS.indexOf(s[i + 2]);
      const c4 = s[i + 3] === '=' ? -1 : B64_CHARS.indexOf(s[i + 3]);
      if (c1 < 0 || c2 < 0) break;
      const b1 = (c1 << 2) | (c2 >> 4);
      out += String.fromCharCode(b1);
      if (c3 >= 0) {
        const b2 = ((c2 & 15) << 4) | (c3 >> 2);
        out += String.fromCharCode(b2);
        if (c4 >= 0) {
          const b3 = ((c3 & 3) << 6) | c4;
          out += String.fromCharCode(b3);
        }
      }
    }
    return out;
  }

  function decodeJwtExp(jwt) {
    try {
      const parts = String(jwt || '').split('.');
      if (parts.length < 2) return 0;
      const payloadStr = base64UrlDecodeAscii(parts[1]);
      const payload = JSON.parse(payloadStr);
      const exp = Number(payload && payload.exp);
      return Number.isFinite(exp) && exp > 0 ? exp : 0;
    } catch (_) {
      return 0;
    }
  }

  function isTokenExpiring(jwt, bufferSec) {
    if (!jwt || typeof jwt !== 'string') return true;
    const exp = decodeJwtExp(jwt);
    if (!exp) return true;
    const nowSec = Math.floor(Date.now() / 1000);
    return exp <= nowSec + (bufferSec || 0);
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

  function parseJsonSafe(body) {
    try {
      return JSON.parse(String(body || ''));
    } catch (_) {
      return null;
    }
  }

  function getHeaderLower(headers, name) {
    if (!headers || typeof headers !== 'object') return '';
    const target = String(name || '').toLowerCase();
    for (const k of Object.keys(headers)) {
      if (String(k).toLowerCase() === target) {
        return String(headers[k] == null ? '' : headers[k]);
      }
    }
    return '';
  }

  function looksLikeCloudflare(status, headers, body) {
    if (status !== 403 && status !== 503 && status !== 429) return false;
    const mitigated = getHeaderLower(headers, 'cf-mitigated').toLowerCase();
    if (mitigated.includes('challenge')) return true;
    const sample = String(body || '').slice(0, 8192).toLowerCase();
    return (
      sample.includes('challenges.cloudflare.com') ||
      (sample.includes('just a moment') && sample.includes('cf-browser-verification')) ||
      sample.includes('_cf_chl_opt')
    );
  }

  async function clearAuthStore(ctx) {
    await ctx.store.remove(STORE_REFRESH);
    await ctx.store.remove(STORE_ACCESS);
    await ctx.store.remove(STORE_META);
    await ctx.store.flush();
  }

  async function getAccessToken(ctx, opts = {}) {
    const required = Boolean(opts.required);
    const forceRefresh = Boolean(opts.forceRefresh);

    const cachedAccess = await ctx.store.get(STORE_ACCESS);
    if (!forceRefresh && typeof cachedAccess === 'string' && cachedAccess && !isTokenExpiring(cachedAccess, 120)) {
      return cachedAccess;
    }

    const refresh = await ctx.store.get(STORE_REFRESH);
    if (typeof refresh !== 'string' || !refresh) {
      if (required) throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Iwara 账号');
      return '';
    }
    if (isTokenExpiring(refresh, 30)) {
      await clearAuthStore(ctx);
      if (required) throw Jmlis.error('LOGIN_REQUIRED', 'Iwara 登录已过期，请重新登录');
      return '';
    }

    const site = resolveSite(ctx, opts.siteOverride);
    const apiBase = resolveApiBase(ctx);
    let res;
    try {
      res = await ctx.http.post(`${apiBase}/user/token`, {
        headers: {
          Authorization: `Bearer ${refresh}`,
          'Content-Type': 'application/json',
          'X-Site': site.host,
          Origin: site.base,
          Referer: `${site.base}/`,
        },
        body: '',
        timeout: 30000,
      });
    } catch (err) {
      if (required) throw err;
      return '';
    }

    if (res.status === 401) {
      await clearAuthStore(ctx);
      if (required) throw Jmlis.error('LOGIN_REQUIRED', 'Iwara 登录已过期，请重新登录', { statusCode: 401 });
      return '';
    }
    if (res.status === 403 && looksLikeCloudflare(res.status, res.headers, res.body)) {
      if (required) throw Jmlis.error('CONFIRM_REQUIRED', '需要完成 Cloudflare 验证', { statusCode: 403 });
      return '';
    }
    if (res.status < 200 || res.status >= 300) {
      if (required) throw Jmlis.error('HTTP', 'Iwara 令牌刷新失败', { statusCode: res.status });
      return '';
    }

    const data = parseJsonSafe(res.body);
    const accessToken = data && typeof data.accessToken === 'string' ? data.accessToken.trim() : '';
    if (!accessToken) {
      if (required) throw Jmlis.error('PARSE', 'Iwara 返回的令牌无效');
      return '';
    }
    await ctx.store.set(STORE_ACCESS, accessToken);
    await ctx.store.flush();
    return accessToken;
  }

  function mapSiteIdToKey(siteId) {
    const s = String(siteId || '').trim().toLowerCase();
    if (s === 'iwara_ai' || s === 'ai' || s.includes('iwara.ai')) return 'ai';
    if (s === 'iwara' || s === 'main' || s.includes('iwara.tv')) return 'main';
    return '';
  }

  async function apiRequest(ctx, method, path, opts = {}) {
    const m = String(method || 'GET').toUpperCase();
    const authMode = opts.auth || 'optional';
    const site = resolveSite(ctx, opts.siteOverride);
    const apiBase = resolveApiBase(ctx);

    let accessToken = '';
    if (authMode === 'required') {
      accessToken = await getAccessToken(ctx, { required: true, siteOverride: opts.siteOverride });
    } else if (authMode === 'optional') {
      accessToken = await getAccessToken(ctx, { required: false, siteOverride: opts.siteOverride });
    }

    const headers = {
      'X-Site': site.host,
      Origin: site.base,
      Referer: `${site.base}/`,
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    const reqOpts = { headers, timeout: 30000 };
    if (opts.params) reqOpts.params = opts.params;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      reqOpts.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }

    const url = `${apiBase}${path}`;
    let res;
    if (m === 'POST') res = await ctx.http.post(url, reqOpts);
    else if (m === 'DELETE') res = await ctx.http.delete(url, reqOpts);
    else if (m === 'PUT') res = await ctx.http.put(url, reqOpts);
    else res = await ctx.http.get(url, reqOpts);

    if (res.status === 401) {
      if (accessToken && !opts._retriedAuth) {
        const refreshed = await getAccessToken(ctx, {
          required: authMode === 'required',
          forceRefresh: true,
          siteOverride: opts.siteOverride,
        });
        if (refreshed) {
          return apiRequest(ctx, m, path, { ...opts, _retriedAuth: true });
        }
      }
      throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Iwara 账号', { statusCode: 401 });
    }

    if (res.status === 403) {
      if (looksLikeCloudflare(res.status, res.headers, res.body)) {
        throw Jmlis.error('CONFIRM_REQUIRED', '需要完成 Cloudflare 验证', { statusCode: 403 });
      }
      const errData = parseJsonSafe(res.body);
      const errMsg = errData && typeof errData.message === 'string' ? errData.message : '';
      if (errMsg === 'errors.differentSite' && !opts._retriedSite) {
        const targetSite = mapSiteIdToKey(errData.siteId);
        if (targetSite && targetSite !== site.siteKey) {
          return apiRequest(ctx, m, path, { ...opts, siteOverride: targetSite, _retriedSite: true });
        }
      }
      if (errMsg === 'errors.privateVideo') {
        if (!accessToken) {
          throw Jmlis.error('LOGIN_REQUIRED', '此视频为私密或好友可见，请登录后观看', { statusCode: 403 });
        }
        throw Jmlis.error('BLOCKED', '此视频仅作者好友可见，当前账号无权观看', { statusCode: 403 });
      }
      throw Jmlis.error('BLOCKED', errMsg || '无权访问此内容', { statusCode: 403 });
    }

    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或需要登录查看', { statusCode: 404 });
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', 'Iwara 请求失败', { statusCode: res.status });
    }

    const rawBody = String(res.body == null ? '' : res.body).trim();
    if (res.status === 204 || (!rawBody && m !== 'GET')) {
      return {};
    }
    const parsed = parseJsonSafe(rawBody);
    if (parsed === null) {
      throw Jmlis.error('PARSE', 'Iwara 返回的数据无效');
    }
    return parsed;
  }

  function formatDuration(sec) {
    const n = Math.floor(Number(sec));
    if (!Number.isFinite(n) || n <= 0) return '';
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = n % 60;
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function extractYoutubeId(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    const m = YOUTUBE_ID_RE.exec(s);
    return m && m[1] ? m[1] : '';
  }

  function extractAvatar(user) {
    if (!user || typeof user !== 'object') return '';
    const av = user.avatar;
    if (!av) return '';
    if (typeof av === 'string') {
      const u = safeHttpsUrl(av, BASE_MAIN);
      return u ? u.href : '';
    }
    if (typeof av === 'object' && av.id && av.name) {
      const u = safeHttpsUrl(
        `${IMG_BASE}/image/avatar/${encodeURIComponent(String(av.id))}/${encodeURIComponent(String(av.name))}`,
        BASE_MAIN
      );
      return u ? u.href : '';
    }
    if (typeof av === 'object' && typeof av.path === 'string' && av.path.trim()) {
      const rel = av.path.trim().replace(/^\/+/, '');
      const u = safeHttpsUrl(`${IMG_BASE}/image/${rel}`, BASE_MAIN);
      return u ? u.href : '';
    }
    return '';
  }

  function buildVideoCover(v) {
    const ct = v && v.customThumbnail;
    if (ct && typeof ct === 'object' && ct.id && ct.name) {
      const u = safeHttpsUrl(
        `${IMG_BASE}/image/thumbnail/${encodeURIComponent(String(ct.id))}/${encodeURIComponent(String(ct.name))}`,
        BASE_MAIN
      );
      if (u) return u.href;
    }
    const ytId = v && v.embedUrl ? extractYoutubeId(v.embedUrl) : '';
    if (ytId) {
      const u = safeHttpsUrl(`${IMG_BASE}/image/embed/thumbnail/youtube/${encodeURIComponent(ytId)}`, BASE_MAIN);
      if (u) return u.href;
    }
    const f = v && v.file;
    if (f && f.id) {
      const thumbRaw = Number(v && v.thumbnail);
      const thumbIdx = Number.isInteger(thumbRaw) && thumbRaw >= 0 && thumbRaw < 100 ? thumbRaw : 0;
      const thumbName = `thumbnail-${String(thumbIdx).padStart(2, '0')}.jpg`;
      return `${FILES_BASE}/image/thumbnail/${encodeURIComponent(String(f.id))}/${thumbName}`;
    }
    return '';
  }

  function cacheUser(user) {
    if (!user || typeof user !== 'object') return;
    const id = isUuid(user.id) ? String(user.id).trim() : '';
    if (!id) return;
    const handle = String(user.username || '').trim();
    const name = String(user.name || handle || '').trim();
    const entry = { id, username: handle, name };
    if (handle) userHandleToId.set(handle.toLowerCase(), entry);
    if (name) userHandleToId.set(name.toLowerCase(), entry);
  }

  function buildAuthorFields(user) {
    const u = user && typeof user === 'object' ? user : {};
    cacheUser(u);
    const userId = isUuid(u.id) ? String(u.id).trim() : '';
    const handle = u.username ? String(u.username).trim() : '';
    const authorName = String(u.name || handle || '').trim();
    const avatar = extractAvatar(u);

    const authorTarget = userId
      ? { keyword: handle ? `@${handle}` : authorName, filters: { scope: 'user', userId, username: handle } }
      : (handle || authorName
        ? { keyword: handle ? `@${handle}` : authorName, filters: { scope: 'user', username: handle || authorName } }
        : null);

    const author = authorName
      ? {
          name: authorName,
          ...(handle ? { handle } : {}),
          ...(avatar ? { avatar } : {}),
          ...(authorTarget ? { search: authorTarget } : {}),
        }
      : undefined;

    const isSubscribed = typeof u.following === 'boolean' ? u.following : undefined;
    return { userId, handle, authorName, author, authorSearch: authorTarget, isSubscribed };
  }

  function buildTagItems(rawTags) {
    if (!Array.isArray(rawTags)) return [];
    return rawTags
      .map((x) => {
        const tagId = String((x && (x.id || x.name)) || '').trim();
        if (!tagId) return null;
        return { name: tagId, keyword: `#${tagId}`, filters: { scope: 'tag', tag: tagId } };
      })
      .filter(Boolean);
  }

  function buildPageMeta(data, page, fallbackLimit, rawLen) {
    const count = data && Number.isSafeInteger(data.count) && data.count >= 0 ? data.count : null;
    const limit = data && Number.isSafeInteger(data.limit) && data.limit > 0 ? data.limit : fallbackLimit;
    if (count !== null) {
      const totalPages = count > 0 ? Math.ceil(count / limit) : 0;
      const hasNext = rawLen > 0 && page * limit < count;
      return { page, totalPages, hasNext };
    }
    return { page, hasNext: rawLen >= fallbackLimit };
  }

  function toVideoItem(v, isDetail, siteBase) {
    if (!v || typeof v !== 'object') return null;
    const rawId = String(v.id == null ? '' : v.id).trim();
    if (!WORK_ID_PART_RE.test(rawId)) return null;
    const title = String(v.title || '').trim();
    if (!title) return null;

    const f = v.file && typeof v.file === 'object' ? v.file : {};
    const hasFile = Boolean(f.id);
    const embedUrl = v.embedUrl && String(v.embedUrl).trim() ? String(v.embedUrl).trim() : '';
    const isExternal = Boolean(embedUrl);
    const isPrivateLocked = Boolean(v.private) && !hasFile && !isExternal;

    const cover = buildVideoCover(v);
    const authorInfo = buildAuthorFields(v.user);
    workMetaCache.set(`video:${rawId}`, {
      userId: authorInfo.userId,
      username: authorInfo.handle,
      embedUrl,
    });

    const tags = buildTagItems(v.tags);
    const desc = String(v.body || '').trim();
    const duration = formatDuration(f.duration);
    const uploaded = v.createdAt ? String(v.createdAt) : '';
    const views = Number.isFinite(Number(v.numViews)) && Number(v.numViews) >= 0
      ? Math.floor(Number(v.numViews))
      : undefined;
    const likesNum = Number.isFinite(Number(v.numLikes)) && Number(v.numLikes) >= 0
      ? Math.floor(Number(v.numLikes))
      : undefined;
    const commentsCount = Number.isFinite(Number(v.numComments)) && Number(v.numComments) >= 0
      ? Math.floor(Number(v.numComments))
      : undefined;
    const stats = {};
    if (views !== undefined) stats.views = views;
    if (likesNum !== undefined) stats.likes = likesNum;
    if (commentsCount !== undefined) stats.comments = commentsCount;

    const item = {
      id: rawId,
      title,
      subtitle: authorInfo.authorName,
      authors: authorInfo.authorName ? [authorInfo.authorName] : [],
      coverAspect: 16 / 9,
      mediaType: 'video',
      detailLayout: 'standard',
    };
    if (cover) item.cover = cover;
    if (duration) item.duration = duration;
    if (authorInfo.author) item.author = authorInfo.author;
    if (uploaded) item.uploaded = uploaded;
    if (views !== undefined) item.views = views;
    if (likesNum !== undefined) item.likes = String(likesNum);
    if (Object.keys(stats).length) item.stats = stats;
    if (typeof v.liked === 'boolean') {
      item.isLiked = v.liked;
      item.isFavorited = v.liked;
    }
    if (typeof authorInfo.isSubscribed === 'boolean') {
      item.isSubscribed = authorInfo.isSubscribed;
    }
    if (isPrivateLocked) {
      item.locked = true;
      item.badge = '私密';
    } else if (isExternal) {
      item.badge = '外链';
    }

    if (isDetail) {
      item.url = `${siteBase || BASE_MAIN}/video/${rawId}/${v.slug || ''}`;
      item.description = desc;
      item.tags = tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [];
      item.authorSearch = authorInfo.authorSearch;
      item.chapters = null;
      item.singleChapterId = rawId;
    } else if (tags.length) {
      item.tags = tags.map((t) => t.name);
    }
    return item;
  }

  function clampAspect(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 4 / 3;
    if (n < 0.25) return 0.25;
    if (n > 4.5) return 4.5;
    return n;
  }

  function toImageItem(img, isDetail, siteBase) {
    if (!img || typeof img !== 'object') return null;
    const rawId = String(img.id == null ? '' : img.id).trim();
    if (!WORK_ID_PART_RE.test(rawId)) return null;
    const title = String(img.title || '').trim();
    if (!title) return null;

    const th = img.thumbnail && typeof img.thumbnail === 'object' ? img.thumbnail : null;
    const files = Array.isArray(img.files) ? img.files : [];
    const firstFile = files.length && files[0] && typeof files[0] === 'object' ? files[0] : null;

    let cover = '';
    let aspect = 4 / 3;
    if (th && th.id && th.name) {
      const u = safeHttpsUrl(
        `${IMG_BASE}/image/thumbnail/${encodeURIComponent(String(th.id))}/${encodeURIComponent(String(th.name))}`,
        BASE_MAIN
      );
      if (u) cover = u.href;
      if (Number(th.width) > 0 && Number(th.height) > 0) {
        aspect = clampAspect(Number(th.width) / Number(th.height));
      }
    } else if (firstFile && firstFile.id && firstFile.name) {
      const u = safeHttpsUrl(
        `${IMG_BASE}/image/thumbnail/${encodeURIComponent(String(firstFile.id))}/${encodeURIComponent(String(firstFile.name))}`,
        BASE_MAIN
      );
      if (u) cover = u.href;
      if (Number(firstFile.width) > 0 && Number(firstFile.height) > 0) {
        aspect = clampAspect(Number(firstFile.width) / Number(firstFile.height));
      }
    }

    const authorInfo = buildAuthorFields(img.user);
    workMetaCache.set(`image:${rawId}`, {
      userId: authorInfo.userId,
      username: authorInfo.handle,
    });

    const pagesRaw = Number(img.numImages);
    const pages = Number.isFinite(pagesRaw) && pagesRaw > 0
      ? Math.floor(pagesRaw)
      : (files.length > 0 ? files.length : undefined);
    const tags = buildTagItems(img.tags);
    const desc = String(img.body || '').trim();
    const uploaded = img.createdAt ? String(img.createdAt) : '';
    const views = Number.isFinite(Number(img.numViews)) && Number(img.numViews) >= 0
      ? Math.floor(Number(img.numViews))
      : undefined;
    const likesNum = Number.isFinite(Number(img.numLikes)) && Number(img.numLikes) >= 0
      ? Math.floor(Number(img.numLikes))
      : undefined;
    const commentsCount = Number.isFinite(Number(img.numComments)) && Number(img.numComments) >= 0
      ? Math.floor(Number(img.numComments))
      : undefined;
    const stats = {};
    if (views !== undefined) stats.views = views;
    if (likesNum !== undefined) stats.likes = likesNum;
    if (commentsCount !== undefined) stats.comments = commentsCount;

    const fullId = `image:${rawId}`;
    const item = {
      id: fullId,
      title,
      subtitle: authorInfo.authorName,
      authors: authorInfo.authorName ? [authorInfo.authorName] : [],
      coverAspect: aspect,
      mediaType: 'comic',
      detailLayout: 'gallery',
      badge: pages ? `图集 ${pages}P` : '图集',
    };
    if (cover) item.cover = cover;
    if (pages !== undefined) item.pages = pages;
    if (authorInfo.author) item.author = authorInfo.author;
    if (uploaded) item.uploaded = uploaded;
    if (views !== undefined) item.views = views;
    if (likesNum !== undefined) item.likes = String(likesNum);
    if (Object.keys(stats).length) item.stats = stats;
    if (typeof img.liked === 'boolean') {
      item.isLiked = img.liked;
      item.isFavorited = img.liked;
    }
    if (typeof authorInfo.isSubscribed === 'boolean') {
      item.isSubscribed = authorInfo.isSubscribed;
    }

    if (isDetail) {
      item.url = `${siteBase || BASE_MAIN}/image/${rawId}/${img.slug || ''}`;
      item.description = desc;
      item.tags = tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [];
      item.authorSearch = authorInfo.authorSearch;
      item.chapters = null;
      item.singleChapterId = fullId;
    } else if (tags.length) {
      item.tags = tags.map((t) => t.name);
    }
    return item;
  }

  function stripUserPrefix(raw) {
    return String(raw || '').trim().replace(/^(?:@|user:)/i, '').trim();
  }

  function stripTagPrefix(raw) {
    return String(raw || '').trim().replace(/^(?:#|tag:)/i, '').trim();
  }

  async function resolveUser(ctx, opts = {}) {
    if (isUuid(opts.userId)) {
      return {
        exact: { id: String(opts.userId).trim(), username: String(opts.username || '').trim(), name: '' },
        candidates: [{ id: String(opts.userId).trim(), username: String(opts.username || '').trim(), name: '' }],
      };
    }

    const candidate = stripUserPrefix(opts.username || opts.query || '');
    if (!candidate) return { exact: null, candidates: [] };
    const lower = candidate.toLowerCase();

    const cached = userHandleToId.get(lower);
    if (cached && isUuid(cached.id)) {
      return { exact: cached, candidates: [cached] };
    }

    if (USER_SLUG_RE.test(candidate)) {
      try {
        const profile = await apiRequest(ctx, 'GET', `/profile/${encodeURIComponent(candidate)}`, { auth: 'optional' });
        const u = profile && profile.user;
        if (u && isUuid(u.id)) {
          cacheUser(u);
          const resolved = {
            id: String(u.id).trim(),
            username: String(u.username || candidate).trim(),
            name: String(u.name || '').trim(),
          };
          return { exact: resolved, candidates: [resolved] };
        }
      } catch (err) {
        if (err && (err.code === 'CONFIRM_REQUIRED' || err.code === 'NETWORK' || err.code === 'TIMEOUT')) {
          throw err;
        }
      }
    }

    const data = await apiRequest(ctx, 'GET', '/search', {
      params: { type: 'users', query: candidate.slice(0, 100), page: 0, limit: 10 },
      auth: 'optional',
    });
    const rows = Array.isArray(data && data.results) ? data.results : [];
    const candidates = [];
    let exact = null;
    for (const u of rows) {
      if (!u || !isUuid(u.id)) continue;
      cacheUser(u);
      const entry = {
        id: String(u.id).trim(),
        username: String(u.username || '').trim(),
        name: String(u.name || '').trim(),
      };
      candidates.push(entry);
      if (!exact && (entry.username.toLowerCase() === lower || entry.name.toLowerCase() === lower)) {
        exact = entry;
      }
    }
    return { exact, candidates };
  }

  function mapResults(rows, mapper, siteBase) {
    const items = [];
    for (const row of rows) {
      try {
        const mapped = mapper(row, false, siteBase);
        if (mapped) items.push(mapped);
      } catch (_) {}
    }
    return items;
  }

  async function fetchUserWorks(ctx, userId, opts = {}) {
    const site = resolveSite(ctx);
    const page = Math.max(1, Math.floor(Number(opts.page) || 1));
    const sort = ALLOWED_SORTS.has(String(opts.sort || '')) ? String(opts.sort) : 'date';
    const rating = resolveDefaultRating(ctx, opts.rating);
    const date = ALLOWED_DATES.has(String(opts.date || '')) ? String(opts.date) : '';
    const limit = opts.limit && opts.limit > 0 ? opts.limit : PAGE_SIZE;
    const mediaKind = opts.mediaKind || 'auto';

    const params = { user: userId, sort, page: page - 1, limit };
    if (rating !== 'all') params.rating = rating;
    if (date) params.date = date;

    if (mediaKind === 'images') {
      const data = await apiRequest(ctx, 'GET', '/images', { params, auth: 'optional' });
      const rows = Array.isArray(data && data.results) ? data.results : [];
      return {
        items: mapResults(rows, toImageItem, site.base),
        ...buildPageMeta(data, page, limit, rows.length),
        _kind: 'images',
      };
    }

    const vData = await apiRequest(ctx, 'GET', '/videos', { params, auth: 'optional' });
    const vRows = Array.isArray(vData && vData.results) ? vData.results : [];
    const vItems = mapResults(vRows, toVideoItem, site.base);
    if (vItems.length === 0 && mediaKind === 'auto' && page === 1) {
      const iData = await apiRequest(ctx, 'GET', '/images', { params, auth: 'optional' });
      const iRows = Array.isArray(iData && iData.results) ? iData.results : [];
      const iItems = mapResults(iRows, toImageItem, site.base);
      if (iItems.length > 0) {
        return {
          items: iItems,
          ...buildPageMeta(iData, page, limit, iRows.length),
          _kind: 'images',
        };
      }
    }
    return {
      items: vItems,
      ...buildPageMeta(vData, page, limit, vRows.length),
      _kind: 'videos',
    };
  }

  function stripInternalMeta(pageRes) {
    const out = {
      items: pageRes.items,
      page: pageRes.page,
      hasNext: pageRes.hasNext,
    };
    if (pageRes.totalPages !== undefined) out.totalPages = pageRes.totalPages;
    return out;
  }

  async function fetchMediaList(ctx, v, site) {
    const rawUrl = String((v && v.fileUrl) || '').trim();
    if (!rawUrl) return [];
    const u = Jmlis.url.parse(rawUrl, API_PRIMARY);
    if (!u || u.protocol !== 'https:') {
      throw Jmlis.error('PARSE', 'Iwara 返回的数据无效');
    }
    const expires = u.searchParams.get('expires') || '';
    const segs = u.pathname.split('/').filter(Boolean);
    const segment = segs.length ? segs[segs.length - 1] : '';
    const version = sha1Hex(`${segment}_${expires}_${VERSION_SALT}`);
    // Never attach Authorization Bearer token to file CDN requests
    const res = await ctx.http.get(u.href, {
      headers: {
        'X-Version': version,
        Referer: `${site.base}/`,
      },
      timeout: 30000,
    });
    ctx.http.ensureOk(res);
    const data = parseJsonSafe(res.body);
    if (Array.isArray(data)) return data;
    throw Jmlis.error('PARSE', 'Iwara 返回的数据无效');
  }

  function buildNavDomains(urlObj) {
    const host = String(urlObj.hostname || '').toLowerCase();
    const parts = host.split('.').filter(Boolean);
    if (parts.length >= 3 && parts[0] === 'www') {
      return [parts.slice(1).join('.')];
    }
    return [host];
  }

  function isVideoGalleryFile(f) {
    if (!f || typeof f !== 'object') return false;
    const type = String(f.type || '').toLowerCase();
    const mime = String(f.mime || '').toLowerCase();
    const name = String(f.name || '');
    return type === 'video' || mime.startsWith('video/') || VIDEO_EXT_RE.test(name);
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'iwara',
    name: 'Iwara',
    version: '2.0.0',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['video', 'comic'],
    category: 'anime',
    language: 'multi',
    color: '#f06b8d',
    description: 'Iwara 动画视频与图集，支持作者主页、用户与标签搜索、关注、收藏播放列表、点赞与多清晰度播放',
    homepage: `${BASE_MAIN}/`,
    domains: ['iwara.tv'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: `${BASE_MAIN}/` },
    account: {
      type: 'password',
      fields: ['username', 'password'],
    },
    settings: [
      {
        key: 'site',
        type: 'select',
        label: '内容站点',
        default: 'main',
        options: [
          { value: 'main', label: '主站 (iwara.tv)' },
          { value: 'ai', label: 'AI 站 (iwara.ai)' },
        ],
      },
      {
        key: 'rating',
        type: 'select',
        label: '默认分级',
        default: 'all',
        options: RATING_OPTIONS,
      },
      {
        key: 'apiHost',
        type: 'select',
        label: 'API 线路',
        default: 'api',
        options: [
          { value: 'api', label: '主线路 (api.iwara.tv)' },
          { value: 'apiq', label: '备用线路 (apiq.iwara.tv)' },
        ],
      },
    ],
    linkPatterns: [
      'iwara\\.(?:tv|ai)/videos?/([A-Za-z0-9_-]{4,32})',
      'iwara\\.(?:tv|ai)/(image/[A-Za-z0-9_-]{4,32})',
    ],
    idPattern: '^(?:(?:video|image)[:/])?[A-Za-z0-9_-]{4,32}$',
    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'popular',
        label: '视频',
        mediaType: 'video',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'sort', label: '排序', default: 'views', options: SORT_OPTIONS },
          { key: 'rating', label: '分级', default: '@setting', options: FEED_RATING_OPTIONS },
          { key: 'date', label: '时间', default: '', options: DATE_OPTIONS },
        ],
      },
      {
        key: 'images',
        label: '图集',
        mediaType: 'comic',
        layout: 'grid',
        pagination: 'paged',
        detailLayout: 'gallery',
        options: [
          { key: 'sort', label: '排序', default: 'views', options: SORT_OPTIONS },
          { key: 'rating', label: '分级', default: '@setting', options: FEED_RATING_OPTIONS },
          { key: 'date', label: '时间', default: '', options: DATE_OPTIONS },
        ],
      },
      {
        key: 'subscribed',
        label: '关注',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'content', label: '类型', default: 'videos', options: SUB_CONTENT_OPTIONS },
          { key: 'rating', label: '分级', default: '@setting', options: FEED_RATING_OPTIONS },
        ],
      },
    ],
    searchHint: '搜索视频、作者（支持 @用户名）或标签（支持 #标签）',
    searchFilters: [
      { key: 'scope', label: '范围', default: 'auto', options: SEARCH_SCOPE_OPTIONS },
      { key: 'sort', label: '排序', default: 'views', options: SORT_OPTIONS },
      { key: 'rating', label: '分级', default: '@setting', options: FEED_RATING_OPTIONS },
      { key: 'date', label: '时间', default: '', options: DATE_OPTIONS },
    ],

    async feed(key, req = {}) {
      const site = resolveSite(this);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const opts = req.options || {};
      const sort = ALLOWED_SORTS.has(String(opts.sort || '')) ? String(opts.sort) : 'views';
      const rating = resolveDefaultRating(this, opts.rating);
      const date = ALLOWED_DATES.has(String(opts.date || '')) ? String(opts.date) : '';

      if (key === 'popular') {
        const params = { sort, page: page - 1, limit: PAGE_SIZE };
        if (rating !== 'all') params.rating = rating;
        if (date) params.date = date;
        const data = await apiRequest(this, 'GET', '/videos', { params, auth: 'optional' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        return {
          items: mapResults(rows, toVideoItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      if (key === 'images') {
        const params = { sort, page: page - 1, limit: PAGE_SIZE };
        if (rating !== 'all') params.rating = rating;
        if (date) params.date = date;
        const data = await apiRequest(this, 'GET', '/images', { params, auth: 'optional' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        return {
          items: mapResults(rows, toImageItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      if (key === 'subscribed') {
        const content = String(opts.content || 'videos').trim().toLowerCase() === 'images' ? 'images' : 'videos';
        const params = { subscribed: true, sort: 'date', page: page - 1, limit: PAGE_SIZE };
        if (rating !== 'all') params.rating = rating;
        const path = content === 'images' ? '/images' : '/videos';
        const mapper = content === 'images' ? toImageItem : toVideoItem;
        const data = await apiRequest(this, 'GET', path, { params, auth: 'required' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        return {
          items: mapResults(rows, mapper, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      throw Jmlis.error('CONFIG', '未知列表入口');
    },

    async search(req = {}) {
      const site = resolveSite(this);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const filters = req.filters || {};
      const rawKw = String(req.keyword || '').trim();
      const reqMediaType = String(req.mediaType || '').trim().toLowerCase();
      const sort = ALLOWED_SORTS.has(String(filters.sort || '')) ? String(filters.sort) : 'views';
      const rating = resolveDefaultRating(this, filters.rating);
      const date = ALLOWED_DATES.has(String(filters.date || '')) ? String(filters.date) : '';

      let scope = 'auto';
      if (isUuid(filters.userId) || String(filters.scope || '') === 'user' || /^(?:@|user:)/i.test(rawKw)) {
        scope = 'user';
      } else if (String(filters.tag || '').trim() || String(filters.scope || '') === 'tag' || /^(?:#|tag:)/i.test(rawKw)) {
        scope = 'tag';
      } else if (reqMediaType === 'comic' || String(filters.scope || '') === 'images') {
        scope = 'images';
      } else if (String(filters.scope || '') === 'videos') {
        scope = 'videos';
      } else if (ALLOWED_SCOPES.has(String(filters.scope || ''))) {
        scope = String(filters.scope);
      }

      if (scope === 'user') {
        const userQuery = stripUserPrefix(filters.username || rawKw);
        const cacheKey = `user|${site.siteKey}|${userQuery.toLowerCase()}|${sort}|${rating}|${date}|${reqMediaType}`;
        if (page > 1 && !isUuid(filters.userId)) {
          const cachedTarget = autoUserFallbackCache.get(cacheKey);
          if (cachedTarget && isUuid(cachedTarget.userId)) {
            return stripInternalMeta(await fetchUserWorks(this, cachedTarget.userId, {
              page,
              sort,
              rating,
              date,
              mediaKind: reqMediaType === 'comic' ? 'images' : cachedTarget.kind,
            }));
          }
        }

        const resolved = await resolveUser(this, {
          userId: filters.userId,
          username: filters.username,
          query: rawKw,
        });
        const preferredKind = reqMediaType === 'comic' ? 'images' : 'auto';
        if (resolved.exact) {
          const res = await fetchUserWorks(this, resolved.exact.id, {
            page,
            sort,
            rating,
            date,
            mediaKind: preferredKind,
          });
          if (page === 1 && !isUuid(filters.userId) && userQuery) {
            autoUserFallbackCache.set(cacheKey, { userId: resolved.exact.id, kind: res._kind || 'videos' });
          }
          return stripInternalMeta(res);
        }

        if (resolved.candidates.length === 0) {
          return { items: [], page, hasNext: false };
        }

        const toTry = page === 1 ? resolved.candidates.slice(0, 3) : resolved.candidates.slice(0, 1);
        for (const cand of toTry) {
          const res = await fetchUserWorks(this, cand.id, {
            page,
            sort,
            rating,
            date,
            mediaKind: preferredKind,
          });
          if (res.items.length > 0) {
            if (page === 1 && userQuery) {
              autoUserFallbackCache.set(cacheKey, { userId: cand.id, kind: res._kind || 'videos' });
            }
            return stripInternalMeta(res);
          }
        }
        return { items: [], page, hasNext: false };
      }

      if (scope === 'tag') {
        const tagSlug = stripTagPrefix(filters.tag || rawKw);
        if (!tagSlug) return { items: [], page, hasNext: false };
        const params = { tags: tagSlug, sort, page: page - 1, limit: PAGE_SIZE };
        if (rating !== 'all') params.rating = rating;
        if (date) params.date = date;
        const isImg = reqMediaType === 'comic';
        const data = await apiRequest(this, 'GET', isImg ? '/images' : '/videos', { params, auth: 'optional' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        return {
          items: mapResults(rows, isImg ? toImageItem : toVideoItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      if (!rawKw) return { items: [], page: 1, hasNext: false };

      if (scope === 'images') {
        const params = { type: 'images', query: rawKw.slice(0, 100), page: page - 1, limit: PAGE_SIZE };
        if (sort && ALLOWED_SORTS.has(sort)) params.sort = sort;
        const data = await apiRequest(this, 'GET', '/search', { params, auth: 'optional' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        return {
          items: mapResults(rows, toImageItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      if (scope === 'videos') {
        const params = { type: 'videos', query: rawKw.slice(0, 100), page: page - 1, limit: PAGE_SIZE };
        if (sort && ALLOWED_SORTS.has(sort)) params.sort = sort;
        const data = await apiRequest(this, 'GET', '/search', { params, auth: 'optional' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        return {
          items: mapResults(rows, toVideoItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      // scope === 'auto'
      const autoKey = `${site.siteKey}|${rawKw.toLowerCase()}|${sort}|${rating}|${date}`;
      if (page > 1) {
        const cachedFallback = autoUserFallbackCache.get(autoKey);
        if (cachedFallback && isUuid(cachedFallback.userId)) {
          return stripInternalMeta(await fetchUserWorks(this, cachedFallback.userId, {
            page,
            sort,
            rating,
            date,
            mediaKind: cachedFallback.kind,
          }));
        }
        const params = { type: 'videos', query: rawKw.slice(0, 100), page: page - 1, limit: PAGE_SIZE };
        if (sort && ALLOWED_SORTS.has(sort)) params.sort = sort;
        const data = await apiRequest(this, 'GET', '/search', { params, auth: 'optional' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        return {
          items: mapResults(rows, toVideoItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      const searchParams = { type: 'videos', query: rawKw.slice(0, 100), page: 0, limit: PAGE_SIZE };
      if (sort && ALLOWED_SORTS.has(sort)) searchParams.sort = sort;

      const [videoSearchData, userLookup] = await Promise.all([
        apiRequest(this, 'GET', '/search', { params: searchParams, auth: 'optional' }),
        resolveUser(this, { query: rawKw }).catch(() => ({ exact: null, candidates: [] })),
      ]);

      const vRows = Array.isArray(videoSearchData && videoSearchData.results) ? videoSearchData.results : [];
      const vItems = mapResults(vRows, toVideoItem, site.base);
      const vMeta = buildPageMeta(videoSearchData, page, PAGE_SIZE, vRows.length);

      if (vItems.length === 0) {
        const fallbackCandidates = userLookup.exact
          ? [userLookup.exact]
          : userLookup.candidates.slice(0, 3);
        for (const cand of fallbackCandidates) {
          try {
            const works = await fetchUserWorks(this, cand.id, {
              page: 1,
              sort,
              rating,
              date,
              mediaKind: 'auto',
            });
            if (works.items.length > 0) {
              autoUserFallbackCache.set(autoKey, { userId: cand.id, kind: works._kind || 'videos' });
              return stripInternalMeta(works);
            }
          } catch (_) {}
        }
        return { items: [], page, hasNext: false };
      }

      if (userLookup.exact) {
        try {
          const creatorWorks = await fetchUserWorks(this, userLookup.exact.id, {
            page: 1,
            sort,
            rating,
            date,
            limit: 10,
            mediaKind: 'videos',
          });
          if (creatorWorks.items.length > 0) {
            const seen = new Set();
            const merged = [];
            for (const it of [...creatorWorks.items, ...vItems]) {
              if (!it || seen.has(it.id)) continue;
              seen.add(it.id);
              merged.push(it);
            }
            return {
              items: merged,
              ...vMeta,
            };
          }
        } catch (_) {}
      }

      return {
        items: vItems,
        ...vMeta,
      };
    },

    async searchSuggestions(keyword) {
      const q = String(keyword || '').trim();
      if (!q) return [];
      const cleanUserQ = stripUserPrefix(q);
      const cleanTagQ = stripTagPrefix(q);

      const [userRes, tagRes] = await Promise.all([
        cleanUserQ
          ? apiRequest(this, 'GET', '/autocomplete/users', {
            params: { query: cleanUserQ.slice(0, 64) },
            auth: 'optional',
          }).catch(() => null)
          : Promise.resolve(null),
        cleanTagQ
          ? apiRequest(this, 'GET', '/tags', {
            params: { filter: cleanTagQ.slice(0, 64), page: 0, limit: 8 },
            auth: 'optional',
          }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const out = [];
      const seen = new Set();
      const users = Array.isArray(userRes)
        ? userRes
        : (Array.isArray(userRes && userRes.results) ? userRes.results : []);
      for (const u of users) {
        if (out.length >= 6) break;
        if (!u || typeof u !== 'object') continue;
        cacheUser(u);
        const handle = String(u.username || '').trim();
        const name = String(u.name || handle).trim();
        if (!handle) continue;
        const kw = `@${handle}`;
        if (seen.has(kw.toLowerCase())) continue;
        seen.add(kw.toLowerCase());
        out.push({ keyword: kw, label: name && name !== handle ? `${name} (@${handle})` : kw });
      }

      const tags = Array.isArray(tagRes)
        ? tagRes
        : (Array.isArray(tagRes && tagRes.results) ? tagRes.results : []);
      for (const t of tags) {
        if (out.length >= 12) break;
        const tagId = String((t && (t.id || t.name)) || (typeof t === 'string' ? t : '')).trim();
        if (!tagId) continue;
        const kw = `#${tagId}`;
        if (seen.has(kw.toLowerCase())) continue;
        seen.add(kw.toLowerCase());
        out.push({ keyword: kw, label: kw });
      }

      return out.slice(0, 12);
    },

    async detail(value) {
      const site = resolveSite(this);
      const parsed = parseWorkId(value);
      if (parsed.kind === 'image') {
        const img = await apiRequest(this, 'GET', `/image/${encodeURIComponent(parsed.id)}`, { auth: 'optional' });
        const item = toImageItem(img, true, site.base);
        if (!item) throw Jmlis.error('NOT_FOUND', '图集不存在');
        return item;
      }
      const v = await apiRequest(this, 'GET', `/video/${encodeURIComponent(parsed.id)}`, { auth: 'optional' });
      const item = toVideoItem(v, true, site.base);
      if (!item) throw Jmlis.error('NOT_FOUND', '视频不存在');
      return item;
    },

    async related(value) {
      const site = resolveSite(this);
      const parsed = parseWorkId(value);
      const path = parsed.kind === 'image'
        ? `/image/${encodeURIComponent(parsed.id)}/related`
        : `/video/${encodeURIComponent(parsed.id)}/related`;
      const mapper = parsed.kind === 'image' ? toImageItem : toVideoItem;
      const selfId = parsed.kind === 'image' ? `image:${parsed.id}` : parsed.id;
      try {
        const data = await apiRequest(this, 'GET', path, { auth: 'optional' });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        const items = mapResults(rows, mapper, site.base).filter((it) => it.id !== selfId);
        return { items, page: 1, hasNext: false };
      } catch (_) {
        return { items: [], page: 1, hasNext: false };
      }
    },

    async comments(value, req = {}) {
      const parsed = parseWorkId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const parentId = req.parentId == null || String(req.parentId).trim() === '' ? null : String(req.parentId).trim();
      if (parentId && !/^[a-zA-Z0-9_-]{1,64}$/.test(parentId)) {
        throw Jmlis.error('CONFIG', '评论数据无效');
      }
      const params = { page: page - 1 };
      if (parentId) params.parent = parentId;
      const path = parsed.kind === 'image'
        ? `/image/${encodeURIComponent(parsed.id)}/comments`
        : `/video/${encodeURIComponent(parsed.id)}/comments`;
      const data = await apiRequest(this, 'GET', path, { params, auth: 'optional' });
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
        const ownerId = row && (parsed.kind === 'image' ? row.imageId : row.videoId);
        if (
          !/^[a-zA-Z0-9_-]{1,64}$/.test(cid) ||
          typeof (row && row.body) !== 'string' ||
          (ownerId != null && String(ownerId) !== parsed.id) ||
          parent !== parentId
        ) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        if (seen.has(cid)) continue;
        seen.add(cid);
        const body = normalizeCommentText(row.body);
        if (!body) continue;
        const replyCount = Math.max(0, Math.floor(Number(row.numReplies) || 0));
        const avatar = extractAvatar(row.user);
        const author = {
          name: String((row.user && (row.user.name || row.user.username)) || ''),
        };
        if (avatar) author.avatar = avatar;
        const likesVal = Math.max(0, Math.floor(Number(row.numLikes != null ? row.numLikes : row.likes) || 0));
        const entry = {
          id: cid,
          author,
          body,
          date: String(row.createdAt || ''),
          likes: likesVal,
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

    async chapter(workId, chapterId) {
      const site = resolveSite(this);
      const parsed = parseWorkId(chapterId || workId);
      if (parsed.kind !== 'image') {
        throw Jmlis.error('UNSUPPORTED', '此作品不是图集');
      }
      const img = await apiRequest(this, 'GET', `/image/${encodeURIComponent(parsed.id)}`, { auth: 'optional' });
      const files = Array.isArray(img && img.files) ? img.files : [];
      const pages = [];
      for (const f of files) {
        if (!f || !f.id || !f.name) continue;
        const segment = isVideoGalleryFile(f) ? 'thumbnail' : 'original';
        const u = safeHttpsUrl(
          `${IMG_BASE}/image/${segment}/${encodeURIComponent(String(f.id))}/${encodeURIComponent(String(f.name))}`,
          BASE_MAIN
        );
        if (!u) continue;
        const pageEntry = {
          url: u.href,
          headers: { Referer: `${site.base}/` },
        };
        if (Number.isFinite(Number(f.width)) && Number(f.width) > 0) pageEntry.width = Math.floor(Number(f.width));
        if (Number.isFinite(Number(f.height)) && Number(f.height) > 0) pageEntry.height = Math.floor(Number(f.height));
        pages.push(pageEntry);
      }
      if (!pages.length) {
        throw Jmlis.error('NOT_FOUND', '此图集暂无可用图片');
      }
      return { pages };
    },

    async videos(value) {
      const site = resolveSite(this);
      const parsed = parseWorkId(value);
      if (parsed.kind !== 'video') {
        throw Jmlis.error('UNSUPPORTED', '此作品不是视频');
      }
      const v = await apiRequest(this, 'GET', `/video/${encodeURIComponent(parsed.id)}`, { auth: 'optional' });
      if (v && v.embedUrl && String(v.embedUrl).trim()) {
        throw Jmlis.error('UNSUPPORTED', '此视频为外链嵌入视频，将尝试网页播放');
      }
      if (!v || !v.fileUrl) {
        if (v && v.private) {
          const access = await getAccessToken(this, { required: false });
          if (!access) throw Jmlis.error('LOGIN_REQUIRED', '此视频为私密或好友可见，请登录后观看');
          throw Jmlis.error('BLOCKED', '此视频仅作者好友可见，当前账号无权观看');
        }
        throw Jmlis.error('UNSUPPORTED', '此视频没有可用播放地址');
      }
      const rows = await fetchMediaList(this, v, site);
      const out = [];
      for (const row of rows) {
        const src = (row && row.src && (row.src.view || row.src.download)) || (row && row.url);
        const url = safeHttpsUrl(src, BASE_MAIN);
        if (!url) continue;
        const rawLabel = String((row && (row.name || row.quality)) || '').trim();
        const isSource = /^(?:source|original)$/i.test(rawLabel);
        const isPreview = /^preview$/i.test(rawLabel);
        let rank = 0;
        let quality = '0';
        if (isSource) {
          rank = 9999;
          quality = rawLabel || 'Source';
        } else if (isPreview) {
          rank = 1;
          quality = 'preview';
        } else {
          const qm = rawLabel.match(/\d+/);
          rank = qm ? Number(qm[0]) : 0;
          quality = qm ? qm[0] : (rawLabel || '0');
        }
        const label = rawLabel || (rank > 1 && rank < 9999 ? `${rank}P` : '原站');
        const isHls = /\.m3u8$/i.test(url.pathname);
        out.push({
          _rank: rank,
          _preview: isPreview,
          url: url.href,
          format: isHls ? 'hls' : 'mp4',
          label,
          quality,
          headers: { Referer: `${site.base}/` },
        });
      }
      const nonPreview = out.filter((item) => !item._preview);
      const chosen = nonPreview.length ? nonPreview : out;
      chosen.sort((a, b) => b._rank - a._rank);
      if (!chosen.length) {
        throw Jmlis.error('UNSUPPORTED', '此视频没有可用播放地址');
      }
      return chosen.map((item, idx) => {
        const entry = {
          url: item.url,
          format: item.format,
          label: item.label,
          quality: item.quality,
          headers: item.headers,
        };
        if (idx === 0) entry.preferred = true;
        return entry;
      });
    },

    async webVideo(value) {
      const site = resolveSite(this);
      const parsed = parseWorkId(value);
      if (parsed.kind === 'image') return null;

      let embedRaw = '';
      const cached = workMetaCache.get(`video:${parsed.id}`);
      if (cached && cached.embedUrl) {
        embedRaw = cached.embedUrl;
      } else {
        try {
          const v = await apiRequest(this, 'GET', `/video/${encodeURIComponent(parsed.id)}`, { auth: 'optional' });
          if (v && v.embedUrl) embedRaw = String(v.embedUrl).trim();
        } catch (_) {}
      }

      if (embedRaw) {
        const normalized = /^https?:\/\//i.test(embedRaw) ? embedRaw : `https://${embedRaw}`;
        const u = safeHttpsUrl(normalized, site.base);
        if (u) {
          return {
            url: u.href,
            navigationDomains: buildNavDomains(u),
          };
        }
      }

      return {
        url: `${site.base}/video/${parsed.id}`,
        navigationDomains: [site.siteKey === 'ai' ? 'iwara.ai' : 'iwara.tv'],
      };
    },

    async login(values = {}) {
      const v = values || {};
      const email = String(v.email || v.username || '').trim();
      const password = String(v.password || '');
      if (!email || !password) {
        throw Jmlis.error('LOGIN_REQUIRED', '请输入邮箱/用户名和密码');
      }

      const site = resolveSite(this);
      const apiBase = resolveApiBase(this);
      const res = await this.http.post(`${apiBase}/user/login`, {
        headers: {
          'Content-Type': 'application/json',
          'X-Site': site.host,
          Origin: site.base,
          Referer: `${site.base}/`,
        },
        body: JSON.stringify({ email, password }),
        timeout: 30000,
      });

      if (res.status === 403 && looksLikeCloudflare(res.status, res.headers, res.body)) {
        throw Jmlis.error('CONFIRM_REQUIRED', '需要完成 Cloudflare 验证', { statusCode: 403 });
      }

      const data = parseJsonSafe(res.body);
      const refreshToken = data && typeof data.token === 'string' ? data.token.trim() : '';
      if (res.status < 200 || res.status >= 300 || !refreshToken) {
        const reason = data && data.message ? String(data.message) : `HTTP ${res.status}`;
        throw Jmlis.error('LOGIN_REQUIRED', `Iwara 登录失败：${reason}`, { statusCode: res.status });
      }

      await this.store.set(STORE_REFRESH, refreshToken);
      await this.store.remove(STORE_ACCESS);
      await this.store.flush();

      await getAccessToken(this, { required: true, forceRefresh: true });

      let displayName = email;
      try {
        const me = await apiRequest(this, 'GET', '/user', { auth: 'required' });
        const user = (me && me.user) || me || {};
        const meta = {
          id: isUuid(user.id) ? String(user.id).trim() : '',
          username: String(user.username || '').trim(),
          name: String(user.name || user.username || email).trim(),
        };
        displayName = meta.name || meta.username || email;
        await this.store.set(STORE_META, meta);
        await this.store.flush();
      } catch (_) {}

      return { ok: true, username: displayName };
    },

    async logout() {
      await clearAuthStore(this);
      return { ok: true };
    },

    async checkAccount() {
      const access = await getAccessToken(this, { required: false });
      if (!access) return { loggedIn: false };
      try {
        const me = await apiRequest(this, 'GET', '/user', { auth: 'required' });
        const user = (me && me.user) || me || {};
        const meta = {
          id: isUuid(user.id) ? String(user.id).trim() : '',
          username: String(user.username || '').trim(),
          name: String(user.name || user.username || 'Iwara 用户').trim(),
        };
        await this.store.set(STORE_META, meta);
        await this.store.flush();
        return { loggedIn: true, username: meta.name || meta.username || 'Iwara 用户' };
      } catch (err) {
        if (err && err.code === 'LOGIN_REQUIRED') {
          return { loggedIn: false };
        }
        throw err;
      }
    },

    async favoriteFolders() {
      await getAccessToken(this, { required: true });
      const folders = [
        { id: 'fav_videos', name: '喜欢的视频' },
        { id: 'fav_images', name: '喜欢的图集' },
      ];

      let userId = '';
      try {
        const meta = await this.store.get(STORE_META);
        if (meta && isUuid(meta.id)) {
          userId = String(meta.id).trim();
        } else {
          const me = await apiRequest(this, 'GET', '/user', { auth: 'required' });
          const user = (me && me.user) || me || {};
          if (isUuid(user.id)) {
            userId = String(user.id).trim();
            await this.store.set(STORE_META, {
              id: userId,
              username: String(user.username || '').trim(),
              name: String(user.name || user.username || '').trim(),
            });
            await this.store.flush();
          }
        }
      } catch (_) {}

      if (userId) {
        try {
          const data = await apiRequest(this, 'GET', '/playlists', {
            params: { user: userId, page: 0, limit: 50 },
            auth: 'required',
          });
          const rows = Array.isArray(data && data.results) ? data.results : [];
          for (const p of rows) {
            if (!p || !p.id) continue;
            const pid = String(p.id).trim();
            if (!SAFE_ID_RE.test(pid)) continue;
            const entry = {
              id: `playlist:${pid}`,
              name: String(p.title || '播放列表').trim(),
            };
            const countVal = Number(p.numVideos);
            if (Number.isFinite(countVal) && countVal >= 0) {
              entry.count = Math.floor(countVal);
            }
            folders.push(entry);
          }
        } catch (_) {}
      }

      return folders;
    },

    async favorites(req = {}) {
      const site = resolveSite(this);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const folder = String(req.folder || 'fav_videos').trim() || 'fav_videos';

      if (folder === 'fav_videos') {
        const data = await apiRequest(this, 'GET', '/favorites/videos', {
          params: { page: page - 1, limit: PAGE_SIZE },
          auth: 'required',
        });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        const unwrapped = rows.map((r) => (r && r.video && typeof r.video === 'object' ? r.video : r));
        return {
          items: mapResults(unwrapped, toVideoItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      if (folder === 'fav_images') {
        const data = await apiRequest(this, 'GET', '/favorites/images', {
          params: { page: page - 1, limit: PAGE_SIZE },
          auth: 'required',
        });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        const unwrapped = rows.map((r) => (r && r.image && typeof r.image === 'object' ? r.image : r));
        return {
          items: mapResults(unwrapped, toImageItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      if (folder.startsWith('playlist:')) {
        const playlistId = validSafeId(folder.slice(9), '播放列表编号');
        const data = await apiRequest(this, 'GET', `/playlist/${encodeURIComponent(playlistId)}`, {
          params: { page: page - 1, limit: PAGE_SIZE },
          auth: 'required',
        });
        const rows = Array.isArray(data && data.results) ? data.results : [];
        const unwrapped = rows.map((r) => (r && r.video && typeof r.video === 'object' ? r.video : r));
        return {
          items: mapResults(unwrapped, toVideoItem, site.base),
          ...buildPageMeta(data, page, PAGE_SIZE, rows.length),
        };
      }

      throw Jmlis.error('CONFIG', '未知收藏夹');
    },

    async interaction(workId, req = {}) {
      const parsed = parseWorkId(workId);
      const r = req || {};
      const type = String(r.type || '').trim().toLowerCase();
      const folder = String(r.folder || '').trim();
      const desired = r.value === undefined ? true : Boolean(r.value);
      const method = desired ? 'POST' : 'DELETE';

      if (type === 'like') {
        const path = parsed.kind === 'image'
          ? `/image/${encodeURIComponent(parsed.id)}/like`
          : `/video/${encodeURIComponent(parsed.id)}/like`;
        await apiRequest(this, method, path, { auth: 'required' });
        return { ok: true, liked: desired };
      }

      if (type === 'favorite') {
        if (folder.startsWith('playlist:')) {
          if (parsed.kind !== 'video') {
            throw Jmlis.error('UNSUPPORTED', '图集暂不支持加入播放列表');
          }
          const playlistId = validSafeId(folder.slice(9), '播放列表编号');
          await apiRequest(
            this,
            method,
            `/playlist/${encodeURIComponent(playlistId)}/${encodeURIComponent(parsed.id)}`,
            { auth: 'required' }
          );
          return { ok: true, favorited: desired };
        }
        const path = parsed.kind === 'image'
          ? `/image/${encodeURIComponent(parsed.id)}/like`
          : `/video/${encodeURIComponent(parsed.id)}/like`;
        await apiRequest(this, method, path, { auth: 'required' });
        return { ok: true, favorited: desired, liked: desired };
      }

      if (type === 'subscribe') {
        const cacheKey = `${parsed.kind}:${parsed.id}`;
        let userId = '';
        const cached = workMetaCache.get(cacheKey);
        if (cached && isUuid(cached.userId)) {
          userId = cached.userId;
        } else {
          const detailPath = parsed.kind === 'image'
            ? `/image/${encodeURIComponent(parsed.id)}`
            : `/video/${encodeURIComponent(parsed.id)}`;
          const data = await apiRequest(this, 'GET', detailPath, { auth: 'optional' });
          const u = data && data.user;
          if (u && isUuid(u.id)) {
            cacheUser(u);
            userId = String(u.id).trim();
          }
        }
        if (!isUuid(userId)) {
          throw Jmlis.error('NOT_FOUND', '未找到作者信息');
        }
        await apiRequest(this, method, `/user/${encodeURIComponent(userId)}/followers`, { auth: 'required' });
        return { ok: true, subscribed: desired };
      }

      throw Jmlis.error('UNSUPPORTED', '不支持的互动操作');
    },
  });
})();
