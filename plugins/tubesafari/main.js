/* TubeSafari：聚合索引，已验证上游使用原生媒体，其余保留网页播放目标 */
(() => {
  const BASE = 'https://tubesafari.com';
  const MAX_HTML_BYTES = 4 * 1024 * 1024;
  const VALID_SORTS = ['best', 'new'];
  const SORT_OPTIONS = [
    { value: 'best', label: '相关度' },
    { value: 'new', label: '最新' },
  ];
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_MAP = Object.create(null);
  for (let i = 0; i < B64_CHARS.length; i++) B64_MAP[B64_CHARS[i]] = i;

  const KVS_OBF_MAP = {
    'Ѕ': 'S', 'І': 'I', 'Ј': 'J', 'А': 'A', 'В': 'B', 'Е': 'E',
    'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C',
    'Х': 'X', ',': '/', '.': '+', '~': '=',
  };

  const itemCache = Jmlis.utils.lruMap(120);

  function isOk(res) {
    return Boolean(res && typeof res.status === 'number' && res.status >= 200 && res.status < 300);
  }

  function validId(id) {
    const s = String(id == null ? '' : id).trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(s)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return s;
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

  function mediaLink(value, base) {
    if (typeof value !== 'string' || value.length > 16384) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    const u = Jmlis.url.parse(trimmed, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHost(u.hostname)) return null;
    u.hash = '';
    return u.href;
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

  async function getPage(http, url) {
    const res = await http.get(url, { timeout: 30000 });
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '影片不存在', { statusCode: 404 });
    }
    if (!isOk(res)) {
      throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > MAX_HTML_BYTES) {
      throw Jmlis.error('PARSE', '影片页面过大');
    }
    const doc = await Jmlis.html.parse(body);
    return { body, doc };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const card of doc.select('.vid_li')) {
      const a = card.selectFirst('.video_title a[href]');
      if (!a) continue;
      const u = Jmlis.url.parse(a.attr('href'), BASE);
      if (!u || u.origin !== BASE || u.pathname !== '/video') continue;
      let id;
      try {
        id = validId(u.searchParams.get('id') || '');
      } catch (_) {
        continue;
      }
      const title = a.text();
      if (!title || seen.has(id)) continue;
      const img = card.selectFirst('img');
      const rawCover = img ? (img.attr('data-src') || img.attr('src')) : '';
      const durEl = card.selectFirst('.video_length');
      seen.add(id);
      const item = {
        id,
        title,
        cover: mediaLink(rawCover) || '',
        coverAspect: 16 / 9,
        duration: durEl ? durEl.text() : '',
        url: `${BASE}/video?id=${encodeURIComponent(id)}`,
      };
      itemCache.set(id, item);
      items.push(item);
    }
    return items;
  }

  async function listing(http, keyword, req, isFeed, category) {
    const r = req && typeof req === 'object' ? req : {};
    const page = Math.max(1, Math.floor(Number(r.page) || 1));
    if (!Number.isSafeInteger(page) || page > 100000) {
      throw Jmlis.error('CONFIG', '视频列表地址无效');
    }
    const sort = String((r.filters && r.filters.sort) || 'best');
    if (!VALID_SORTS.includes(sort)) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    if (page === 1 && !isFeed) {
      const url = category
        ? `${BASE}/search/${category}`
        : `${BASE}/search?query=${encodeURIComponent(keyword)}&sort=${sort}`;
      const { doc } = await getPage(http, url);
      const items = parseCards(doc);
      const hasNext = Boolean(doc.selectFirst('.more_videos')) && items.length > 0;
      return { items, page, hasNext };
    }
    const qs = Jmlis.url.buildQuery({
      method: 'search',
      query: keyword,
      sort,
      page: String(page - 1),
    });
    const { body } = await getPage(http, `${BASE}/api?${qs}`);
    let data;
    try {
      data = JSON.parse(body);
    } catch (_) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    if (!data || typeof data.html !== 'string' || !Number.isFinite(Number(data.results_remaining))) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    const items = parseCards(await Jmlis.html.parse(data.html));
    return {
      items,
      page,
      hasNext: Number(data.results_remaining) > 0 && items.length > 0,
    };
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
    for (const entry of candidates.slice(0, 8)) {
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
            master ? { quality: 0, label: 'HLS' } : {},
            { headers }
          ));
        }
      } catch (e) {
        if (!e || !['HTTP', 'NETWORK', 'TIMEOUT', 'NOT_FOUND'].includes(e.code)) throw e;
        if (!failure) failure = e;
      }
    }
    if (!out.length && failure) throw failure;
    return out;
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

  async function videoFileVariants(http, base, id) {
    const baseParsed = Jmlis.url.parse(base);
    const r = await upstreamPage(
      http,
      `${base}/api/videofile.php?video_id=${encodeURIComponent(id)}&lifetime=8640000`,
      baseParsed ? [baseParsed.hostname] : []
    );
    let data;
    try {
      data = JSON.parse(r.body);
    } catch (_) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    if (!Array.isArray(data)) {
      throw Jmlis.error('PARSE', '成人视频详情解析失败');
    }
    const candidates = [];
    for (const entry of data.slice(0, 16)) {
      const url = mediaLink(decodeVideoFile(entry && entry.video_url), base);
      const format = Array.isArray(entry && entry.format) ? entry.format[0] : (entry && entry.format);
      if (!url || !['.mp4', '_hq.mp4', '_sd.mp4', '_lq.mp4'].includes(format)) continue;
      const rank = format === '_hq.mp4' ? 3 : format === '.mp4' ? 2 : 1;
      candidates.push({
        url,
        quality: 0,
        rank,
        label: format === '_hq.mp4' ? '高清' : format === '.mp4' ? 'MP4' : '标清',
      });
    }
    candidates.sort((a, b) => b.rank - a.rank);
    return upstreamVariants(
      http,
      candidates.map((item) => ({ url: item.url, quality: item.quality, label: item.label })),
      { Referer: `${base}/` }
    );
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
    const add = (value, quality) => {
      const deciphered = decipherXh(value);
      const url = mediaLink(deciphered);
      if (!url || out.some((x) => x.url === url)) return;
      const format = /\.m3u8(?:[/?]|$)/.test(deciphered) ? 'hls' : 'mp4';
      out.push({
        url,
        quality,
        format,
        label: quality ? `${quality}P` : format.toUpperCase(),
      });
    };
    const h264List = sources && sources.standard && Array.isArray(sources.standard.h264)
      ? sources.standard.h264
      : [];
    for (const entry of h264List) {
      if (!entry) continue;
      const quality = parseInt(entry.quality, 10) || 0;
      if (entry.url) add(entry.url, quality);
      if (entry.fallback) add(entry.fallback, quality);
    }
    if (sources && sources.hls && sources.hls.url) {
      const url = mediaLink(decipherXh(sources.hls.url));
      if (url && !out.some((x) => x.url === url)) {
        out.push({ url, quality: 0, format: 'hls', label: 'HLS' });
      }
    }
    const hls = out.filter((x) => x.format === 'hls');
    return upstreamVariants(http, hls.length ? hls : out, {});
  }

  function playerData(html) {
    const match = /\bvar\s+flashvars(?:_\d+)?\s*=\s*(?=\{)/.exec(html);
    if (!match) return null;
    const start = match.index + match[0].length;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') {
        quoted = true;
      } else if (c === '{') {
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, i + 1)); } catch (_) { return null; }
        }
      }
    }
    return null;
  }

  async function resolveWebVideo(http, id) {
    const vid = validId(id);
    const pageUrl = `${BASE}/video?id=${encodeURIComponent(vid)}`;
    const response = await http.get(pageUrl, { timeout: 30000, followRedirects: false });
    if (response.status === 404) {
      throw Jmlis.error('NOT_FOUND', '影片不存在', { statusCode: 404 });
    }
    let target = '';
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      target = responseHeader(response, 'location');
    } else {
      if (!isOk(response)) {
        throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: response.status });
      }
      const body = String(response.body || '');
      if (body.length > MAX_HTML_BYTES) {
        throw Jmlis.error('PARSE', '影片页面过大');
      }
      const doc = await Jmlis.html.parse(body);
      const iframe = doc.selectFirst('iframe#video2[src][allowfullscreen]');
      target = iframe ? iframe.attr('src') : '';
    }
    if (!target) {
      throw Jmlis.error('PARSE', '播放器地址暂不可用');
    }
    const url = Jmlis.url.parse(target, BASE);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || !isPublicHost(url.hostname)) {
      throw Jmlis.error('PARSE', '播放器地址无效');
    }
    const redirects = {
      'xh.partners': ['xhamster.com', 'xhsocial.com'],
      'xh.video': ['xhamster.com', 'xhsocial.com'],
      'xhamster.com': ['xhsocial.com'],
      'videotxxx.com': ['txxx.me'],
      'videopornl.com': ['pornl.com'],
    };
    return {
      url: url.href,
      navigationDomains: [url.hostname].concat(redirects[url.hostname] || []),
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'tubesafari',
    name: 'TubeSafari',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#21B7B5',
    description: '综合成人视频搜索，常见来源优先原生播放，其他来源使用网页播放',
    homepage: BASE,
    domains: [
      'tubesafari.com', 'xhcdn.com', 'nv7s.com', 'others-cdn.com', 'txxx.tube', 'phncdn.com',
      'pornl.com', 'videopornl.com', 'txxx.me', 'videotxxx.com',
      'pornhub.com', 'xvideos.com',
      'xhamster.com', 'xh.partners', 'xh.video', 'xhsocial.com',
    ],
    network: { mode: 'native', vpnHint: true },
    media: {
      mode: 'native',
      origin: BASE,
      referrerDomains: ['pornhub.com', 'txxx.me', 'pornl.com'],
    },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['tubesafari\\.com/video\\?(?:[^#\\s]*&)?id=([a-zA-Z0-9_-]+)(?:[&#]|$)'],
    idPattern: '^([a-zA-Z0-9_-]{1,128})$',
    defaultFeed: 'popular',
    searchHint: '搜索作品名或标签',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'popular', label: '热门', layout: 'grid', pagination: 'paged' },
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
    searchFilters: [
      { key: 'sort', label: '排序', default: 'best', options: SORT_OPTIONS },
    ],

    async filterOptions(req) {
      const r = req && typeof req === 'object' ? req : {};
      if (r.scope !== 'feed' || r.feed !== 'categories' || r.filter !== 'category') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const { doc } = await getPage(this.http, `${BASE}/categories`);
      const values = new Map([['', '全部']]);
      for (const a of doc.select('a.vid[href]')) {
        const u = Jmlis.url.parse(a.attr('href'), BASE);
        if (!u || u.origin !== BASE) continue;
        const m = /^\/search\/([a-z0-9-]+)$/.exec(u.pathname);
        const label = a.text();
        if (m && label) values.set(m[1], label);
      }
      if (values.size < 2) {
        throw Jmlis.error('PARSE', '分类列表解析失败');
      }
      return Array.from(values.entries()).map(([value, label]) => ({ value, label }));
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req && req.options && req.options.category) || '');
        if (category && !/^[a-z0-9-]{1,100}$/.test(category)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        return listing(this.http, category.replace(/-/g, ' '), req, !category, category);
      }
      if (key !== 'popular') {
        throw Jmlis.error('CONFIG', '未知视频列表');
      }
      return listing(this.http, '', req, true, '');
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      return listing(this.http, keyword, req, false, '');
    },

    async detail(id) {
      const vid = validId(id);
      const url = `${BASE}/video?id=${encodeURIComponent(vid)}`;
      const item = itemCache.get(vid) || {};
      let title = typeof item.title === 'string' && item.title ? item.title : '';
      let cover = typeof item.cover === 'string' && mediaLink(item.cover) ? mediaLink(item.cover) : '';
      if (!title || !cover) {
        try {
          const { doc } = await getPage(this.http, url);
          if (!title) {
            const ogTitle = doc.selectFirst('meta[property="og:title"]');
            const h1 = doc.selectFirst('h1');
            const titleEl = doc.selectFirst('title');
            title = (ogTitle ? ogTitle.attr('content') : '') ||
              (h1 ? h1.text() : '') ||
              (titleEl ? titleEl.text() : '');
            title = Jmlis.utils.collapseWhitespace(title);
          }
          if (!cover) {
            const ogImg = doc.selectFirst('meta[property="og:image"]');
            cover = ogImg ? (mediaLink(ogImg.attr('content')) || '') : '';
          }
        } catch (_) {}
      }
      return {
        id: vid,
        url,
        title: title || vid,
        cover,
        coverAspect: 16 / 9,
        duration: typeof item.duration === 'string' ? item.duration : '',
        tags: [],
        authors: [],
      };
    },

    async videos(id) {
      const target = await resolveWebVideo(this.http, id);
      const u = Jmlis.url.parse(target.url);
      if (!u) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      const xhDomains = ['xh.partners', 'xh.video', 'xhamster.com', 'xhsocial.com'];
      if (upstreamUrl(u.href, xhDomains)) {
        const out = await xhVariants(this.http, await upstreamPage(this.http, u.href, xhDomains), xhDomains);
        if (!out.length) {
          throw Jmlis.error('PARSE', '此影片暂无可用播放地址');
        }
        out.sort((a, b) => b.quality - a.quality);
        out[0].preferred = true;
        return out;
      }

      const files = [
        { pages: ['videopornl.com', 'pornl.com'], base: 'https://pornl.com' },
        { pages: ['videotxxx.com', 'txxx.me'], base: 'https://txxx.me' },
      ];
      const family = files.find((f) => upstreamUrl(u.href, f.pages));
      if (family) {
        const m = /^\/(?:embed|videos?)\/(\d+)(?:\/|$)/.exec(u.pathname);
        if (!m) {
          throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
        }
        const out = await videoFileVariants(this.http, family.base, m[1]);
        if (!out.length) {
          throw Jmlis.error('PARSE', '此影片暂无可用播放地址');
        }
        out.sort((a, b) => b.quality - a.quality);
        out[0].preferred = true;
        return out;
      }

      const isXvideos = /^(?:www\.)?xvideos\.com$/.test(u.hostname) && /^\/embedframe\/[a-z0-9]+$/.test(u.pathname);
      const isPornhub = /^(?:www\.)?pornhub\.com$/.test(u.hostname) && /^\/embed\/[a-z0-9]+$/.test(u.pathname);
      if (!isXvideos && !isPornhub) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }

      const response = await this.http.get(u.href, { followRedirects: false, timeout: 30000 });
      if (response.status === 404) {
        throw Jmlis.error('NOT_FOUND', '影片不存在', { statusCode: 404 });
      }
      if (!isOk(response)) {
        throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: response.status });
      }
      const html = String(response.body || '');
      if (html.length > MAX_HTML_BYTES) {
        throw Jmlis.error('PARSE', '影片页面过大');
      }

      const out = [];
      if (isXvideos) {
        for (const [method, label] of [['setVideoUrlHigh', '高清'], ['setVideoUrlLow', '标清']]) {
          const m = new RegExp(`html5player\\.${method}\\(['"]([^'"\\s]+)['"]\\)`).exec(html);
          const url = m ? mediaLink(m[1].replace(/\\\//g, '/')) : null;
          if (url && !out.some((x) => x.url === url)) {
            out.push({ url, quality: 0, label, format: 'mp4' });
          }
        }
      } else {
        const data = playerData(html);
        const defs = data && Array.isArray(data.mediaDefinitions) ? data.mediaDefinitions : [];
        for (const entry of defs) {
          const url = mediaLink(entry && entry.videoUrl);
          const parsedUrl = url ? Jmlis.url.parse(url) : null;
          const quality = Number(entry && entry.quality) || 0;
          if (!entry || entry.format !== 'hls' || !parsedUrl || !parsedUrl.pathname.endsWith('.m3u8')) continue;
          if (out.some((x) => x.url === url)) continue;
          out.push({
            url,
            quality,
            label: quality ? `${quality}P` : 'HLS',
            format: 'hls',
            headers: { Referer: 'https://www.pornhub.com/' },
          });
        }
        out.sort((a, b) => b.quality - a.quality);
      }

      if (!out.length) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      out[0].preferred = true;
      return out;
    },

    async webVideo(id) {
      return resolveWebVideo(this.http, id);
    },
  });
})();
