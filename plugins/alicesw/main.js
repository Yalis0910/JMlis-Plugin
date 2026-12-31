(() => {
  const BASE = 'https://www.alicesw.com';
  const API = BASE + '/api/v1';
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const READER_CLIENT = 'web-reader-1';
  const PAGE_SIZE = 20;
  const BOOK_NO_RE = /^\d{1,12}$/;
  const CHAPTER_NO_RE = /^\d{1,12}$/;
  const TICKET_MARGIN_MS = 90000;
  const DEFAULT_TICKET_TTL = 1200;

  const CATEGORY_OPTIONS = [
    { value: '', label: '全部' },
    { value: '17', label: '校园' },
    { value: '18', label: '玄幻' },
    { value: '19', label: '乡村' },
    { value: '20', label: '都市' },
    { value: '21', label: '乱伦' },
    { value: '22', label: '武侠' },
    { value: '23', label: '系统' },
    { value: '24', label: '穿越' },
    { value: '25', label: '科幻' },
    { value: '27', label: '同人' },
    { value: '28', label: '奇幻' },
    { value: '26', label: '明星' },
    { value: '7', label: '百合' },
    { value: '4', label: '重口' },
    { value: '5', label: '反差' },
    { value: '3', label: '纯爱' },
    { value: '10', label: '伪娘' },
    { value: '6', label: '凌辱' },
    { value: '11', label: '媚黑' },
    { value: '12', label: 'NTR' },
    { value: '13', label: '熟女' },
    { value: '16', label: '言情' },
    { value: '15', label: '调教' },
    { value: '30', label: '耽美' },
    { value: '2', label: '堕落' },
    { value: '29', label: '经典' },
    { value: '14', label: '其他' },
  ];
  const CATEGORY_NAMES = {};
  for (const item of CATEGORY_OPTIONS) {
    if (item.value) CATEGORY_NAMES[item.value] = item.label;
  }

  const FEED_SORTS = {
    hot: 'hot',
    latest: 'last_chapter_at',
    newest: 'created_at',
    favorites: 'favorite_count',
    words: 'word_count',
    views: 'view_count',
  };
  const SEARCH_SORTS = ['relevance', 'popular', 'favorites', 'words', 'latest', 'newest'];
  const SEARCH_SORT_API = {
    relevance: 'relevance',
    popular: 'view_count',
    favorites: 'favorites',
    words: 'words',
    latest: 'latest',
    newest: 'newest',
  };
  const SEARCH_SORT_LIST = {
    relevance: 'hot',
    popular: 'view_count',
    favorites: 'favorite_count',
    words: 'word_count',
    latest: 'last_chapter_at',
    newest: 'created_at',
  };

  let cachedTicket = null;
  let ticketPromise = null;
  let clockSkew = 0;

  function collapse(value) {
    return Jmlis.utils.collapseWhitespace(value == null ? '' : String(value));
  }

  function scalar(value) {
    if (Array.isArray(value)) return value.length ? scalar(value[0]) : '';
    if (value === undefined || value === null) return '';
    return String(value);
  }

  function bookNoOf(value) {
    const id = scalar(value).trim();
    if (!BOOK_NO_RE.test(id)) throw Jmlis.error('NOT_FOUND', '作品编号无效');
    return id;
  }

  function chapterNoOf(value) {
    const id = scalar(value).trim();
    if (!CHAPTER_NO_RE.test(id)) throw Jmlis.error('NOT_FOUND', '章节编号无效');
    return id;
  }

  function normalizeCategory(value) {
    const s = scalar(value).trim();
    return /^\d{1,9}$/.test(s) ? s : '';
  }

  function buildQuery(params) {
    if (!params) return '';
    const parts = [];
    for (const key of Object.keys(params)) {
      const value = params[key];
      if (value === undefined || value === null || value === '') continue;
      const list = Array.isArray(value) ? value : [value];
      for (const item of list) {
        if (item === undefined || item === null || item === '') continue;
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(item)));
      }
    }
    return parts.length ? '?' + parts.join('&') : '';
  }

  function parseJson(body) {
    try { return JSON.parse(String(body == null ? '' : body)); } catch (_) { return null; }
  }

  function messageOf(json, fallback) {
    if (!json) return fallback || '';
    if (typeof json === 'string') return json;
    return String(json.error || json.message || json.msg || fallback || '');
  }

  function isOk(res) {
    return Boolean(res) && typeof res.status === 'number' && res.status >= 200 && res.status < 300;
  }

  function apiError(result, fallback) {
    const res = (result && result.res) || {};
    const json = result && result.json;
    const status = Number(res.status) || 0;
    const code = json && json.code;
    const message = messageOf(json, fallback || '请求失败');
    if (status === 404 || code === 404) return Jmlis.error('NOT_FOUND', message || '内容不存在');
    if (status === 401 || code === 401) return Jmlis.error('LOGIN_REQUIRED', message || '需要登录');
    if (status === 403 || code === 403) return Jmlis.error('BLOCKED', message || '访问受限');
    if (status === 429) return Jmlis.error('BLOCKED', '站点请求过于频繁，请稍后再试');
    const err = Jmlis.error('HTTP', message || ('HTTP ' + status));
    if (status) err.statusCode = status;
    return err;
  }

  async function request(ctx, method, path, opts) {
    const options = opts || {};
    const headers = {
      'User-Agent': UA,
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Origin': BASE,
      'Referer': BASE + '/',
    };
    if (options.headers) {
      for (const key of Object.keys(options.headers)) headers[key] = options.headers[key];
    }
    const init = {
      headers,
      timeout: Number(options.timeout) || 20000,
    };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);
    let res;
    try {
      res = await ctx.http[method](API + path + buildQuery(options.params), init);
    } catch (err) {
      if (err && err.code) throw err;
      throw Jmlis.error('NETWORK', (err && err.message) ? String(err.message) : '网络请求失败');
    }
    return { res, json: parseJson(res && res.body) };
  }

  function coverUrl(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    try {
      const u = new URL(s, BASE + '/');
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      const href = String(u.href || '');
      return href.indexOf('http://') === 0 ? 'https://' + href.slice(7) : href;
    } catch (_) {
      return '';
    }
  }

  function authorOf(item) {
    if (!item || typeof item !== 'object') return '';
    if (item.is_imported) {
      return collapse(item.original_author || item.author_name || (item.author && item.author.pen_name) || '');
    }
    return collapse(
      (item.author && item.author.pen_name) ||
      item.author_name ||
      item.original_author ||
      ''
    );
  }

  function stripTags(value) {
    return String(value == null ? '' : value).replace(/<[^>]*>/g, ' ');
  }

  const AUTH_ACCESS_KEY = '__auth_access_token';
  const AUTH_REFRESH_KEY = '__auth_refresh_token';
  const JWT_EXP_MARGIN_MS = 30000;
  let refreshPromise = null;

  function decodeJwtPayload(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length < 2 || !parts[1]) return null;
    try {
      const bytes = base64ToBytes(parts[1]);
      const obj = parseJson(utf8Decode(bytes));
      return obj && typeof obj === 'object' ? obj : null;
    } catch (_) {
      return null;
    }
  }

  function isJwtExpired(token) {
    if (!token) return true;
    const payload = decodeJwtPayload(token);
    if (!payload || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
      return false;
    }
    return Date.now() >= payload.exp * 1000 - JWT_EXP_MARGIN_MS;
  }

  async function clearAuthTokens(ctx) {
    try { await ctx.store.remove(AUTH_ACCESS_KEY); } catch (_) {}
    try { await ctx.store.remove(AUTH_REFRESH_KEY); } catch (_) {}
  }

  async function refreshAccessToken(ctx, refreshToken) {
    if (!refreshToken) return null;
    if (refreshPromise) return refreshPromise;
    const task = (async () => {
      const result = await request(ctx, 'post', '/auth/refresh', {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: { refresh_token: refreshToken },
      });
      if (!isOk(result.res)) {
        const status = Number(result.res && result.res.status) || 0;
        if (status === 401 || status === 403) {
          await clearAuthTokens(ctx);
          return null;
        }
        throw apiError(result, '登录凭证刷新失败');
      }
      const data = result.json && result.json.data ? result.json.data : result.json;
      const nextAccess = data && data.access_token ? String(data.access_token).trim() : '';
      const nextRefresh = data && data.refresh_token ? String(data.refresh_token).trim() : refreshToken;
      if (!nextAccess) {
        await clearAuthTokens(ctx);
        return null;
      }
      await ctx.store.set(AUTH_ACCESS_KEY, nextAccess);
      if (nextRefresh) await ctx.store.set(AUTH_REFRESH_KEY, nextRefresh);
      return nextAccess;
    })();
    refreshPromise = task;
    try {
      return await task;
    } finally {
      if (refreshPromise === task) refreshPromise = null;
    }
  }

  async function readValidAccessToken(ctx, forceRefresh) {
    let access = String((await ctx.store.get(AUTH_ACCESS_KEY)) || '').trim();
    const refresh = String((await ctx.store.get(AUTH_REFRESH_KEY)) || '').trim();
    if ((!forceRefresh && access && !isJwtExpired(access))) {
      return access;
    }
    if (refresh) {
      const refreshed = await refreshAccessToken(ctx, refresh);
      if (refreshed) return refreshed;
    }
    return access && !forceRefresh ? access : '';
  }

  async function authRequest(ctx, method, path, opts, authOpts) {
    const options = opts ? Object.assign({}, opts) : {};
    const allowRetry = Boolean(authOpts && authOpts.retryOn401) && method === 'get';
    let token = await readValidAccessToken(ctx, false);
    if (!token) {
      throw Jmlis.error('LOGIN_REQUIRED', '请先在内置浏览器登录爱丽丝书屋账号');
    }
    const headers = Object.assign({}, options.headers || {}, {
      Authorization: 'Bearer ' + token,
    });
    if (options.body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
    }
    options.headers = headers;
    let result = await request(ctx, method, path, options);
    if (result.res.status === 401 && allowRetry) {
      const refreshed = await readValidAccessToken(ctx, true);
      if (refreshed) {
        options.headers = Object.assign({}, options.headers, {
          Authorization: 'Bearer ' + refreshed,
        });
        result = await request(ctx, method, path, options);
      }
    }
    return result;
  }

  function normalizeBook(item) {
    if (!item || typeof item !== 'object') return null;
    const no = item.book_no == null ? '' : String(item.book_no).trim();
    if (!BOOK_NO_RE.test(no)) return null;
    const rawAuthor = item.book_author != null ? item.book_author : authorOf(item);
    const author = collapse(rawAuthor);
    const tags = [];
    const rawTags = Array.isArray(item.tags) ? item.tags : [];
    for (const raw of rawTags) {
      const name = collapse(typeof raw === 'string' ? raw : (raw && raw.name));
      if (name && tags.indexOf(name) < 0) tags.push(name);
    }
    const categoryId = item.category_id == null ? '' : String(item.category_id);
    const category = collapse((item.category && item.category.name) || CATEGORY_NAMES[categoryId] || '');
    const description = collapse(stripTags(item.synopsis || (item.content && item.content.synopsis) || ''));
    return {
      id: no,
      title: collapse(item.title || item.book_title) || no,
      authors: author ? [author] : [],
      cover: coverUrl(item.cover_url || item.book_cover_url),
      subtitle: category,
      description,
      category,
      tags,
      language: 'zh',
      mediaType: 'novel',
      uploaded: String(item.last_chapter_at || item.updated_at || item.added_at || ''),
      views: Number(item.view_count) || 0,
    };
  }

  function pageResult(data, page, listKey) {
    const list = data && data[listKey];
    if (!Array.isArray(list)) throw Jmlis.error('PARSE', '列表数据无效');
    const items = list.map(normalizeBook).filter(Boolean);
    const totalPages = Number(data && (data.total_pages != null ? data.total_pages : data.totalPages));
    const out = {
      items,
      page,
      hasNext: Number.isFinite(totalPages) && totalPages > 0 ? page < totalPages : false,
    };
    if (Number.isFinite(totalPages) && totalPages > 0) out.totalPages = totalPages;
    return out;
  }

  function fnv1a32(text) {
    let hash = 0x811c9dc5;
    const s = String(text);
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i) & 0xff;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  }

  function hex8(value) {
    let s = (value >>> 0).toString(16);
    while (s.length < 8) s = '0' + s;
    return s;
  }

  function ticketSignature(client, ts, nonce) {
    const first = fnv1a32('nb-rtk-v1:' + client + ':' + ts + ':' + nonce);
    const second = fnv1a32('nb-rtk-v1#:' + nonce + ':' + ts + ':' + client + ':' + (first >>> 0).toString(16));
    return hex8(first) + hex8(second);
  }

  function randomNonce() {
    const bytes = new Uint8Array(8);
    let filled = false;
    try {
      const c = typeof crypto !== 'undefined' ? crypto : null;
      if (c && typeof c.getRandomValues === 'function') {
        c.getRandomValues(bytes);
        filled = true;
      }
    } catch (_) {}
    if (!filled) {
      for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    let out = '';
    for (let i = 0; i < 8; i++) {
      const part = bytes[i].toString(16);
      out += part.length < 2 ? '0' + part : part;
    }
    return out;
  }

  function serverTimeOf(res, json) {
    const candidates = [];
    if (json && typeof json === 'object') {
      candidates.push(json.server_time);
      if (json.data && typeof json.data === 'object') candidates.push(json.data.server_time);
    }
    for (const raw of candidates) {
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
      if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
        const n = Number(raw.trim());
        if (Number.isFinite(n) && n > 0) return Math.floor(n);
      }
    }
    const headers = res && res.headers;
    if (headers && typeof headers === 'object') {
      let date = headers.date || headers.Date;
      if (!date) {
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === 'date') { date = headers[key]; break; }
        }
      }
      if (date) {
        const parsed = Date.parse(String(date));
        if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed / 1000);
      }
    }
    return null;
  }

  async function postTicket(ctx, ts, chapterId) {
    const nonce = randomNonce();
    return request(ctx, 'post', '/reader/ticket', {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Reader-Client': READER_CLIENT,
        'Referer': BASE + '/read/' + (chapterId || ''),
      },
      body: {
        ts,
        nonce,
        sig: ticketSignature(READER_CLIENT, ts, nonce),
      },
      timeout: 20000,
    });
  }

  async function fetchReaderTicket(ctx, chapterId) {
    const now = Date.now();
    if (cachedTicket && cachedTicket.token && now < cachedTicket.expiresAt - TICKET_MARGIN_MS) {
      return cachedTicket.token;
    }
    if (ticketPromise) return ticketPromise;
    const task = (async () => {
      let ts = Math.floor(Date.now() / 1000) + clockSkew;
      let result = await postTicket(ctx, ts, chapterId);
      if (!isOk(result.res)) {
        const serverTime = serverTimeOf(result.res, result.json);
        if (serverTime !== null) {
          const nextSkew = serverTime - Math.floor(Date.now() / 1000);
          if (Math.abs(nextSkew - clockSkew) > 1) {
            clockSkew = nextSkew;
            ts = Math.floor(Date.now() / 1000) + clockSkew;
            result = await postTicket(ctx, ts, chapterId);
          }
        }
      }
      if (!isOk(result.res)) {
        const code = result.json && (result.json.code || result.json.error);
        if (code === 'BOOK_SOURCE_BLOCKED') throw Jmlis.error('BLOCKED', '站点已限制书源访问');
        const message = messageOf(result.json, '阅读凭证获取失败');
        const status = Number(result.res && result.res.status) || 0;
        if (status === 401 || status === 403) throw Jmlis.error('BLOCKED', message || '阅读校验未通过');
        throw apiError(result, '阅读凭证获取失败');
      }
      const body = result.json || {};
      const data = body.data && typeof body.data === 'object' ? body.data : body;
      const token = String((data && data.token) || body.token || '');
      if (!token) throw Jmlis.error('PARSE', '阅读凭证无效');
      const expiresIn = Number(data && data.expires_in != null ? data.expires_in : body.expires_in);
      const ttl = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_TICKET_TTL;
      cachedTicket = { token, expiresAt: Date.now() + ttl * 1000 };
      return token;
    })();
    ticketPromise = task;
    try {
      return await task;
    } finally {
      if (ticketPromise === task) ticketPromise = null;
    }
  }

  function b64Value(codeValue) {
    if (codeValue >= 65 && codeValue <= 90) return codeValue - 65;
    if (codeValue >= 97 && codeValue <= 122) return codeValue - 71;
    if (codeValue >= 48 && codeValue <= 57) return codeValue + 4;
    if (codeValue === 43) return 62;
    if (codeValue === 47) return 63;
    return -1;
  }

  function base64ToBytes(input) {
    let s = String(input == null ? '' : input).replace(/\s+/g, '');
    if (!s) return new Uint8Array(0);
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    const len = s.length;
    let padding = 0;
    if (len >= 1 && s.charCodeAt(len - 1) === 61) padding++;
    if (len >= 2 && s.charCodeAt(len - 2) === 61) padding++;
    const outLen = (3 * len >> 2) - padding;
    const out = new Uint8Array(outLen);
    let pos = 0;
    for (let i = 0; i < len; i += 4) {
      const c0 = s.charCodeAt(i);
      const c1 = i + 1 < len ? s.charCodeAt(i + 1) : 61;
      const c2 = i + 2 < len ? s.charCodeAt(i + 2) : 61;
      const c3 = i + 3 < len ? s.charCodeAt(i + 3) : 61;
      const v0 = b64Value(c0);
      const v1 = b64Value(c1);
      const v2 = c2 === 61 ? 0 : b64Value(c2);
      const v3 = c3 === 61 ? 0 : b64Value(c3);
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) throw new Error('invalid base64');
      const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      if (pos < outLen) out[pos++] = (triple >> 16) & 255;
      if (pos < outLen) out[pos++] = (triple >> 8) & 255;
      if (pos < outLen) out[pos++] = triple & 255;
    }
    return out;
  }

  function utf8Encode(text) {
    const s = String(text == null ? '' : text);
    const bytes = [];
    for (let i = 0; i < s.length; i++) {
      let code = s.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          code = ((code - 0xD800) << 10) + (next - 0xDC00) + 0x10000;
          i++;
        }
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
      } else if (code < 0x10000) {
        bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
      } else {
        bytes.push(
          0xF0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3F),
          0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F)
        );
      }
    }
    return new Uint8Array(bytes);
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      try { return new TextDecoder('utf-8').decode(bytes); } catch (_) {}
    }
    const len = bytes.length;
    const out = [];
    let i = 0;
    while (i < len) {
      const a = bytes[i++];
      if (a < 0x80) {
        out.push(String.fromCharCode(a));
      } else if ((a & 0xE0) === 0xC0 && i < len) {
        out.push(String.fromCharCode(((a & 0x1F) << 6) | (bytes[i++] & 0x3F)));
      } else if ((a & 0xF0) === 0xE0 && i + 1 < len) {
        out.push(String.fromCharCode(((a & 0x0F) << 12) | ((bytes[i] & 0x3F) << 6) | (bytes[i + 1] & 0x3F)));
        i += 2;
      } else if ((a & 0xF8) === 0xF0 && i + 2 < len) {
        let cp = ((a & 0x07) << 18) | ((bytes[i] & 0x3F) << 12) | ((bytes[i + 1] & 0x3F) << 6) | (bytes[i + 2] & 0x3F);
        i += 3;
        cp -= 0x10000;
        out.push(String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF)));
      } else {
        out.push('\uFFFD');
      }
    }
    return out.join('');
  }

  function rc4(keyBytes, data) {
    const state = new Uint8Array(256);
    for (let i = 0; i < 256; i++) state[i] = i;
    const keyLen = keyBytes.length;
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + state[i] + (keyLen ? keyBytes[i % keyLen] : 0)) & 255;
      const tmp = state[i];
      state[i] = state[j];
      state[j] = tmp;
    }
    let i = 0;
    j = 0;
    const nextByte = function () {
      i = (i + 1) & 255;
      j = (j + state[i]) & 255;
      const tmp = state[i];
      state[i] = state[j];
      state[j] = tmp;
      return state[(state[i] + state[j]) & 255];
    };
    for (let n = 0; n < 256; n++) nextByte();
    const out = new Uint8Array(data.length);
    for (let n = 0; n < data.length; n++) out[n] = data[n] ^ nextByte();
    return out;
  }

  function decryptContent(encoded, nonce, token) {
    const data = base64ToBytes(encoded);
    if (!data.length) return '';
    const key = utf8Encode('nb-rs-v1:' + nonce + ':' + token);
    return utf8Decode(rc4(key, data));
  }

  function normalizeNewlines(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  }

  async function extractParagraphs(content) {
    const text = normalizeNewlines(content);
    if (!/<\/?[a-zA-Z][^>]*>/.test(text)) {
      return text.split('\n').map(function (line) { return collapse(line); }).filter(Boolean);
    }
    let prepared = '';
    let inTag = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
      if (ch === '<') {
        const next = text.charAt(i + 1);
        if (next && /[A-Za-z\/!]/.test(next)) inTag = true;
      } else if (ch === '>' && inTag) {
        inTag = false;
      }
      if (ch === '\n' && !inTag) prepared += '<br>';
      else prepared += ch;
    }
    const doc = await Jmlis.html.parse(prepared);
    return Jmlis.html.paragraphs(doc).map(function (line) { return collapse(line); }).filter(Boolean);
  }

  async function getChapterData(ctx, chapterNo) {
    const read = function (token) {
      return request(ctx, 'get', '/chapters/' + encodeURIComponent(chapterNo), {
        headers: {
          'X-Reader-Token': token,
          'X-Reader-Shield': '1',
          'Referer': BASE + '/read/' + chapterNo,
        },
        timeout: 30000,
      });
    };
    let token = await fetchReaderTicket(ctx, chapterNo);
    let result = await read(token);
    const code = result.json && (result.json.code || result.json.error);
    if (result.res.status === 403 && code === 'READER_TICKET_REQUIRED') {
      cachedTicket = null;
      token = await fetchReaderTicket(ctx, chapterNo);
      result = await read(token);
    }
    return { res: result.res, json: result.json, token };
  }

  async function parseChapter(result, chapterNo) {
    const json = result.json;
    const status = Number(result.res && result.res.status) || 0;
    const code = json && (json.code || json.error);
    if (status === 401 || code === 'GUEST_LOGIN_REQUIRED' || code === 'LOGIN_REQUIRED' || code === 'UNAUTHORIZED') {
      const message = messageOf(json, '本章节需要登录后阅读');
      const suffix = message.indexOf('登录') >= 0 ? '' : '（请登录后阅读）';
      throw Jmlis.error('LOGIN_REQUIRED', message + suffix);
    }
    if (status === 403 || code === 'READER_TICKET_REQUIRED' || code === 'BOOK_SOURCE_BLOCKED') {
      if (code === 'BOOK_SOURCE_BLOCKED') throw Jmlis.error('BLOCKED', '站点已限制书源访问');
      if (code === 'READER_TICKET_REQUIRED') throw Jmlis.error('BLOCKED', '阅读校验失败，请稍后重试');
      throw Jmlis.error('BLOCKED', messageOf(json, '章节访问受限'));
    }
    if (status === 404 || code === 404) throw Jmlis.error('NOT_FOUND', messageOf(json, '章节不存在'));
    if (status < 200 || status >= 300) throw apiError(result, '章节加载失败');
    if (!json) throw Jmlis.error('PARSE', '章节数据无效');
    if (json.code !== undefined && json.code !== null && json.code !== 200 && json.code !== 0) {
      if (json.code === 'READER_TICKET_REQUIRED') throw Jmlis.error('BLOCKED', '阅读校验失败，请稍后重试');
      if (json.code === 'BOOK_SOURCE_BLOCKED') throw Jmlis.error('BLOCKED', '站点已限制书源访问');
      throw Jmlis.error('PARSE', messageOf(json, '章节数据无效'));
    }
    const data = json.data;
    if (!data || typeof data !== 'object') throw Jmlis.error('PARSE', '章节数据无效');
    if (data.can_read === false) throw Jmlis.error('LOGIN_REQUIRED', '本章节暂不可读，请登录或解锁后重试');

    const chapter = data.chapter && typeof data.chapter === 'object' ? data.chapter : {};
    let html = '';
    if (data.content) {
      html = String(data.content);
    } else if (data.content_encoded && data.content_nonce) {
      try {
        html = decryptContent(String(data.content_encoded), String(data.content_nonce), result.token);
      } catch (_) {
        throw Jmlis.error('PARSE', '正文解密失败');
      }
    }
    if (!html) throw Jmlis.error('PARSE', '小说正文为空或受限');

    const paragraphs = await extractParagraphs(html);
    if (!paragraphs.length) throw Jmlis.error('PARSE', '小说正文为空或受限');

    const title = collapse(chapter.display_title || chapter.title || '') || ('章节 ' + chapterNo);
    return { title, paragraphs };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'alicesw',
    name: '爱丽丝书屋',
    version: '1.2.1',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'zh',
    color: '#0485F7',
    description: '爱丽丝书屋小说源，支持热门、更新、榜单、分类、搜索、正文阅读与原站书架收藏同步',
    homepage: BASE,
    domains: ['www.alicesw.com'],
    network: {
      mode: 'native',
      vpnHint: true,
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Referer': BASE + '/',
      },
    },
    imageHeaders: { Referer: BASE + '/' },
    account: {
      type: 'cookies',
      loginUrl: BASE + '/login',
      cookieUrl: BASE + '/',
      requiredCookies: [],
    },
    linkPatterns: [
      'alicesw\\.com/books/(\\d+)',
      'alicesw\\.com/read/(\\d+)',
    ],
    idPattern: '^(\\d{1,12})$',
    defaultFeed: 'hot',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'list',
    feeds: [
      { key: 'hot', label: '热门', layout: 'list', pagination: 'paged' },
      { key: 'latest', label: '最近更新', layout: 'list', pagination: 'paged' },
      { key: 'newest', label: '最新上架', layout: 'list', pagination: 'paged' },
      { key: 'favorites', label: '收藏榜', layout: 'list', pagination: 'paged' },
      { key: 'words', label: '字数榜', layout: 'list', pagination: 'paged' },
      { key: 'views', label: '阅读榜', layout: 'list', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'list',
        pagination: 'paged',
        options: [
          {
            key: 'category',
            label: '分类',
            default: '',
            dynamic: true,
            options: [{ value: '', label: '全部' }],
          },
          {
            key: 'sort',
            label: '排序',
            default: 'hot',
            options: [
              { value: 'hot', label: '热门' },
              { value: 'latest', label: '最近更新' },
              { value: 'newest', label: '最新上架' },
              { value: 'favorites', label: '收藏榜' },
              { value: 'words', label: '字数榜' },
              { value: 'views', label: '阅读榜' },
            ],
          },
        ],
      },
    ],
    searchHint: '搜索书名、作者或标签（可用 tag:标签）',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'relevance',
        options: [
          { value: 'relevance', label: '综合排序' },
          { value: 'popular', label: '最多阅读' },
          { value: 'favorites', label: '最多收藏' },
          { value: 'words', label: '字数最多' },
          { value: 'latest', label: '最近更新' },
          { value: 'newest', label: '最新上架' },
        ],
      },
      { key: 'category', label: '分类', default: '', dynamic: true, options: CATEGORY_OPTIONS },
      {
        key: 'status',
        label: '状态',
        default: '',
        options: [
          { value: '', label: '全部' },
          { value: 'published', label: '连载中' },
          { value: 'completed', label: '已完结' },
        ],
      },
      {
        key: 'content_rating',
        label: '分级',
        default: '',
        options: [
          { value: '', label: '全部' },
          { value: 'general', label: '一般' },
          { value: 'r18', label: 'R-18' },
          { value: 'r18g', label: 'R-18G' },
        ],
      },
      {
        key: 'original',
        label: '来源',
        default: '',
        options: [
          { value: '', label: '全部' },
          { value: '1', label: '原创' },
        ],
      },
    ],

    async filterOptions(req = {}) {
      if (String((req && req.filter) || '') !== 'category') {
        return [];
      }
      const result = await request(this, 'get', '/categories');
      if (!isOk(result.res)) throw apiError(result, '分类加载失败');
      const data = result.json && result.json.data;
      if (!Array.isArray(data)) throw Jmlis.error('PARSE', '分类数据无效');
      const out = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const item of data) {
        if (!item) continue;
        const id = String(item.id == null ? '' : item.id);
        const name = collapse(item.name);
        if (!/^\d{1,9}$/.test(id) || !name || seen.has(id)) continue;
        seen.add(id);
        out.push({ value: id, label: name });
      }
      if (out.length <= 1) throw Jmlis.error('PARSE', '未找到分类');
      return out;
    },

    async feed(feedKey, req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      let sortBy = FEED_SORTS[feedKey];
      let categoryId = '';
      if (feedKey === 'categories') {
        const sortOpt = scalar(req && req.options && req.options.sort).trim();
        sortBy = FEED_SORTS[sortOpt] || FEED_SORTS.hot;
        categoryId = normalizeCategory(req && req.options && req.options.category);
      }
      if (!sortBy) throw Jmlis.error('CONFIG', '未知列表');
      const params = {
        page,
        page_size: PAGE_SIZE,
        sort_by: sortBy,
        sort_order: 'desc',
      };
      if (categoryId) params.category_id = categoryId;
      const result = await request(this, 'get', '/books', { params });
      if (result.res.status === 400 && page > 1 && /分页/.test(messageOf(result.json, ''))) {
        return { items: [], page, hasNext: false };
      }
      if (!isOk(result.res)) throw apiError(result, '列表加载失败');
      const data = result.json && result.json.data;
      if (!data) throw Jmlis.error('PARSE', '列表数据无效');
      return pageResult(data, page, 'books');
    },

    async search(req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const filters = req && req.filters && typeof req.filters === 'object' ? req.filters : {};
      let keyword = scalar(req && req.keyword).trim();
      const tags = [];
      const tagMatch = keyword.match(/^(?:tag|标签)\s*[:：]\s*([\s\S]+)$/i);
      if (tagMatch) {
        const tag = collapse(tagMatch[1]);
        if (tag) tags.push(tag);
        keyword = '';
      }
      const rawTags = Array.isArray(filters.tags) ? filters.tags : (filters.tags ? [filters.tags] : []);
      for (const raw of rawTags) {
        const tag = collapse(raw);
        if (tag && tags.indexOf(tag) < 0) tags.push(tag);
      }
      const sortKey = SEARCH_SORTS.indexOf(scalar(filters.sort)) >= 0 ? scalar(filters.sort) : 'relevance';
      const categoryId = normalizeCategory(filters.category != null ? filters.category : filters.category_id);
      const status = scalar(filters.status);
      const rating = scalar(filters.content_rating);
      const original = filters.original === true || scalar(filters.original) === '1';
      const useList = !keyword && tags.length === 0;
      const params = { page, page_size: PAGE_SIZE };
      if (useList) {
        params.sort_by = SEARCH_SORT_LIST[sortKey];
        params.sort_order = 'desc';
      } else {
        params.sort = SEARCH_SORT_API[sortKey];
        if (keyword) params.q = keyword;
        if (tags.length) params.tag = tags;
      }
      if (categoryId) params.category_id = categoryId;
      if (status === 'completed' || status === 'published') params.status = status;
      if (rating === 'general' || rating === 'r18' || rating === 'r18g') params.content_rating = rating;
      if (original) params.original = 1;

      const result = await request(this, 'get', useList ? '/books' : '/search/books', { params });
      if (result.res.status === 400 && page > 1 && /分页/.test(messageOf(result.json, ''))) {
        return { items: [], page, hasNext: false };
      }
      if (!isOk(result.res)) throw apiError(result, '搜索失败');
      const data = result.json && result.json.data;
      if (!data) throw Jmlis.error('PARSE', '搜索数据无效');
      return pageResult(data, page, useList ? 'books' : 'items');
    },

    async detail(value) {
      const bookNo = bookNoOf(value);
      const resolved = await request(this, 'get', '/books/by-no/' + encodeURIComponent(bookNo));
      if (resolved.res.status === 404 || (resolved.json && resolved.json.code === 404)) {
        throw Jmlis.error('NOT_FOUND', '作品不存在');
      }
      if (!isOk(resolved.res)) throw apiError(resolved, '作品信息加载失败');
      const ids = resolved.json && resolved.json.data;
      const internalId = ids && ids.id != null ? String(ids.id) : '';
      if (!/^\d{1,12}$/.test(internalId)) throw Jmlis.error('NOT_FOUND', '作品不存在');

      const results = await Promise.all([
        request(this, 'get', '/books/' + internalId),
        request(this, 'get', '/books/' + internalId + '/chapters', { timeout: 30000 }),
      ]);
      const bookResult = results[0];
      const chaptersResult = results[1];
      if (bookResult.res.status === 404 || (bookResult.json && bookResult.json.code === 404)) {
        throw Jmlis.error('NOT_FOUND', '作品不存在');
      }
      if (!isOk(bookResult.res)) throw apiError(bookResult, '作品信息加载失败');
      const book = bookResult.json && bookResult.json.data;
      if (!book || typeof book !== 'object') throw Jmlis.error('PARSE', '作品数据无效');
      if (chaptersResult.res.status === 404 || (chaptersResult.json && chaptersResult.json.code === 404)) {
        throw Jmlis.error('NOT_FOUND', '作品不存在');
      }
      if (!isOk(chaptersResult.res)) throw apiError(chaptersResult, '目录加载失败');
      const chapterData = chaptersResult.json && chaptersResult.json.data;
      if (!Array.isArray(chapterData)) throw Jmlis.error('PARSE', '目录数据无效');

      const chapters = [];
      const seen = new Set();
      for (const item of chapterData) {
        if (!item || item.chapter_no == null) continue;
        const cid = String(item.chapter_no).trim();
        if (!CHAPTER_NO_RE.test(cid) || seen.has(cid)) continue;
        seen.add(cid);
        chapters.push({
          id: cid,
          title: collapse(item.display_title || item.title || ('第 ' + (item.chapter_number != null ? item.chapter_number : '') + ' 章')),
        });
      }

      const tags = [];
      const rawTags = Array.isArray(book.tags) ? book.tags : [];
      for (const raw of rawTags) {
        const name = collapse(typeof raw === 'string' ? raw : (raw && raw.name));
        if (name && tags.indexOf(name) < 0) tags.push(name);
      }
      const author = authorOf(book);
      const categoryId = book.category_id == null ? '' : String(book.category_id);
      const category = collapse((book.category && book.category.name) || CATEGORY_NAMES[categoryId] || '');
      const description = String(book.synopsis || (book.content && book.content.synopsis) || '').trim();
      let isFavorited = null;
      let favoriteFolderId = null;
      try {
        const hasAuth = Boolean(await this.store.get(AUTH_ACCESS_KEY)) ||
          Boolean(await this.store.get(AUTH_REFRESH_KEY));
        if (hasAuth) {
          const stateRes = await authRequest(
            this,
            'get',
            '/bookshelf/books/' + internalId + '/state',
            { timeout: 10000 },
            { retryOn401: true }
          );
          if (isOk(stateRes.res) && stateRes.json && stateRes.json.data) {
            const st = stateRes.json.data;
            isFavorited = st.in_bookshelf === true;
            if (isFavorited && st.shelf && st.shelf.group_id != null) {
              favoriteFolderId = String(st.shelf.group_id);
            }
          }
        }
      } catch (_) {}

      return {
        id: String(book.book_no != null ? book.book_no : bookNo),
        title: collapse(book.title) || bookNo,
        authors: author ? [author] : [],
        authorSearch: author ? { keyword: author } : null,
        cover: coverUrl(book.cover_url),
        url: BASE + '/books/' + bookNo,
        language: 'zh',
        mediaType: 'novel',
        description,
        category,
        uploaded: String(book.last_chapter_at || book.updated_at || book.added_at || ''),
        tags: tags.length ? [{
          namespace: 'tag',
          label: '标签',
          tags: tags.map(function (name) {
            return {
              name,
              keyword: 'tag:' + name,
              filters: { tags: [name] },
            };
          }),
        }] : [],
        chapters,
        singleChapterId: null,
        views: Number(book.view_count) || 0,
        stats: {
          views: Number(book.view_count) || 0,
          bookmarks: Number(book.favorite_count) || 0,
        },
        isFavorited,
        favoriteFolderId,
      };
    },

    async textChapter(workId, chapterId) {
      const bookNo = bookNoOf(workId);
      let cid = chapterId == null ? '' : String(chapterId).trim();
      if (!cid) {
        const info = await this.detail(bookNo);
        if (info.chapters && info.chapters.length) cid = info.chapters[0].id;
      }
      cid = chapterNoOf(cid);
      const result = await getChapterData(this, cid);
      return parseChapter(result, cid);
    },

    async checkAccount() {
      const access = String((await this.store.get(AUTH_ACCESS_KEY)) || '').trim();
      const refresh = String((await this.store.get(AUTH_REFRESH_KEY)) || '').trim();
      if (!access && !refresh) return { loggedIn: false };
      let result;
      try {
        result = await authRequest(this, 'get', '/users/me', { timeout: 12000 }, { retryOn401: true });
      } catch (err) {
        if (err && err.code === 'LOGIN_REQUIRED') return { loggedIn: false };
        throw err;
      }
      if (result.res.status === 401) return { loggedIn: false };
      if (!isOk(result.res)) throw apiError(result, '账号状态查询失败');
      const data = result.json && result.json.data ? result.json.data : result.json;
      const username = collapse(
        (data && (data.nickname || data.username || data.display_name || data.email)) || '已登录'
      );
      return { loggedIn: true, username };
    },

    async logout() {
      const refresh = String((await this.store.get(AUTH_REFRESH_KEY)) || '').trim();
      const access = String((await this.store.get(AUTH_ACCESS_KEY)) || '').trim();
      if (refresh) {
        try {
          const headers = { 'Content-Type': 'application/json; charset=utf-8' };
          if (access) headers.Authorization = 'Bearer ' + access;
          await request(this, 'post', '/auth/logout', {
            headers,
            body: { refresh_token: refresh },
            timeout: 10000,
          });
        } catch (_) {}
      }
      await clearAuthTokens(this);
      return { ok: true };
    },

    async favoriteFolders() {
      const result = await authRequest(
        this,
        'get',
        '/bookshelf/groups',
        { timeout: 15000 },
        { retryOn401: true }
      );
      if (result.res.status === 401) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录爱丽丝书屋账号');
      }
      if (!isOk(result.res)) throw apiError(result, '书架分组加载失败');
      const data = result.json && result.json.data;
      if (!Array.isArray(data)) return [];
      const out = [];
      for (const g of data) {
        if (!g || g.id == null) continue;
        const rawCount = g.book_count != null ? g.book_count : g.count;
        const parsedCount = Number(rawCount);
        const item = {
          id: String(g.id),
          name: collapse(g.name) || String(g.id),
        };
        if (rawCount !== undefined && rawCount !== null && Number.isFinite(parsedCount)) {
          item.count = parsedCount;
        }
        out.push(item);
      }
      return out;
    },

    async favorites(req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const folder = req && req.folder != null ? String(req.folder).trim() : '';
      const params = { page, page_size: PAGE_SIZE };
      if (folder && /^\d+$/.test(folder)) params.group_id = folder;
      const result = await authRequest(
        this,
        'get',
        '/bookshelf',
        { params, timeout: 20000 },
        { retryOn401: true }
      );
      if (result.res.status === 401) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录爱丽丝书屋账号');
      }
      if (!isOk(result.res)) throw apiError(result, '原站书架加载失败');
      const data = result.json && result.json.data;
      if (!data || !Array.isArray(data.items)) {
        throw Jmlis.error('PARSE', '书架数据无效');
      }
      const items = data.items
        .filter((it) => it && it.book_state !== 'deleted')
        .map(normalizeBook)
        .filter(Boolean);
      const pag = data.pagination && typeof data.pagination === 'object' ? data.pagination : {};
      const currentPage = Number(pag.current_page) || page;
      const totalPages = Number(pag.total_pages);
      const out = {
        items,
        page: currentPage,
        hasNext: Number.isFinite(totalPages) && totalPages > 0 ? currentPage < totalPages : false,
      };
      if (Number.isFinite(totalPages) && totalPages > 0) out.totalPages = totalPages;
      return out;
    },

    async interaction(workId, req = {}) {
      if (!req || req.type !== 'favorite') {
        throw Jmlis.error('UNSUPPORTED', '暂不支持该互动操作');
      }
      const bookNo = bookNoOf(workId);
      const resolved = await request(this, 'get', '/books/by-no/' + encodeURIComponent(bookNo));
      if (resolved.res.status === 404 || (resolved.json && resolved.json.code === 404)) {
        throw Jmlis.error('NOT_FOUND', '作品不存在');
      }
      if (!isOk(resolved.res)) throw apiError(resolved, '作品信息加载失败');
      const ids = resolved.json && resolved.json.data;
      const internalId = ids && ids.id != null ? String(ids.id) : '';
      if (!/^\d{1,12}$/.test(internalId)) throw Jmlis.error('NOT_FOUND', '作品不存在');

      if (req.value === true) {
        const folder = req.folder != null ? String(req.folder).trim() : '';
        const body = folder && /^\d+$/.test(folder) ? { group_id: Number(folder) } : {};
        const res = await authRequest(
          this,
          'post',
          '/bookshelf/books/' + internalId,
          { body, timeout: 15000 },
          { retryOn401: false }
        );
        if (res.res.status === 401) {
          throw Jmlis.error('LOGIN_REQUIRED', '登录已过期，请重新登录爱丽丝书屋账号');
        }
        if (!isOk(res.res)) throw apiError(res, '加入原站书架失败');
        return { ok: true, favorited: true };
      }

      const res = await authRequest(
        this,
        'delete',
        '/bookshelf/books/' + internalId,
        { timeout: 15000 },
        { retryOn401: false }
      );
      if (res.res.status === 401) {
        throw Jmlis.error('LOGIN_REQUIRED', '登录已过期，请重新登录爱丽丝书屋账号');
      }
      if (!isOk(res.res)) throw apiError(res, '移出原站书架失败');
      return { ok: true, favorited: false };
    },
  });
})();
