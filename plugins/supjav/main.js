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

  function identity(title, labels = '') {
    const t = String(title || '');
    const match = /^\s*(?:\[[^\]]{1,40}\]\s*|【[^】]{1,40}】\s*)*(FC2[- ]?PPV[- ]?\d{2,12}|\d{0,4}[a-z]{2,12}-\d{2,8}[a-z]?)(?=\s|$)/i.exec(t);
    const workCode = match ? match[1].replace(/^FC2[- ]?PPV[- ]?/i, 'FC2-PPV-').toUpperCase() : '';
    const text = (match ? t.slice(0, match.index + match[0].length - match[1].length) : '') + ' ' + labels;
    const editions = [];
    if (/无码破解|無碼破解|reducing-mosaic/i.test(text)) editions.push('无码破解');
    else if (/无码|無碼|uncensored-jav/i.test(text)) editions.push('无码');
    else if (/有码|有碼|censored-jav/i.test(text)) editions.push('有码');
    if (/中文字幕|chinese-subtitles/i.test(text)) editions.push('中文字幕');
    if (/英文字幕|english-subtitles/i.test(text)) editions.push('英文字幕');
    return { workCode, editions };
  }

  function parseVariants(doc, id, title) {
    const code = identity(title).workCode;
    if (!code) return [];
    const items = [];
    const seen = new Set();
    for (const a of doc.select('a[href]')) {
      const match = /^https:\/\/supjav\.com\/zh\/([0-9]{1,12})\.html$/.exec(a.attr('href') || '');
      const name = Jmlis.utils.collapseWhitespace(a.text());
      const idInfo = identity(name);
      if (!match || match[1] === id || idInfo.workCode !== code || seen.has(match[1])) continue;
      seen.add(match[1]);
      items.push({ id: match[1], title: name, ...idInfo });
    }
    return items;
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
      items.push({
        id: m[1],
        title,
        cover: coverUrl.href,
        coverAspect: 320 / 216,
        mediaKind: 'video',
        ...identity(title),
      });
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
    const m3u8Re = /\.m3u8$/i;
    const headers = { Referer: `${RESOLVER_ORIGIN}/` };
    if (name === 'VAS') {
      const response = await linePost(ctx, `${embed.origin}/api/stream`, {
        headers: { Referer: embed.href, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ filecode: embed.pathname.split('/')[2], device: 'android', codecs: [] }),
      });
      let data = null;
      try { data = JSON.parse(response.body); } catch (_) {}
      const url = isPublicHttpsUrl(data && data.streaming_url, embed.href, m3u8Re);
      return url ? [url] : [];
    }
    let page = await lineGet(ctx, embed.href, { headers });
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
      const url = isPublicHttpsUrl(config && config.source, page.url, m3u8Re);
      return url ? [url] : [];
    }
    const urls = [];
    const m3u8FindRe = /https:\/\/[^'"\s\\]+?\.m3u8(?:\?[^'"\s\\]*)?/g;
    for (const payload of packedMedia(page.body)) {
      let m;
      while ((m = m3u8FindRe.exec(payload)) !== null) {
        const u = isPublicHttpsUrl(m[0], page.url, m3u8Re);
        if (u) urls.push(u);
      }
      m3u8FindRe.lastIndex = 0;
    }
    return urls.slice(0, 4);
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

  async function probePlayable(ctx, url) {
    const initial = Jmlis.url.parse(url);
    if (!initial || !isInDeclaredDomains(initial.hostname)) {
      return url;
    }
    const readPlaylist = async (target) => {
      const res = await ctx.http.get(target, { timeout: 15000 });
      if (res.status < 200 || res.status >= 300) {
        throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
      }
      const body = String(res.body || '');
      return /^\uFEFF?#EXTM3U/.test(body) ? body : '';
    };
    const firstUri = (text) => text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    let playlist = url;
    let text = await readPlaylist(url);
    if (/#EXT-X-STREAM-INF/.test(text)) {
      const sub = firstUri(text);
      if (!sub) return null;
      const subUrl = Jmlis.url.parse(sub, playlist);
      if (!subUrl) return null;
      if (!isInDeclaredDomains(subUrl.hostname)) return url;
      playlist = subUrl.href;
      text = await readPlaylist(playlist);
    }
    const segment = /#EXTINF/.test(text) && firstUri(text);
    if (!segment) return null;
    const segUrl = Jmlis.url.parse(segment, playlist);
    if (!segUrl) return null;
    if (!isInDeclaredDomains(segUrl.hostname)) return url;
    const res = await ctx.http.get(segUrl.href, {
      timeout: 15000,
      headers: { Range: 'bytes=0-15' },
    });
    if (res.status === 200 || res.status === 206) return url;
    throw Jmlis.error('HTTP', `SupJav HTTP ${res.status}`, { statusCode: res.status });
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'supjav',
    name: 'SupJav',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'jav',
    language: 'zh',
    color: '#F59E0B',
    description: 'JAV 视频，支持热门、中文字幕、无码分类、搜索与多线路 HLS 播放（需过盾）',
    homepage: BASE,
    domains: DECLARED_DOMAINS,
    network: { mode: 'browser', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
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
      const tags = [];
      const authors = [];
      const seenCats = new Set();
      for (const a of doc.select('.post-meta .tags a[href], .post-meta .cats a[href]')) {
        const m = /^https:\/\/supjav\.com(\/zh\/(?:category|tag)\/[a-zA-Z0-9_%+-]+(?:\/[a-zA-Z0-9_%+-]+)?\/?)$/.exec(a.attr('href') || '');
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!m || !name) continue;
        if (m[1].includes('/category/cast/')) authors.push(name);
        if (!seenCats.has(m[1])) {
          seenCats.add(m[1]);
          tags.push({ name, keyword: '', filters: { category: m[1] } });
        }
      }
      const editionTags = doc.select('.post-meta .cats a[href]').map((a) => a.attr('href') || '').join(' ');
      const parts = doc.select('.cd-server').length;
      const chapters = parts > 1
        ? Array.from({ length: Math.min(parts, 99) }, (_, i) => ({ id: String(i + 1), title: `CD ${i + 1}` }))
        : null;
      return {
        id,
        title,
        cover: img ? img.attr('src') : '',
        coverAspect: 16 / 9,
        url: `${BASE}/zh/${id}.html`,
        authors,
        chapters,
        singleChapterId: chapters ? undefined : id,
        mediaKind: 'video',
        ...identity(title, editionTags),
        variants: parseVariants(doc, id, title),
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        related: parseCards(doc).filter((i) => i.id !== id),
      };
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
          const results = await Promise.all(candidates.map(async (u, j) => {
            try { return await probePlayable(this, u.href); }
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
      if (!found.some((urls) => urls.length)) await allTasks;

      const urls = [...new Set(found.flat())];
      if (!urls.length) {
        const failure = failures.flat().find((err) => err && err.code !== 'UNSUPPORTED');
        if (failure) throw failure;
        throw Jmlis.error('UNSUPPORTED', '播放线路暂不可用');
      }
      const quality = Number(this.settings && this.settings.quality) || 1080;
      return urls.map((url, i) => ({
        url,
        quality: String(quality),
        label: i === 0 ? `${quality}P` : `线路 ${i + 1}`,
        format: 'hls',
        preferred: i === 0,
      }));
    },

    async webVideo(workId, chapterId) {
      return {
        url: BASE + '/zh/' + validId(workId) + '.html',
        navigationDomains: ['supjav.com', 'lk1.supremejav.com'],
      };
    },
  });
})();
