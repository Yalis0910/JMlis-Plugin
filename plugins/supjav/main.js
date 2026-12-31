(() => {
  const BASE = 'https://supjav.com';
  const RESOLVER_ORIGIN = 'https://lk1.supremejav.com';
  const CATALOG_LEAF_RE = /^\/zh\/category\/[a-zA-Z0-9_%+-]+\/?$/;
  const CATALOG_INDEX_RE = /^\/zh\/category\/?$/;
  const ID_RE = /^[0-9]{1,12}$/;
  const CATEGORY_FILTER_RE = /^\/zh\/(?:category|tag)\/[a-zA-Z0-9_%+-]+(?:\/[a-zA-Z0-9_%+-]+)?\/?$/;
  const LINES = ['VAS', 'EVS', 'FST', 'LUC', 'VOE'];
  const FEED_ROUTES = {
    hot: ['/zh/popular', 'week'],
    'today-hot': ['/zh/popular', 'day'],
    'monthly-hot': ['/zh/popular', 'month'],
    new: ['/zh', ''],
    chinese: ['/zh/category/chinese-subtitles', ''],
    uncensored: ['/zh/category/uncensored-jav', ''],
  };
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  let categoryCache = null;

  function isChallengeHtml(body) {
    return /just a moment|cf-browser-verification|challenge-running/i.test(String(body || ''));
  }

  function isPublicHttpsUrl(raw, base = BASE, pathRe = null) {
    const u = Jmlis.url.parse(String(raw || '').trim(), base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = String(u.hostname || '').toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return null;
    if (pathRe && !pathRe.test(u.pathname)) return null;
    return u;
  }

  // Pure JS latin1 base64 decode (safe for QuickJS without atob and preserves raw byte values for -3 shift).
  function b64DecodeLatin1(input) {
    const clean = String(input || '').replace(/[^A-Za-z0-9+/=]/g, '');
    let out = '';
    for (let i = 0; i < clean.length; i += 4) {
      const c1 = B64_CHARS.indexOf(clean.charAt(i));
      const c2 = B64_CHARS.indexOf(clean.charAt(i + 1));
      const ch3 = clean.charAt(i + 2);
      const ch4 = clean.charAt(i + 3);
      const c3 = ch3 === '=' ? -1 : B64_CHARS.indexOf(ch3);
      const c4 = ch4 === '=' ? -1 : B64_CHARS.indexOf(ch4);
      if (c1 < 0 || c2 < 0) break;
      out += String.fromCharCode(((c1 << 2) | (c2 >> 4)) & 0xff);
      if (c3 >= 0) out += String.fromCharCode((((c2 & 15) << 4) | (c3 >> 2)) & 0xff);
      if (c4 >= 0) out += String.fromCharCode((((c3 & 3) << 6) | c4) & 0xff);
    }
    return out;
  }

  function validId(id) {
    const value = String(id || '').trim();
    if (!ID_RE.test(value)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return value;
  }

  function editionBadge(title, labels = '') {
    const text = String(title || '') + ' ' + String(labels || '');
    const parts = [];
    if (/无码破解|無碼破解|reducing-mosaic/i.test(text)) parts.push('无码破解');
    else if (/无码|無碼|uncensored-jav/i.test(text)) parts.push('无码');
    if (/中文字幕|chinese-subtitles/i.test(text)) parts.push('中字');
    else if (/英文字幕|english-subtitles/i.test(text)) parts.push('英字');
    return parts.join(' ');
  }

  async function getPage(ctx, path, params = {}) {
    const res = await ctx.http.get(`${BASE}${path}`, { params });
    const body = String(res.body || '');
    if (res.status === 403 && isChallengeHtml(body)) {
      throw Jmlis.error('CLOUDFLARE', '需要完成 Cloudflare 安全验证');
    }
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    const doc = await Jmlis.html.parse(body);
    if (doc.selectFirst('.e404')) throw Jmlis.error('NOT_FOUND', '影片不存在');
    return { html: body, doc };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const card of doc.select('div.post')) {
      const a = card.selectFirst('h3 a[href]');
      const img = card.selectFirst('img.thumb');
      const m = a && /^https:\/\/supjav\.com\/(?:zh\/)?([0-9]{1,12})\.html$/.exec(a.attr('href') || '');
      const title = a ? Jmlis.utils.collapseWhitespace(a.text()) : '';
      const coverUrl = img ? isPublicHttpsUrl(img.attr('data-original') || img.attr('src') || '') : null;
      if (!m || !title || !coverUrl || seen.has(m[1])) continue;
      seen.add(m[1]);
      const badge = editionBadge(title);
      const item = {
        id: m[1],
        title,
        cover: coverUrl.href,
        coverAspect: 320 / 216,
        mediaType: 'video',
      };
      if (badge) item.badge = badge;
      items.push(item);
    }
    return items;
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
    collect((await getPage(ctx, '/zh')).doc);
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
    const pagePath = path.replace(/\/$/, '') + (page > 1 ? '/page/' + page + '/' : '/');
    const { doc } = await getPage(ctx, pagePath, params);
    let totalPages = page;
    for (const a of doc.select('.pagination a[href], .wp-pagenavi a[href]')) {
      const m = /\/page\/(\d+)(?:\/|[?#]|$)/.exec(a.attr('href') || '');
      if (m) totalPages = Math.max(totalPages, Number(m[1]));
    }
    return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
  }

  function decodeLiteral(value) {
    return String(value || '').replace(/\\(u[0-9a-f]{4}|x[0-9a-f]{2}|[\\'"nrt])/gi, (_, e) => {
      if (e[0] === 'u' || e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
      return ({ n: '\n', r: '\r', t: '\t' })[e] || e;
    });
  }

  function packedMedia(html) {
    if (html.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    const out = [];
    const packed = /\}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/g;
    let m;
    while ((m = packed.exec(html)) !== null) {
      const radix = Number(m[2]);
      const count = Number(m[3]);
      if (radix < 2 || radix > 62 || count > 10000) continue;
      const words = decodeLiteral(m[4]).split('|');
      const dictionary = new Map();
      const encode = (n) => (n < radix
        ? (n > 35 ? String.fromCharCode(n + 29) : n.toString(36))
        : encode(Math.floor(n / radix)) + encode(n % radix));
      for (let i = 0; i < count; i++) {
        if (words[i]) dictionary.set(encode(i), words[i]);
      }
      out.push(decodeLiteral(m[1]).replace(/\b[0-9a-zA-Z]+\b/g, (w) => dictionary.get(w) || w));
    }
    return out;
  }

  async function lineGet(ctx, url, options = {}) {
    const res = await ctx.http.get(url, Object.assign({ timeout: 20000 }, options));
    const body = String(res.body || '');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
    return { status: res.status, headers: res.headers || {}, body, url: res.url || url };
  }

  async function linePost(ctx, url, options = {}) {
    const res = await ctx.http.post(url, Object.assign({ timeout: 20000 }, options));
    const body = String(res.body || '');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
    return { status: res.status, headers: res.headers || {}, body, url: res.url || url };
  }

  async function resolveEmbed(ctx, token) {
    const resolver = `${RESOLVER_ORIGIN}/supjav.php?l=${token}`;
    const { body } = await lineGet(ctx, resolver, { headers: { Referer: `${BASE}/` } });
    const olid = /var\s+OLID\s*=\s*'([a-zA-Z0-9]{32,512})'\s*;\s*OLID\s*=\s*OLID\.split\(''\)\.reverse\(\)\.join\(''\)/.exec(body);
    if (!olid || !/src="\?c='\s*\+\s*OLID/.test(body)) {
      throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
    }
    const rev = olid[1].split('').reverse().join('');
    const jump = await ctx.http.get(`${RESOLVER_ORIGIN}/supjav.php?c=${rev}`, {
      followRedirects: false,
      timeout: 20000,
      headers: { Referer: resolver },
    });
    const loc = (jump.headers && (jump.headers.location || jump.headers.Location)) || '';
    const target = jump.status >= 300 && jump.status < 400
      ? isPublicHttpsUrl(loc, resolver, /^\/(?:e|embed)\/[a-zA-Z0-9]{6,64}\/?$/)
      : null;
    if (!target) throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
    return target;
  }

  function voeConfig(html) {
    const m = /<script type="application\/json">\s*(\["[^"<]{16,1048576}"\])\s*<\/script>/.exec(html);
    if (!m) return null;
    try {
      let value = JSON.parse(m[1])[0].replace(/[a-zA-Z]/g, (c) => {
        const base = c <= 'Z' ? 65 : 97;
        return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
      });
      for (const mark of ['@$', '^^', '~@', '%?', '*~', '!!', '#&']) {
        value = value.split(mark).join('');
      }
      const decoded1 = b64DecodeLatin1(value);
      let shifted = '';
      for (let i = decoded1.length - 1; i >= 0; i--) {
        shifted += String.fromCharCode((decoded1.charCodeAt(i) - 3) & 0xff);
      }
      return JSON.parse(b64DecodeLatin1(shifted));
    } catch (_) {
      return null;
    }
  }

  async function resolveLine(ctx, name, token) {
    const embed = await resolveEmbed(ctx, token);
    const mediaRe = /\.(?:m3u8|mp4)$/i;
    const headers = { Referer: `${RESOLVER_ORIGIN}/` };
    const toEntry = (u, extraHeaders) => ({
      url: u.href,
      line: name,
      format: /\.mp4$/i.test(u.pathname) ? 'mp4' : 'hls',
      headers: extraHeaders || headers,
    });
    if (name === 'VAS') {
      const vasHeaders = { Referer: embed.href };
      const response = await linePost(ctx, `${embed.origin}/api/stream`, {
        headers: { Referer: embed.href, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ filecode: embed.pathname.split('/')[2], device: 'android', codecs: [] }),
      });
      let data = null;
      try { data = JSON.parse(response.body); } catch (_) {}
      const url = isPublicHttpsUrl(data && data.streaming_url, embed.href, mediaRe);
      return url ? [toEntry(url, vasHeaders)] : [];
    }
    let page = await lineGet(ctx, embed.href, { headers });
    const pageHeaders = { Referer: `${page.url}` };
    if (name === 'VOE') {
      let config = voeConfig(page.body);
      if (!config) {
        const re = /window\.location\.href\s*=\s*'([^'\s]{1,512})'/g;
        let match;
        let next = null;
        while ((match = re.exec(page.body)) !== null) {
          const cand = isPublicHttpsUrl(match[1], page.url, /^\/e\/[a-zA-Z0-9]{6,64}\/?$/);
          if (cand) { next = cand; break; }
        }
        if (!next) return [];
        page = await lineGet(ctx, next.href, { headers });
        config = voeConfig(page.body);
      }
      const url = isPublicHttpsUrl(config && config.source, page.url, mediaRe);
      if (url) return [toEntry(url, { Referer: page.url })];
      const mp4Url = isPublicHttpsUrl(config && config.direct_access_url, page.url, mediaRe);
      return mp4Url ? [toEntry(mp4Url, { Referer: page.url })] : [];
    }
    const entries = [];
    const seen = new Set();
    const mediaFindRe = /https:\/\/[^'"\s\\]+?\.(?:m3u8|mp4)(?:\?[^'"\s\\]*)?/gi;
    for (const payload of packedMedia(page.body)) {
      let m;
      while ((m = mediaFindRe.exec(payload)) !== null) {
        const u = isPublicHttpsUrl(m[0], page.url, mediaRe);
        if (u && !seen.has(u.href)) {
          seen.add(u.href);
          entries.push(toEntry(u, pageHeaders));
        }
      }
      mediaFindRe.lastIndex = 0;
    }
    return entries.slice(0, 4);
  }

  const DECLARED_DOMAINS = [
    'supjav.com', 'lk1.supremejav.com',
    'voe.sx', 'streamtape.com', 'filemoon.sx', 'doodstream.com',
    'mixdrop.ag', 'turbovidhls.com', 'javclan.com', 'stbhg.click',
    'mycloudz.cc', 'fsvid.lol', 'luluvdo.com', 'vidhidepro.com',
    'earnvids.com', 'smoothpre.com',
  ];

  function isInDeclaredDomains(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    return DECLARED_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
  }

  function parseMasterVariants(text, masterUrl) {
    if (!/^\uFEFF?#EXTM3U/.test(text) || !/#EXT-X-STREAM-INF/i.test(text)) return null;
    const lines = text.replace(/\r/g, '').split('\n');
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
    return [...byQuality.values()].sort((a, b) => b.quality - a.quality);
  }

  async function probePlayable(ctx, entry) {
    const url = entry.url;
    const reqHeaders = Object.assign({ Referer: `${RESOLVER_ORIGIN}/` }, entry.headers || {});
    const initial = Jmlis.url.parse(url);
    if (!initial || !isInDeclaredDomains(initial.hostname)) {
      return { ...entry, headers: reqHeaders, variants: null };
    }
    if (entry.format === 'mp4') {
      const res = await ctx.http.get(url, {
        timeout: 15000,
        headers: Object.assign({}, reqHeaders, { Range: 'bytes=0-15' }),
      });
      if (res.status === 200 || res.status === 206) {
        return { ...entry, headers: reqHeaders, variants: null };
      }
      throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
    }
    const readPlaylist = async (target) => {
      const res = await ctx.http.get(target, { timeout: 15000, headers: reqHeaders });
      if (res.status < 200 || res.status >= 300) {
        throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
      }
      const body = String(res.body || '');
      return /^\uFEFF?#EXTM3U/.test(body) ? body : '';
    };
    const firstUri = (text) => text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    let playlist = url;
    let text = await readPlaylist(url);
    let variants = null;
    if (/#EXT-X-STREAM-INF/.test(text)) {
      variants = parseMasterVariants(text, playlist);
      const sub = firstUri(text);
      if (!sub) return null;
      const subUrl = Jmlis.url.parse(sub, playlist);
      if (!subUrl) return null;
      if (!isInDeclaredDomains(subUrl.hostname)) {
        return { ...entry, headers: reqHeaders, variants };
      }
      playlist = subUrl.href;
      text = await readPlaylist(playlist);
    }
    const segment = /#EXTINF/.test(text) && firstUri(text);
    if (!segment) return null;
    const segUrl = Jmlis.url.parse(segment, playlist);
    if (!segUrl) return null;
    if (!isInDeclaredDomains(segUrl.hostname)) {
      return { ...entry, headers: reqHeaders, variants };
    }
    const res = await ctx.http.get(segUrl.href, {
      timeout: 15000,
      headers: Object.assign({}, reqHeaders, { Range: 'bytes=0-15' }),
    });
    if (res.status === 200 || res.status === 206) {
      return { ...entry, headers: reqHeaders, variants };
    }
    throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'supjav',
    name: 'SupJav',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'jav',
    language: 'zh',
    color: '#F59E0B',
    description: 'JAV 视频，支持热门、中文字幕、无码分类、搜索与多线路 HLS 播放（需过盾）',
    homepage: BASE,
    domains: DECLARED_DOMAINS,
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['supjav\\.com/(?:(?:zh|en|ja)/)?([0-9]{1,12})\\.html(?:[?#]|$)'],
    idPattern: '^[0-9]{1,12}$',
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
    defaultFeed: 'hot',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'hot', label: '本周热门', layout: 'grid', pagination: 'paged' },
      { key: 'today-hot', label: '今日热门', layout: 'grid', pagination: 'paged' },
      { key: 'monthly-hot', label: '本月热门', layout: 'grid', pagination: 'paged' },
      { key: 'new', label: '最近更新', layout: 'grid', pagination: 'paged' },
      { key: 'chinese', label: '中文字幕', layout: 'grid', pagination: 'paged' },
      { key: 'uncensored', label: '无码', layout: 'grid', pagination: 'paged' },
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

    async filterOptions(req = {}) {
      if (req.filter !== 'category') throw Jmlis.error('CONFIG', '筛选参数无效');
      const rows = await categoryDirectory(this);
      return [{ value: '', label: '全部' }, ...rows];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (!category) return this.feed('hot', req);
        const choices = await this.filterOptions({ filter: 'category', values: req.options || {} });
        if (!choices.some((o) => o.value === category)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        return listing(this, category, req);
      }
      const route = FEED_ROUTES[key];
      if (!route) throw Jmlis.error('CONFIG', '未知视频列表');
      return listing(this, route[0], req, route[1] ? { sort: route[1] } : {});
    },

    async search(req = {}) {
      const category = (req.filters || {}).category;
      if (typeof category === 'string' && CATEGORY_FILTER_RE.test(category)) {
        return listing(this, category, req);
      }
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      return listing(this, '/zh', req, { s: keyword });
    },

    async detail(value) {
      const id = validId(value);
      const { doc } = await getPage(this, `/zh/${id}.html`);
      const h1 = doc.selectFirst('.archive-title h1');
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      if (!title) throw Jmlis.error('NOT_FOUND', '影片不存在');

      const img = doc.selectFirst('.video-wrap img.img') || doc.selectFirst('img.img');
      const coverUrl = img ? isPublicHttpsUrl(img.attr('src') || img.attr('data-original') || '') : null;
      const groupOrder = ['actress', 'maker', 'series', 'genre', 'tag'];
      const groupLabels = {
        actress: '女优',
        maker: '厂商',
        series: '系列',
        genre: '类型',
        tag: '标签',
      };
      const buckets = { actress: [], maker: [], series: [], genre: [], tag: [] };
      const seenCats = new Set();
      const authors = [];
      let firstActressPath = '';
      for (const a of doc.select('.post-meta .tags a[href], .post-meta .cats a[href]')) {
        const m = /^https:\/\/supjav\.com(\/zh\/(?:category|tag)\/[a-zA-Z0-9_%+-]+(?:\/[a-zA-Z0-9_%+-]+)?\/?)$/.exec(a.attr('href') || '');
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!m || !name) continue;
        const path = m[1];
        if (seenCats.has(path)) continue;
        seenCats.add(path);
        let groupKey = 'genre';
        if (path.includes('/category/cast/')) {
          groupKey = 'actress';
          authors.push(name);
          if (!firstActressPath) firstActressPath = path;
        } else if (path.includes('/category/maker/')) {
          groupKey = 'maker';
        } else if (path.includes('/category/series/')) {
          groupKey = 'series';
        } else if (path.startsWith('/zh/tag/')) {
          groupKey = 'tag';
        }
        buckets[groupKey].push({ name, keyword: '', filters: { category: path } });
      }
      const tags = groupOrder
        .filter((k) => buckets[k].length > 0)
        .map((k) => ({ namespace: k, label: groupLabels[k], tags: buckets[k] }));
      const parts = doc.select('.cd-server').length;
      const chapters = parts > 1
        ? Array.from({ length: Math.min(parts, 99) }, (_, i) => ({ id: String(i + 1), title: `CD ${i + 1}`, mediaType: 'video' }))
        : null;
      const detail = {
        id,
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url: `${BASE}/zh/${id}.html`,
        authors,
        chapters,
        singleChapterId: chapters ? undefined : id,
        mediaType: 'video',
        tags,
        related: parseCards(doc).filter((i) => i.id !== id),
      };
      if (firstActressPath) {
        detail.authorSearch = { filters: { category: firstActressPath } };
      }
      return detail;
    },

    async related(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (page > 1) return { items: [], page, hasNext: false };
      const { doc } = await getPage(this, `/zh/${id}.html`);
      return { items: parseCards(doc).filter((i) => i.id !== id), page, hasNext: false };
    },

    async videos(value, chapterId = '_') {
      const id = validId(value);
      const { doc } = await getPage(this, `/zh/${id}.html`);
      const parts = doc.select('.cd-server');
      const rawPart = chapterId == null || chapterId === '' || chapterId === '_' || chapterId === id ? '_' : String(chapterId);
      const part = rawPart === '_' ? 1 : (/^[1-9][0-9]?$/.test(rawPart) ? Number(rawPart) : 0);
      const scope = parts.length ? parts[part - 1] : (part === 1 ? doc : null);
      if (!scope) throw Jmlis.error('NOT_FOUND', '影片不存在');

      const tokens = new Map();
      for (const a of scope.select('a.btn-server[data-link]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        const token = a.attr('data-link') || '';
        if (LINES.includes(name) && /^[a-zA-Z0-9]{32,512}$/.test(token) && !tokens.has(name)) {
          tokens.set(name, token);
        }
      }
      if (!tokens.size) throw Jmlis.error('UNSUPPORTED', '此影片没有可解析的播放线路');

      const names = LINES.filter((n) => tokens.has(n));
      const found = names.map(() => []);
      const failures = names.map(() => []);
      const tasks = names.map(async (name, i) => {
        try {
          const candidates = (await resolveLine(this, name, tokens.get(name))).filter(Boolean);
          const results = await Promise.all(candidates.map(async (entry, j) => {
            try { return await probePlayable(this, entry); }
            catch (err) { failures[i][j] = err; return null; }
          }));
          found[i] = results.filter(Boolean);
        } catch (err) {
          failures[i].push(err);
        }
      });

      const allTasks = Promise.all(tasks);
      if (typeof setTimeout === 'function') {
        await Promise.race([allTasks, new Promise((resolve) => setTimeout(resolve, 12000))]);
      } else {
        await allTasks;
      }
      let snapshot = found.map((arr) => arr.slice());
      if (!snapshot.some((entries) => entries.length)) {
        await allTasks;
        snapshot = found.map((arr) => arr.slice());
      }

      const deduped = [];
      const seenUrls = new Set();
      for (const entry of snapshot.flat()) {
        if (!entry || !entry.url || seenUrls.has(entry.url)) continue;
        seenUrls.add(entry.url);
        deduped.push(entry);
      }
      if (!deduped.length) {
        const failure = failures.map((arr) => arr.slice()).flat().find((err) => err && err.code !== 'UNSUPPORTED');
        if (failure) throw failure;
        throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
      }

      const wanted = Number(this.settings && this.settings.quality) || 1080;
      const sources = [];
      for (const entry of deduped) {
        if (Array.isArray(entry.variants) && entry.variants.length) {
          const preferredQ = (entry.variants.find((v) => v.quality <= wanted) || entry.variants[entry.variants.length - 1]).quality;
          for (const v of entry.variants) {
            sources.push({
              url: v.url,
              quality: String(v.quality),
              label: `${entry.line} ${v.quality}P`,
              format: 'hls',
              preferred: v.quality === preferredQ,
              headers: entry.headers,
            });
          }
        } else {
          sources.push({
            url: entry.url,
            quality: entry.format === 'mp4' ? 'mp4' : 'auto',
            label: entry.line,
            format: entry.format || 'hls',
            preferred: false,
            headers: entry.headers,
          });
        }
      }
      if (!sources.some((s) => s.preferred)) {
        sources[0].preferred = true;
      } else {
        let keptPreferred = false;
        for (const s of sources) {
          if (s.preferred && !keptPreferred) keptPreferred = true;
          else s.preferred = false;
        }
      }
      return sources;
    },

    async webVideo(workId, chapterId) {
      return {
        url: BASE + '/zh/' + validId(workId) + '.html',
        navigationDomains: ['supjav.com', 'lk1.supremejav.com'],
      };
    },
  });
})();
