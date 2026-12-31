/* iXXX：聚合索引与已验证上游的原生媒体，不执行外站脚本 */
(() => {
  const BASE = 'https://www.ixxx.com';
  const MAX_HTML_BYTES = 4 * 1024 * 1024;
  const CATALOG_CACHE_TTL_MS = 120000;
  const RANGE_SIZE = 200;
  const CONFIRMATION = {
    selector: '#splash-page[open], #age-verification[open], #age-verification:not(dialog)',
    readySelector: 'a.item-link[href]',
    requiredCookies: ['splashPageAccepted'],
    auto: { clickSelector: '#splash-page .eighteen-plus-button' },
    message: '站点年龄确认未自动完成，请重试',
  };
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_MAP = Object.create(null);
  for (let i = 0; i < B64_CHARS.length; i++) B64_MAP[B64_CHARS[i]] = i;

  const KVS_OBF_MAP = {
    'Ѕ': 'S', 'І': 'I', 'Ј': 'J', 'А': 'A', 'В': 'B', 'Е': 'E',
    'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C',
    'Х': 'X', ',': '/', '.': '+', '~': '=',
  };

  let _catalogCache = null;
  const itemCache = Jmlis.utils.lruMap(120);

  function normalizeWorkId(raw) {
    const s = String(raw || '').trim();
    const out = decodeTarget(s);
    if (out) return out;
    const ext = externalUrl(s);
    return ext || '';
  }

  function isOk(res) {
    return Boolean(res && typeof res.status === 'number' && res.status >= 200 && res.status < 300);
  }

  function b64DecodeLatin1(input) {
    const clean = String(input == null ? '' : input).replace(/[\s]+/g, '');
    if (!clean || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) return '';
    let out = '';
    for (let i = 0; i < clean.length; i += 4) {
      const c1 = clean[i];
      const c2 = clean[i + 1];
      const c3 = clean[i + 2];
      const c4 = clean[i + 3];
      const n1 = B64_MAP[c1];
      const n2 = B64_MAP[c2];
      if (n1 === undefined || n2 === undefined) return '';
      const n3 = c3 === '=' || c3 === undefined ? 0 : B64_MAP[c3];
      const n4 = c4 === '=' || c4 === undefined ? 0 : B64_MAP[c4];
      if (n3 === undefined || n4 === undefined) return '';
      const triple = (n1 << 18) | (n2 << 12) | (n3 << 6) | n4;
      out += String.fromCharCode((triple >> 16) & 255);
      if (c3 && c3 !== '=') out += String.fromCharCode((triple >> 8) & 255);
      if (c4 && c4 !== '=') out += String.fromCharCode(triple & 255);
    }
    return out;
  }

  function unescapeEntities(str) {
    return String(str == null ? '' : str).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|#39);/gi, (m, ent) => {
      const low = ent.toLowerCase();
      if (low === 'amp') return '&';
      if (low === 'lt') return '<';
      if (low === 'gt') return '>';
      if (low === 'quot') return '"';
      if (low === 'apos' || low === '#39') return "'";
      if (low.startsWith('#x')) {
        const code = parseInt(low.slice(2), 16);
        return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : m;
      }
      if (low.startsWith('#')) {
        const code = parseInt(low.slice(1), 10);
        return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : m;
      }
      return m;
    });
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h.includes(':') || h.includes('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) return false;
    if (/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(h)) return false;
    return true;
  }

  function hostMatches(hostname, domains) {
    const h = String(hostname || '').toLowerCase();
    return domains.some((d) => h === d || h.endsWith(`.${d}`));
  }

  function siteUrl(value, base) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!hostMatches(u.hostname, ['ixxx.com'])) return null;
    return u;
  }

  function mediaLink(value, base) {
    if (typeof value !== 'string' || value.length > 16384) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    const u = Jmlis.url.parse(trimmed, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHost(u.hostname)) return null;
    u.hash = '';
    return u.href;
  }

  function coverUrl(value) {
    return mediaLink(value, BASE) || '';
  }

  function externalUrl(value) {
    if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x20\\]/.test(value)) return null;
    const u = Jmlis.url.parse(value);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.port) {
      return null;
    }
    if (!isPublicHost(u.hostname)) return null;
    u.hash = '';
    const rawQuery = u.search ? u.search.slice(1) : '';
    if (rawQuery) {
      const kept = [];
      for (const pair of rawQuery.split('&')) {
        if (!pair) continue;
        const eq = pair.indexOf('=');
        const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
        let decodedKey = rawKey;
        try { decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' ')); } catch (_) {}
        if (/^(?:utm_.+|trx|ref|referrer|aff_id|affiliate_id)$/i.test(decodedKey)) continue;
        kept.push(pair);
      }
      u.search = kept.length ? `?${kept.join('&')}` : '';
    }
    return u.href;
  }

  function decodeTarget(href) {
    try {
      const u = siteUrl(href);
      if (!u || u.pathname !== '/out/') return null;
      const value = u.searchParams.get('l');
      if (!value || value.length > 16384 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(value)) return null;
      const raw = b64DecodeLatin1(value);
      const match = /https?:\/\/[\x21-\x7e]+/.exec(raw);
      return match ? externalUrl(match[0]) : null;
    } catch (_) {
      return null;
    }
  }

  function pageUrl(value) {
    const u = siteUrl(value);
    if (!u) {
      throw Jmlis.error('CONFIG', '视频列表地址无效');
    }
    return u.href;
  }

  function responseHeader(response, name) {
    const target = String(name || '').toLowerCase();
    const headers = (response && response.headers) || {};
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === target) {
        return String(headers[key] == null ? '' : headers[key]);
      }
    }
    return '';
  }

  function upstreamUrl(value, domains, base, upgrade) {
    if (typeof value !== 'string' || value.length > 16384 || /[\x00-\x20\x7f\\]/.test(value)) return null;
    const u = Jmlis.url.parse(value, base);
    if (!u) return null;
    let href = u.href;
    if (upgrade && u.protocol === 'http:') {
      href = `https://${href.slice(7)}`;
    }
    const check = Jmlis.url.parse(href);
    if (!check || check.protocol !== 'https:' || check.username || check.password || check.port || check.hash) {
      return null;
    }
    if (domains && !hostMatches(check.hostname, domains)) return null;
    return check.href;
  }

  function scriptObject(html, pattern) {
    const match = pattern.exec(html);
    if (!match) return '';
    const start = match.index + match[0].length;
    let depth = 0;
    let quote = '';
    let escaped = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '{') {
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) return html.slice(start, i + 1);
      }
    }
    return '';
  }

  function jsonObject(html, pattern) {
    try {
      return JSON.parse(scriptObject(html, pattern));
    } catch (_) {
      return null;
    }
  }

  function decodeVideoFile(value) {
    if (typeof value !== 'string' || value.length > 65536) return '';
    return b64DecodeLatin1(value.replace(/[ЅІЈАВЕКМНОРСХ,.~]/g, (c) => KVS_OBF_MAP[c] || c));
  }

  function decipherXh(value) {
    if (typeof value !== 'string' || value.length > 16384) return '';
    const decode = (hex) => {
      if (!/^[a-f0-9]{12,}$/i.test(hex) || hex.length % 2) return '';
      const pairs = hex.match(/../g);
      if (!pairs) return '';
      const bytes = pairs.map((x) => parseInt(x, 16));
      const algorithm = bytes[0];
      let state = bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24);
      let out = '';
      for (let i = 5; i < bytes.length; i++) {
        const b = bytes[i];
        let n;
        switch (algorithm) {
          case 1:
            state = (Math.imul(state, 1664525) + 1013904223) | 0;
            n = state;
            break;
          case 2:
            state ^= state << 13;
            state ^= state >>> 17;
            state ^= state << 5;
            n = state;
            break;
          case 3:
            state = (state + 0x9e3779b9) | 0;
            n = state;
            n ^= n >>> 16;
            n = Math.imul(n, 0x85ebca77);
            n ^= n >>> 13;
            n = Math.imul(n, 0xc2b2ae3d);
            n ^= n >>> 16;
            break;
          case 4:
            state = (state + 0x6d2b79f5) | 0;
            n = (state << 7) | (state >>> 25);
            n = (n + 0x9e3779b9) | 0;
            n ^= n >>> 11;
            n = Math.imul(n, 0x27d4eb2d);
            break;
          case 5:
            state ^= state << 7;
            state ^= state >>> 9;
            state ^= state << 8;
            state = (state + 0xa5a5a5a5) | 0;
            n = state;
            break;
          case 6:
            state = (Math.imul(state, 0x2c9277b5) + 0xac564b05) | 0;
            n = (state ^ (state >>> 18)) >>> ((state >>> 27) & 31);
            break;
          case 7:
            state = (state + 0x9e3779b9) | 0;
            n = Math.imul(state ^ (state << 5), 0x7feb352d);
            n ^= n >>> 15;
            n = Math.imul(n, 0x846ca68b);
            break;
          default:
            return '';
        }
        out += String.fromCharCode(b ^ (n & 255));
      }
      return out;
    };

    if (/^[a-f0-9]+$/i.test(value)) return decode(value);
    const u = Jmlis.url.parse(value);
    if (!u) return '';
    const parts = u.pathname.split('/');
    if (parts[1] && /^[a-f0-9]{12,}$/i.test(parts[1])) {
      const decodedPath = decode(parts[1]);
      if (!decodedPath) return '';
      parts[1] = decodedPath;
      u.pathname = parts.join('/');
    }
    return u.href;
  }

  function literalFields(block) {
    const fields = {};
    let depth = 0;
    const readString = (start, quote) => {
      let text = '';
      let i = start;
      for (; i < block.length; i++) {
        const c = block[i];
        if (c === quote) return { text, end: i };
        if (c !== '\\') {
          text += c;
          continue;
        }
        const next = block[++i];
        if (next === 'u' && /^[a-f0-9]{4}$/i.test(block.slice(i + 1, i + 5))) {
          text += String.fromCharCode(parseInt(block.slice(i + 1, i + 5), 16));
          i += 4;
        } else if (next === 'x' && /^[a-f0-9]{2}$/i.test(block.slice(i + 1, i + 3))) {
          text += String.fromCharCode(parseInt(block.slice(i + 1, i + 3), 16));
          i += 2;
        } else {
          text += ({ n: '\n', r: '\r', t: '\t' }[next] || next || '');
        }
      }
      return { text: '', end: i };
    };
    for (let i = 0; i < block.length; i++) {
      const c = block[i];
      if (c === '{') { depth++; continue; }
      if (c === '}') { depth--; continue; }
      if (depth === 1) {
        const m = /^\s*(?:([A-Za-z_]\w*)|["']([A-Za-z_]\w*)["'])\s*:\s*(["'])/.exec(block.slice(i));
        if (m) {
          const value = readString(i + m[0].length, m[3]);
          fields[m[1] || m[2]] = value.text;
          i = value.end;
          continue;
        }
      }
      if (c === '"' || c === "'") {
        i = readString(i + 1, c).end;
      }
    }
    return fields;
  }

  const UPSTREAM_PROFILES = [
    { kind: 'xh', pages: ['xh.partners', 'xh.video', 'xhamster.com', 'xhsocial.com'] },
    { kind: 'file', pages: ['abxxx.tube', 'abxxx.com'], base: 'https://abxxx.com' },
    { kind: 'file', pages: ['vid-xm.com', 'xmilf.com'], base: 'https://xmilf.com' },
    { kind: 'file', pages: ['videotxxx.com', 'txxx.me'], base: 'https://txxx.me' },
    { kind: 'file', pages: ['videopornl.com', 'pornl.com'], base: 'https://pornl.com' },
    { kind: 'porntop', pages: ['vid-pt.com', 'porntop.com'], base: 'https://porntop.com' },
    { kind: 'kvs', pages: ['xozilla.xxx'] },
    { kind: 'kvs', pages: ['pornid.xxx', 'avideos.xxx'] },
    { kind: 'kvs', pages: ['theyarehuge.com'] },
    { kind: 'kvs', pages: ['inxxx.com'] },
    { kind: 'kvs', pages: ['dafreeporn.com'] },
    { kind: 'kvs', pages: ['xhand.net'] },
    { kind: 'kvs', pages: ['amateur8.com'] },
    { kind: 'kvs', pages: ['maturetubehere.com'] },
    { kind: 'kvs', pages: ['sortporn.com'] },
    { kind: 'kvs', pages: ['lesbian8.com'] },
    { kind: 'html', pages: ['pornone.com'] },
    { kind: 'html', pages: ['ok.xxx'] },
  ];

  function upstreamProfile(url) {
    const u = Jmlis.url.parse(url);
    if (!u) return null;
    return UPSTREAM_PROFILES.find((p) => hostMatches(u.hostname, p.pages)) || null;
  }

  async function siteRequest(ctx, url, form) {
    const res = form
      ? await ctx.http.post(url, {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: Jmlis.url.buildQuery(form),
          timeout: 30000,
        })
      : await ctx.http.get(url, { timeout: 30000 });
    if (!isOk(res)) {
      throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: res.status });
    }
    const finalParsed = siteUrl(res.url || url);
    if (!finalParsed) {
      throw Jmlis.error('BLOCKED', '站点跳转到非预期地址');
    }
    const body = String(res.body || '');
    if (body.length > MAX_HTML_BYTES) {
      throw Jmlis.error('PARSE', '影片页面过大');
    }
    const doc = await Jmlis.html.parse(body);
    const splashOpen = doc.selectFirst('#splash-page[open]');
    const ageOpen = doc.selectFirst('#age-verification[open]');
    const ageEl = doc.selectFirst('#age-verification');
    const ageBlocking = Boolean(ageOpen || (ageEl && ageEl.tag !== 'dialog'));
    if (splashOpen || ageBlocking) {
      const cookies = (ctx.cookies && await ctx.cookies.get(`${BASE}/`)) || {};
      const accepted = typeof cookies === 'string'
        ? /(?:^|;\s*)splashPageAccepted=/.test(cookies)
        : Boolean(cookies && cookies.splashPageAccepted);
      if (!accepted || ageBlocking) {
        throw Jmlis.error('CONFIRM_REQUIRED', CONFIRMATION.message, { url: res.url || url });
      }
    }
    return { doc, url: finalParsed.href };
  }

  const PLUGIN_DOMAINS = [
    'ixxx.com',
    'xh.partners', 'xh.video', 'xhamster.com', 'xhsocial.com',
    'abxxx.tube', 'abxxx.com',
    'vid-xm.com', 'xmilf.com',
    'videotxxx.com', 'txxx.me',
    'videopornl.com', 'pornl.com',
    'vid-pt.com', 'porntop.com',
    'xozilla.xxx', 'pornid.xxx', 'avideos.xxx',
    'theyarehuge.com', 'inxxx.com', 'dafreeporn.com',
    'xhand.net', 'amateur8.com', 'maturetubehere.com',
    'sortporn.com', 'lesbian8.com', 'pornone.com', 'ok.xxx',
    'eporner.com',
    'xhcdn.com', 'phncdn.com', 'nv7s.com', 'others-cdn.com', 'txxx.tube',
  ];

  function qualityRank(q) {
    const s = String(q == null ? '' : q).toLowerCase();
    const m = /(\d+)/.exec(s);
    if (m) return Number(m[1]);
    if (s === 'hq' || s === 'hd') return 700;
    if (s === 'sd') return 480;
    if (s === 'lq') return 240;
    if (s === 'auto' || s === 'hls') return 1;
    return 0;
  }

  function parseVideoFileQuality(format, url) {
    const text = `${String(format || '')} ${String(url || '')}`;
    const pMatch = /(?:^|[_/.-])(2160|1440|1080|720|540|480|360|240)p?(?:[_/.-]|\?|$)/i.exec(text);
    if (pMatch) {
      const num = Number(pMatch[1]);
      return { quality: `${num}p`, rank: num, label: `${num}P` };
    }
    if (format === '_hq.mp4' || /_hq\.mp4(?:[?#]|$)/i.test(text)) {
      return { quality: 'hq', rank: 700, label: '高清' };
    }
    if (format === '_sd.mp4' || /_sd\.mp4(?:[?#]|$)/i.test(text)) {
      return { quality: 'sd', rank: 480, label: '标清' };
    }
    if (format === '_lq.mp4' || /_lq\.mp4(?:[?#]|$)/i.test(text)) {
      return { quality: 'lq', rank: 240, label: '流畅' };
    }
    return { quality: 'auto', rank: 500, label: 'MP4' };
  }

  function parseCardItem(a, card, seen) {
    const id = decodeTarget(a.attr('href'));
    if (!id || seen.has(id)) return null;
    const img = a.selectFirst('img');
    const rawTitle = a.attr('title') || (img ? img.attr('alt') : '');
    const title = unescapeEntities(rawTitle).trim();
    if (!title) return null;
    const rawCover = img ? (img.attr('data-src') || img.attr('src')) : '';
    const scope = card || a;
    let duration = '';
    for (const badge of a.select('.badge')) {
      const m = /\b((?:\d+:)?\d{1,2}:\d{2})\b/.exec(badge.text());
      if (m) {
        duration = m[1];
        break;
      }
    }
    if (!duration && scope !== a) {
      for (const badge of scope.select('.badge')) {
        const m = /\b((?:\d+:)?\d{1,2}:\d{2})\b/.exec(badge.text());
        if (m) {
          duration = m[1];
          break;
        }
      }
    }
    const uploaderEl = scope.selectFirst('.item-source');
    const authors = Array.from(new Set(
      scope.select('a.pornstar-label[href]')
        .map((el) => el.text())
        .filter((name) => name && name.length <= 240)
    ));
    seen.add(id);
    return {
      id,
      title,
      cover: coverUrl(rawCover),
      coverAspect: 16 / 9,
      duration,
      uploader: uploaderEl ? uploaderEl.text() : '',
      authors,
      url: id,
    };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    const cards = doc.select('.card');
    for (const card of cards) {
      const a = card.selectFirst('a.item-link[href]');
      if (!a) continue;
      const item = parseCardItem(a, card, seen);
      if (item) items.push(item);
    }
    if (!items.length) {
      for (const a of doc.select('a.item-link[href]')) {
        const item = parseCardItem(a, null, seen);
        if (item) items.push(item);
      }
    }
    return items;
  }

  function buildListResult(pageData, page) {
    let cursor;
    const nextText = String(page + 1);
    for (const a of pageData.doc.select('a[href]')) {
      if (a.text() !== nextText) continue;
      try {
        const next = pageUrl(Jmlis.url.resolve(pageData.url, a.attr('href')));
        const parsed = Jmlis.url.parse(next);
        if (parsed && Number(parsed.searchParams.get('page')) === page + 1) {
          cursor = next;
          break;
        }
      } catch (_) {}
    }
    const items = parseCards(pageData.doc);
    for (const item of items) {
      if (item && item.id) itemCache.set(item.id, item);
    }
    return { items, page, hasNext: Boolean(cursor), cursor };
  }

  async function categoryDirectory(ctx) {
    if (_catalogCache && Date.now() - _catalogCache.time < CATALOG_CACHE_TTL_MS) {
      return _catalogCache.values;
    }
    const leafRe = /^\/(?:[a-z]{2,3}(?:-[a-zA-Z]{2,4})?\/)?c\/[a-zA-Z0-9_%+-]+\/?$/;
    const pageData = await siteRequest(ctx, `${BASE}/a-z`);
    const values = new Map();
    for (const a of pageData.doc.select('a[href]')) {
      const u = Jmlis.url.parse(a.attr('href'), BASE);
      if (!u || u.origin !== BASE || u.username || u.password || u.search || u.hash) continue;
      if (/%2f|%5c|%2e|%00/i.test(u.pathname)) continue;
      try {
        if (/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(u.pathname))) continue;
      } catch (_) {
        continue;
      }
      const label = a.text();
      if (leafRe.test(u.pathname) && label && label.length <= 256 && !values.has(u.pathname)) {
        values.set(u.pathname, label);
      }
    }
    if (!values.size || values.size > 10000) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    const rows = Array.from(values.entries()).map(([value, label]) => ({ value, label }));
    _catalogCache = { time: Date.now(), values: rows };
    return rows;
  }

  async function loadFilterOptions(ctx, req) {
    const r = req && typeof req === 'object' ? req : {};
    const rows = await categoryDirectory(ctx);
    if (r.filter === 'range') {
      const count = Math.ceil(rows.length / RANGE_SIZE);
      return Array.from({ length: count }, (_, i) => ({
        value: String(i),
        label: `${i * RANGE_SIZE + 1}–${Math.min((i + 1) * RANGE_SIZE, rows.length)}`,
      }));
    }
    if (r.filter !== 'category') {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const range = String((r.values && r.values.range !== undefined ? r.values.range : '0'));
    const rangeIdx = Number(range);
    if (!/^(?:0|[1-9]\d{0,2})$/.test(range) || rangeIdx * RANGE_SIZE >= rows.length) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const choices = rows.slice(rangeIdx * RANGE_SIZE, (rangeIdx + 1) * RANGE_SIZE);
    return [{ value: '', label: '全部' }].concat(choices);
  }

  async function upstreamPage(http, startUrl, domains) {
    let url = startUrl;
    const seen = new Set();
    for (let hop = 0; hop < 5; hop++) {
      url = upstreamUrl(url, domains);
      if (!url || seen.has(url)) {
        throw Jmlis.error('BLOCKED', '播放器地址无效');
      }
      seen.add(url);
      const res = await http.get(url, { followRedirects: false, timeout: 30000 });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        url = upstreamUrl(responseHeader(res, 'location'), null, url);
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        throw Jmlis.error('NOT_FOUND', '影片不存在', { statusCode: res.status });
      }
      if (!isOk(res)) {
        throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: res.status });
      }
      const body = String(res.body || '');
      if (body.length > MAX_HTML_BYTES) {
        throw Jmlis.error('PARSE', '影片页面过大');
      }
      return { body, url };
    }
    throw Jmlis.error('BLOCKED', '播放器地址无效');
  }

  async function resolveUpstreamMedia(http, value, headers) {
    let url = upstreamUrl(value, null);
    if (!url) return null;
    const seen = new Set();
    for (let hop = 0; hop < 5; hop++) {
      if (seen.has(url)) {
        throw Jmlis.error('BLOCKED', '播放器地址无效');
      }
      seen.add(url);
      const res = await http.head(url, { headers, followRedirects: false, timeout: 20000 });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        url = upstreamUrl(responseHeader(res, 'location'), null, url, true);
        if (!url) {
          throw Jmlis.error('BLOCKED', '播放器地址无效');
        }
        continue;
      }
      if (!isOk(res)) {
        throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: res.status });
      }
      const type = responseHeader(res, 'content-type').split(';')[0].trim().toLowerCase();
      if (['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'].includes(type)) {
        return { url, format: 'hls' };
      }
      if (type === 'video/mp4') {
        return { url, format: 'mp4' };
      }
      return null;
    }
    throw Jmlis.error('BLOCKED', '播放器地址无效');
  }

  async function upstreamVariants(http, candidates, headers) {
    const out = [];
    const seen = new Set();
    let failure = null;
    for (const entry of candidates.slice(0, 12)) {
      if (seen.has(entry.url)) continue;
      seen.add(entry.url);
      try {
        const media = await resolveUpstreamMedia(http, entry.url, headers);
        if (media && !out.some((x) => x.url === media.url)) {
          const master = media.format === 'hls' && entry.format !== 'hls';
          out.push(Object.assign(
            {},
            entry,
            media,
            master ? { quality: 'auto', label: 'HLS' } : { quality: String(entry.quality || 'auto') },
            { headers }
          ));
        }
      } catch (e) {
        if (!e || !['HTTP', 'NETWORK', 'TIMEOUT', 'NOT_FOUND', 'BLOCKED', 'CONFIG'].includes(e.code)) throw e;
        if (!failure) failure = e;
      }
    }
    if (!out.length && failure) throw failure;
    return out;
  }

  async function videoFileVariants(http, base, id, encoded) {
    let data;
    if (encoded) {
      try {
        data = JSON.parse(decodeVideoFile(encoded));
      } catch (_) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
    } else {
      const baseParsed = Jmlis.url.parse(base);
      const r = await upstreamPage(
        http,
        `${base}/api/videofile.php?video_id=${encodeURIComponent(id)}&lifetime=8640000`,
        baseParsed ? [baseParsed.hostname] : []
      );
      try {
        data = JSON.parse(r.body);
      } catch (_) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
    }
    if (!Array.isArray(data)) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    const candidates = [];
    for (const entry of data.slice(0, 16)) {
      const decodedUrl = decodeVideoFile(entry && entry.video_url);
      const url = mediaLink(decodedUrl, base);
      const format = String(Array.isArray(entry && entry.format) ? entry.format[0] : (entry && entry.format) || '');
      if (!url || !/^(?:_(?:\d+p|hq|sd|lq))?\.mp4$/i.test(format)) continue;
      const meta = parseVideoFileQuality(format.toLowerCase(), decodedUrl);
      candidates.push({
        url,
        quality: meta.quality,
        rank: meta.rank,
        label: meta.label,
      });
    }
    candidates.sort((a, b) => b.rank - a.rank);
    return upstreamVariants(
      http,
      candidates.map((item) => ({ url: item.url, quality: item.quality, label: item.label })),
      { Referer: `${base}/` }
    );
  }

  async function xhVariants(http, page, pageDomains) {
    let curPage = page;
    let data = jsonObject(curPage.body, /window\.initials\s*=\s*(?=\{)/);
    if (!data || !data.xplayerSettings || !data.xplayerSettings.sources) {
      const canonical = upstreamUrl(
        data && data.sharingComponent && data.sharingComponent.shareLink,
        pageDomains
      );
      const canParsed = canonical ? Jmlis.url.parse(canonical) : null;
      if (canParsed && /^\/videos\/[^/]+$/.test(canParsed.pathname)) {
        curPage = await upstreamPage(http, canonical, pageDomains);
        data = jsonObject(curPage.body, /window\.initials\s*=\s*(?=\{)/);
      }
    }
    const sources = data && data.xplayerSettings && data.xplayerSettings.sources;
    const out = [];
    const add = (value, quality, hintFormat, hintLabel) => {
      const deciphered = decipherXh(value);
      const url = mediaLink(deciphered);
      if (!url || out.some((x) => x.url === url)) return;
      const format = hintFormat || (/\.m3u8(?:[/?]|$)/.test(deciphered) ? 'hls' : 'mp4');
      const qNum = parseInt(quality, 10) || 0;
      const qStr = qNum ? `${qNum}p` : (format === 'hls' ? 'auto' : 'auto');
      out.push({
        url,
        quality: qStr,
        format,
        label: hintLabel || (qNum ? `${qNum}P` : format.toUpperCase()),
      });
    };
    if (sources && sources.hls) {
      if (sources.hls.url) add(sources.hls.url, 0, 'hls', 'HLS');
      for (const codec of ['h264', 'av1']) {
        const entry = sources.hls[codec];
        if (!entry || typeof entry !== 'object') continue;
        const suffix = codec === 'av1' ? ' (AV1)' : '';
        if (entry.url) add(entry.url, entry.quality || 0, 'hls', `HLS${suffix}`);
        if (entry.fallback) add(entry.fallback, entry.quality || 0, 'hls', `HLS${suffix}`);
      }
    }
    const h264List = sources && sources.standard && Array.isArray(sources.standard.h264)
      ? sources.standard.h264
      : [];
    for (const entry of h264List) {
      if (!entry) continue;
      const q = parseInt(entry.quality, 10) || 0;
      if (entry.url) add(entry.url, q, 'mp4', q ? `${q}P` : 'MP4');
      if (entry.fallback) add(entry.fallback, q, 'mp4', q ? `${q}P` : 'MP4');
    }
    return upstreamVariants(http, out, {});
  }

  async function indexedVariants(http, url, profile) {
    if (profile.kind === 'file') {
      const parsed = Jmlis.url.parse(url);
      const m = parsed && /^\/(?:videos?|embed)\/(\d+)(?:\/|$)/.exec(parsed.pathname);
      if (!m) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      return videoFileVariants(http, profile.base, m[1]);
    }
    const page = await upstreamPage(http, url, profile.pages);
    if (profile.kind === 'xh') return xhVariants(http, page, profile.pages);
    if (profile.kind === 'porntop') {
      const encodedMatch = /window\.initPlayer\([\s\S]*?\}\}\},\s*'([^']+)'/.exec(page.body);
      if (!encodedMatch) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
      return videoFileVariants(http, profile.base, '', encodedMatch[1]);
    }
    const candidates = [];
    if (profile.kind === 'kvs') {
      const pattern = /\bvar\s+flashvars(?:_\d+)?\s*=\s*(?=\{)/g;
      let match;
      while ((match = pattern.exec(page.body))) {
        const block = scriptObject(page.body.slice(match.index), /\bvar\s+flashvars(?:_\d+)?\s*=\s*(?=\{)/);
        const fields = literalFields(block);
        for (const key of Object.keys(fields).filter((k) => /^video_(?:alt_)?url\d*$/.test(k))) {
          if (fields[`${key}_redirect`] === '1') continue;
          const media = upstreamUrl(fields[key], profile.pages, page.url);
          const mediaParsed = media ? Jmlis.url.parse(media) : null;
          if (!mediaParsed || !mediaParsed.pathname.startsWith('/get_file/')) continue;
          const quality = parseInt(fields[`${key}_text`], 10) || 0;
          const qStr = quality ? `${quality}p` : 'auto';
          const old = candidates.find((x) => x.url === media);
          if (old) {
            if (quality) {
              old.quality = qStr;
              old.label = `${quality}P`;
            }
          } else {
            candidates.push({ url: media, quality: qStr, label: quality ? `${quality}P` : 'MP4' });
          }
        }
      }
    } else {
      const doc = await Jmlis.html.parse(page.body);
      for (const entry of doc.select('video source[src]')) {
        const media = mediaLink(entry.attr('src'), page.url);
        const mediaParsed = media ? Jmlis.url.parse(media) : null;
        if (!mediaParsed || /preview/i.test(mediaParsed.pathname)) continue;
        const quality = parseInt(entry.attr('label'), 10) || 0;
        candidates.push({ url: media, quality: quality ? `${quality}p` : 'auto', label: quality ? `${quality}P` : 'MP4' });
      }
    }
    const pageParsed = Jmlis.url.parse(page.url);
    const headers = {
      Referer: (profile.kind === 'kvs' || (pageParsed && pageParsed.hostname === 'ok.xxx')) && pageParsed
        ? `${pageParsed.origin}/`
        : `${BASE}/`,
    };
    return upstreamVariants(http, candidates, headers);
  }

  async function epornerVariants(http, targetUrl) {
    const u = Jmlis.url.parse(targetUrl);
    const match = u && /^(?:www\.)?eporner\.com$/.test(u.hostname)
      ? /^\/video-([A-Za-z0-9]{1,32})(?:\/|$)/.exec(u.pathname)
      : null;
    if (!match) {
      throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
    }
    const videoId = match[1];
    const epBase = 'https://www.eporner.com';
    const get = async (url, params) => {
      const r = await http.get(url, { params, followRedirects: false, timeout: 30000 });
      if (r.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在', { statusCode: 404 });
      if (!isOk(r)) throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: r.status });
      const body = String(r.body || '');
      if (body.length > MAX_HTML_BYTES) throw Jmlis.error('PARSE', '影片页面过大');
      return body;
    };
    let data;
    try {
      data = JSON.parse(await get(`${epBase}/api/v2/video/id/`, { id: videoId, format: 'json' }));
    } catch (e) {
      if (e && e.code) throw e;
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    const video = (data && data.video) || data;
    let hash = String((video && video.hash) || '');
    if (!/^[a-f0-9]{32}$/i.test(hash)) {
      let pageUrlVal = u.href;
      const canonical = Jmlis.url.parse(String((video && video.url) || ''));
      if (canonical && canonical.origin === epBase && !canonical.username && !canonical.password &&
          !canonical.search && !canonical.hash && canonical.pathname.startsWith(`/video-${videoId}/`)) {
        pageUrlVal = canonical.href;
      }
      const html = await get(pageUrlVal);
      const hm = /EP\.video\.player\.hash\s*=\s*['"]([a-f0-9]{32})['"]/i.exec(html);
      hash = hm ? hm[1] : '';
    }
    if (!/^[a-f0-9]{32}$/i.test(hash)) {
      throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
    }
    let transformed = '';
    for (let i = 0; i < 32; i += 8) {
      transformed += parseInt(hash.slice(i, i + 8), 16).toString(36);
    }
    let media;
    try {
      media = JSON.parse(await get(`${epBase}/xhr/video/${videoId}`, {
        hash: transformed,
        device: 'generic',
        domain: 'www.eporner.com',
        fallback: 'false',
      }));
    } catch (e) {
      if (e && e.code) throw e;
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    const out = [];
    const appendSource = (label, entry, format) => {
      const rawSrc = typeof entry === 'string' ? entry : (entry && (entry.src || entry.url));
      const urlObj = Jmlis.url.parse(String(rawSrc || ''));
      if (!urlObj || urlObj.protocol !== 'https:' || urlObj.username || urlObj.password || urlObj.port || urlObj.hash) {
        return;
      }
      if (!hostMatches(urlObj.hostname, ['eporner.com']) || out.some((x) => x.url === urlObj.href)) return;
      const qm = /^(\d+)/.exec(String(label || '').trim());
      const qNum = qm ? Number(qm[1]) : 0;
      out.push({
        url: urlObj.href,
        format,
        quality: qNum ? `${qNum}p` : 'auto',
        label: qNum ? `${qNum}P` : format.toUpperCase(),
        headers: { Referer: `${epBase}/` },
      });
    };
    const mp4s = (media && media.sources && media.sources.mp4) || {};
    for (const [label, entry] of Object.entries(mp4s)) {
      appendSource(label, entry, 'mp4');
    }
    const hlsSources = media && media.sources && media.sources.hls;
    if (typeof hlsSources === 'string') {
      appendSource('auto', hlsSources, 'hls');
    } else if (hlsSources && typeof hlsSources === 'object') {
      for (const [label, entry] of Object.entries(hlsSources)) {
        appendSource(label, entry, 'hls');
      }
    }
    out.sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
    if (!out.length) {
      throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
    }
    out[0].preferred = true;
    return out;
  }

  function resolveWebVideoTarget(id) {
    const raw = normalizeWorkId(id);
    if (!raw) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    const url = /^http:\/\//i.test(raw) ? `https://${raw.slice(7)}` : raw;
    const parsed = Jmlis.url.parse(url);
    const profile = upstreamProfile(url);
    return {
      url,
      navigationDomains: profile ? profile.pages : (parsed ? [parsed.hostname] : []),
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'ixxx',
    name: 'iXXX',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#F97316',
    description: '综合成人视频搜索，常见来源优先原生播放，其他来源使用网页播放',
    homepage: BASE,
    domains: PLUGIN_DOMAINS,
    network: {
      mode: 'browser',
      vpnHint: true,
    },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['((?:https?://)?(?:www\\.)?ixxx\\.com/out/\\?[^\\s#]+)'],
    idPattern: '^https?://[^\\s]+$',
    defaultFeed: 'ranking',
    searchHint: '搜索作品名或标签',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'ranking', label: '排行榜', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'range', label: '范围', default: '0', dynamic: true, options: [] },
          { key: 'category', label: '分类', default: '', dynamic: true, dependsOn: ['range'], options: [] },
        ],
      },
    ],

    async filterOptions(req) {
      return loadFilterOptions(this, req);
    },

    async feed(key, req = {}) {
      const r = req && typeof req === 'object' ? req : {};
      if (key === 'categories') {
        const category = String((r.options && r.options.category) || '');
        if (!category) return this.feed('ranking', r);
        const choices = await loadFilterOptions(this, { filter: 'category', values: r.options || {} });
        if (!choices.some((option) => option.value === category)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        const page = Math.max(1, Math.floor(Number(r.page) || 1));
        if (page > 1 && !r.cursor) {
          throw Jmlis.error('CONFIG', '请按顺序加载视频列表');
        }
        const url = pageUrl(r.cursor || (BASE + category));
        return buildListResult(await siteRequest(this, url), page);
      }
      if (key !== 'ranking') {
        throw Jmlis.error('CONFIG', '未知视频列表');
      }
      const page = Math.max(1, Math.floor(Number(r.page) || 1));
      if (page > 1 && !r.cursor) {
        throw Jmlis.error('CONFIG', '请按顺序加载视频列表');
      }
      const url = pageUrl(r.cursor || `${BASE}/rating`);
      return buildListResult(await siteRequest(this, url), page);
    },

    async search(req = {}) {
      const r = req && typeof req === 'object' ? req : {};
      const keyword = String(r.keyword || '').trim();
      const page = Math.max(1, Math.floor(Number(r.page) || 1));
      if (!keyword) return { items: [], page, hasNext: false };
      if (page > 1 && !r.cursor) {
        throw Jmlis.error('CONFIG', '请按顺序加载视频列表');
      }
      let pageData;
      if (page === 1) {
        const home = await siteRequest(this, `${BASE}/`);
        let targetForm = null;
        for (const form of home.doc.select('form')) {
          if (form.selectFirst('input[name="search_query[query]"]')) {
            targetForm = form;
            break;
          }
        }
        const actionHref = targetForm ? targetForm.attr('action') : '';
        const action = actionHref ? Jmlis.url.parse(actionHref, home.url) : null;
        if (!targetForm || !action) {
          throw Jmlis.error('PARSE', '站点搜索表单无效');
        }
        pageData = await siteRequest(this, action.href, { 'search_query[query]': keyword });
      } else {
        pageData = await siteRequest(this, pageUrl(r.cursor));
      }
      return buildListResult(pageData, page);
    },

    async detail(id) {
      const url = normalizeWorkId(id);
      if (!url) {
        throw Jmlis.error('NOT_FOUND', '影片编号无效');
      }
      const item = itemCache.get(url) || {};
      const authors = Array.isArray(item.authors)
        ? Array.from(new Set(
            item.authors
              .filter((name) => typeof name === 'string' && name.trim() && name.length <= 240)
              .map((name) => name.trim())
          ))
        : [];
      let title = typeof item.title === 'string' ? item.title.trim() : '';
      let cover = typeof item.cover === 'string' && mediaLink(item.cover, BASE) ? mediaLink(item.cover, BASE) : '';
      let description = typeof item.description === 'string' ? item.description.trim() : '';
      const u = Jmlis.url.parse(url);
      if ((!title || !cover || !description) && u && hostMatches(u.hostname, PLUGIN_DOMAINS)) {
        try {
          const page = await upstreamPage(this.http, url, PLUGIN_DOMAINS);
          const doc = await Jmlis.html.parse(page.body);
          if (!title) {
            const ogTitle = doc.selectFirst('meta[property="og:title"]');
            const titleEl = doc.selectFirst('title');
            title = unescapeEntities(Jmlis.utils.collapseWhitespace(
              (ogTitle ? ogTitle.attr('content') : '') ||
              (titleEl ? titleEl.text() : '')
            )).trim();
          }
          if (!cover) {
            const ogImg = doc.selectFirst('meta[property="og:image"]');
            cover = ogImg ? (mediaLink(ogImg.attr('content'), page.url) || '') : '';
          }
          if (!description) {
            const ogDesc = doc.selectFirst('meta[property="og:description"]') ||
              doc.selectFirst('meta[name="description"]');
            description = ogDesc
              ? unescapeEntities(Jmlis.utils.collapseWhitespace(ogDesc.attr('content'))).trim()
              : '';
          }
        } catch (e) {
          if (e && e.code === 'NOT_FOUND' && !title) throw e;
        }
      }
      if (!title) {
        let slug = '';
        if (u && u.pathname) {
          const parts = u.pathname.split('/').filter(Boolean);
          if (parts.length) {
            try { slug = decodeURIComponent(parts[parts.length - 1]).replace(/[-_]+/g, ' ').trim(); } catch (_) {}
          }
        }
        title = slug || url;
      }
      return {
        id: url,
        url,
        title,
        cover,
        coverAspect: 16 / 9,
        description,
        duration: typeof item.duration === 'string' ? item.duration : '',
        uploader: typeof item.uploader === 'string' ? item.uploader : '',
        authors,
        tags: authors.length
          ? [{ namespace: 'actor', label: '演员', tags: authors.map((name) => ({ name, keyword: name })) }]
          : [],
      };
    },

    async videos(id) {
      const target = resolveWebVideoTarget(id);
      const u = Jmlis.url.parse(target.url);
      if (!u) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      if (/^(?:www\.)?eporner\.com$/.test(u.hostname)) {
        return epornerVariants(this.http, target.url);
      }
      const profile = upstreamProfile(u.href);
      if (!profile) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      const out = await indexedVariants(this.http, u.href, profile);
      if (!out.length) {
        throw Jmlis.error('PARSE', '此影片暂无可用播放地址');
      }
      out.sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
      out[0].preferred = true;
      return out;
    },

    async webVideo(id) {
      return resolveWebVideoTarget(id);
    },
  });
})();
