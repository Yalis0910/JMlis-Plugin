/* rou.video AI 短剧源：剧集列表拆分到 AI 短剧域，分集映射到独立视频 ID。 */
(() => {
  const BASE = 'https://rou.video';
  const COVER_ASPECT = 3 / 4;

  const CATEGORY_OPTIONS = [
    { value: 'AI短劇', label: 'AI短剧' },
    { value: '現代', label: '现代' },
    { value: '都市', label: '都市' },
    { value: '熟女', label: '熟女' },
  ];
  const ALLOWED_CATEGORIES = new Set(CATEGORY_OPTIONS.map((v) => v.value));

  function assertId(value) {
    const id = String(value || '');
    if (!/^[a-z0-9]{10,40}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    }
    return id;
  }

  function parsePage(value) {
    const page = value == null ? 1 : Number(value);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
    }
    return page;
  }

  // 图片 CDN 会更换主机，只要求是公网 HTTPS 地址。
  function absolute(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const u = Jmlis.url.parse(value.trim(), BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password) return '';
    const host = String(u.hostname || '').toLowerCase();
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
    ) {
      return '';
    }
    return u.href;
  }

  // 只读取 TanStack Router 的数据字面量，遇到未知语法回退到 DOM。
  function parseTsr(html) {
    if (typeof html !== 'string' || html.length > 4 * 1024 * 1024) return null;
    const scriptRe = /<script\b[^>]*\bdata-tsr-stream-part\b[^>]*>([\s\S]*?)<\/script>/gi;
    let src = '';
    let sm;
    while ((sm = scriptRe.exec(html))) {
      if (/\$_TSR\.router\s*=/.test(sm[1] || '')) {
        src = sm[1] || '';
        break;
      }
    }
    const match = /\$_TSR\.router\s*=\s*\(\s*\$R\s*=>\s*/.exec(src);
    if (!match) return null;
    let i = match.index + match[0].length;
    let remaining = 100000;
    const n = src.length;
    const refs = new Map();
    const skipWs = () => {
      while (i < n && /\s/.test(src[i])) i++;
    };
    const isIdChar = (c) => !!c && /[A-Za-z0-9_$]/.test(c);
    const parseString = () => {
      const quote = src[i++];
      let out = '';
      while (i < n) {
        const ch = src[i++];
        if (ch === quote) return out;
        if (ch === '\\') {
          const esc = src[i++];
          if (esc === 'n') out += '\n';
          else if (esc === 'r') out += '\r';
          else if (esc === 't') out += '\t';
          else if (esc === 'b') out += '\b';
          else if (esc === 'f') out += '\f';
          else if (esc === 'v') out += '\v';
          else if (esc === '0') out += '\0';
          else if (esc === 'u') {
            if (src[i] === '{') {
              const end = src.indexOf('}', i);
              if (end === -1 || !/^[0-9a-f]{1,6}$/i.test(src.slice(i + 1, end))) {
                throw new Error('bad unicode');
              }
              out += String.fromCodePoint(parseInt(src.slice(i + 1, end), 16));
              i = end + 1;
            } else {
              if (!/^[0-9a-f]{4}$/i.test(src.slice(i, i + 4))) throw new Error('escape');
              out += String.fromCharCode(parseInt(src.slice(i, i + 4), 16));
              i += 4;
            }
          } else if (esc === 'x') {
            if (!/^[0-9a-f]{2}$/i.test(src.slice(i, i + 2))) throw new Error('escape');
            out += String.fromCharCode(parseInt(src.slice(i, i + 2), 16));
            i += 2;
          } else out += esc;
        } else out += ch;
      }
      throw new Error('unterminated string');
    };
    const parseIdent = () => {
      const s = i;
      while (i < n && isIdChar(src[i])) i++;
      return src.slice(s, i);
    };
    const parseValue = (depth) => {
      if (depth > 64 || --remaining < 0) throw new Error('limit');
      skipWs();
      if (i >= n) throw new Error('end');
      const ch = src[i];
      if (ch === '"' || ch === "'") return parseString();
      if (ch === '{') return parseObject(depth + 1);
      if (ch === '[') return parseArray(depth + 1);
      if (ch === '!') {
        i++;
        const d = src[i++];
        if (d === '0') return true;
        if (d === '1') return false;
        throw new Error('bang');
      }
      if (src.startsWith('$R[', i)) {
        i += 3;
        const s = i;
        while (i < n && src[i] >= '0' && src[i] <= '9') i++;
        const idx = Number(src.slice(s, i));
        if (i === s || !Number.isSafeInteger(idx) || src[i++] !== ']') throw new Error('ref');
        skipWs();
        if (src[i] === '=') {
          i++;
          const val = parseValue(depth + 1);
          refs.set(idx, val);
          return val;
        }
        return refs.get(idx);
      }
      if (src.startsWith('void 0', i) && !isIdChar(src[i + 6])) { i += 6; return undefined; }
      if (src.startsWith('null', i) && !isIdChar(src[i + 4])) { i += 4; return null; }
      if (src.startsWith('true', i) && !isIdChar(src[i + 4])) { i += 4; return true; }
      if (src.startsWith('false', i) && !isIdChar(src[i + 5])) { i += 5; return false; }
      if (src.startsWith('undefined', i) && !isIdChar(src[i + 9])) { i += 9; return undefined; }
      if (src.startsWith('NaN', i) && !isIdChar(src[i + 3])) { i += 3; return NaN; }
      if (src.startsWith('Infinity', i) && !isIdChar(src[i + 8])) { i += 8; return Infinity; }
      if (src.startsWith('Object.create(null)', i)) { i += 19; return Object.create(null); }
      if (src.startsWith('new Date(', i)) {
        i += 9;
        const value = parseValue(depth + 1);
        skipWs();
        if (src[i++] !== ')') throw new Error('date');
        return new Date(value).toISOString();
      }
      const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i, i + 40));
      if (number) {
        i += number[0].length;
        return Number(number[0]);
      }
      throw new Error('token');
    };
    const parseObject = (depth) => {
      const obj = Object.create(null);
      i++;
      while (i < n) {
        skipWs();
        if (src[i] === '}') { i++; return obj; }
        let key;
        if (src[i] === '"' || src[i] === "'") key = parseString();
        else if (src[i] >= '0' && src[i] <= '9') {
          const s = i;
          while (i < n && /[0-9.]/.test(src[i])) i++;
          key = src.slice(s, i);
        } else key = parseIdent();
        skipWs();
        if (!key || src[i++] !== ':') throw new Error('obj');
        obj[key] = parseValue(depth);
        skipWs();
        if (src[i] === ',') i++;
        else if (src[i] !== '}') throw new Error('separator');
      }
      throw new Error('unterminated object');
    };
    const parseArray = (depth) => {
      const arr = [];
      i++;
      while (i < n) {
        skipWs();
        if (src[i] === ']') { i++; return arr; }
        arr.push(parseValue(depth));
        skipWs();
        if (src[i] === ',') i++;
        else if (src[i] !== ']') throw new Error('separator');
      }
      throw new Error('unterminated array');
    };
    try {
      const root = parseValue(0);
      const matches = Array.isArray(root && root.matches) ? root.matches : [];
      for (let k = matches.length - 1; k >= 0; k--) {
        const m = matches[k];
        if (m && m.i !== '__root__#' && m.l && typeof m.l === 'object') return m.l;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  async function fetchPage(plugin, path, params) {
    const r = await plugin.http.get(BASE + path, {
      params,
      headers: { Referer: `${BASE}/` },
    });
    if (r.status === 404) throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    if (r.status < 200 || r.status >= 300) {
      throw Jmlis.error('HTTP', 'AI短剧请求失败', { statusCode: r.status });
    }
    if (r.url) {
      const u = Jmlis.url.parse(r.url, BASE);
      if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password) {
        throw Jmlis.error('BLOCKED', '重定向地址无效');
      }
    }
    const html = String(r.body || '');
    return { html, loader: parseTsr(html) };
  }

  function mapSeries(list) {
    const out = [];
    const seen = new Set();
    for (const s of Array.isArray(list) ? list : []) {
      if (!s || typeof s !== 'object') continue;
      const id = String(s.id || '');
      if (!/^[a-z0-9]{10,40}$/.test(id) || seen.has(id)) continue;
      const title = String(s.name || s.nameZh || '').trim();
      const cover = absolute(s.coverImageUrl || s.cover || '');
      if (!title || !cover) continue;
      seen.add(id);
      out.push({ id, title, cover, coverAspect: COVER_ASPECT, url: `${BASE}/s/${id}` });
    }
    return out;
  }

  function parseCards(root) {
    const out = [];
    const seen = new Set();
    for (const a of root.select('a[href]')) {
      const href = a.attr('href') || '';
      const m = /^\/s\/([a-z0-9]+)$/.exec(href);
      const img = a.selectFirst('img');
      const h3 = a.selectFirst('h3');
      const title = h3 ? h3.text() : '';
      const cover = img ? absolute(img.attr('src') || img.attr('data-src')) : '';
      if (!m || !title || !cover || !/AI短劇/.test(a.text()) || seen.has(m[1])) continue;
      seen.add(m[1]);
      out.push({ id: m[1], title, cover, coverAspect: COVER_ASPECT, url: BASE + href });
    }
    return out;
  }

  function pageInfo(doc, page) {
    let totalPages = page;
    for (const a of doc.select('main a[href]')) {
      const m = /(?:[?&])page=(\d+)/.exec(a.attr('href') || '');
      if (m) totalPages = Math.max(totalPages, Number(m[1]));
    }
    return { page, totalPages, hasNext: totalPages > page };
  }

  function loaderPageInfo(loader, page) {
    const total = Number(loader && loader.totalPage);
    const totalPages = Number.isSafeInteger(total) && total > page ? total : page;
    return { page, totalPages, hasNext: totalPages > page };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'rouvideo-drama',
    name: '肉视频短剧',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'aiDrama',
    color: '#B58CFF',
    language: 'zh',
    description: 'AI短剧，支持推荐、搜索和分集网页播放',
    homepage: `${BASE}/series`,
    domains: ['rou.video'],
    linkPatterns: ['rou\\.video/s/([a-z0-9]+)(?:[/?#]|$)'],
    idPattern: '^[a-z0-9]{10,40}$',
    imageHeaders: { Referer: `${BASE}/` },
    network: { mode: 'native', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    defaultFeed: 'recommend',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'grid', pagination: 'infinite' },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'infinite' },
      {
        key: 'category',
        label: '分类',
        layout: 'grid',
        pagination: 'infinite',
        options: [
          {
            key: 'category',
            label: '标签',
            default: 'AI短劇',
            options: CATEGORY_OPTIONS,
          },
        ],
      },
    ],
    searchHint: '搜索作品名或标签',

    async feed(key, req = {}) {
      const page = parsePage(req.page);
      const options = req.options || {};
      if (key === 'recommend' && page > 1) {
        return { items: [], page, totalPages: 1, hasNext: false };
      }
      if (!['recommend', 'latest', 'category'].includes(key)) {
        throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
      }
      const params = { tag: 'AI短劇', page };
      if (key === 'category') {
        const tag = String(options.category || 'AI短劇');
        if (!ALLOWED_CATEGORIES.has(tag)) {
          throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
        }
        params.tag = tag;
      }
      const { html, loader } = await fetchPage(
        this,
        key === 'recommend' ? '/home' : '/series',
        key === 'recommend' ? undefined : params
      );
      if (loader) {
        let raw = [];
        if (key === 'recommend') {
          for (const field of ['rankedSeries', 'freshSeries', 'heroRanking']) {
            if (Array.isArray(loader[field])) raw = raw.concat(loader[field]);
          }
        } else if (Array.isArray(loader.list)) {
          raw = loader.list;
        }
        const items = mapSeries(raw);
        if (items.length || (key !== 'recommend' && page > 1 && Array.isArray(loader.list))) {
          const paging =
            key === 'recommend'
              ? { page, totalPages: 1, hasNext: false }
              : loaderPageInfo(loader, page);
          return { ...paging, items };
        }
      }
      const doc = await Jmlis.html.parse(html);
      const main = doc.selectFirst('main');
      if (!main) throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
      const section =
        key === 'recommend'
          ? main.select('section').find((s) => {
              const h2 = s.selectFirst('h2');
              return h2 && h2.text() === 'AI短劇';
            })
          : main;
      if (!section) throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
      const items = parseCards(section);
      if (!items.length && page === 1) {
        throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
      }
      const paging =
        key === 'recommend'
          ? { page, totalPages: 1, hasNext: false }
          : pageInfo(doc, page);
      return { ...paging, items };
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      const page = parsePage(req.page);
      if (!keyword) return { items: [], page, totalPages: 0, hasNext: false };
      const { html, loader } = await fetchPage(this, '/search', {
        q: keyword,
        tab: 'series',
        page,
      });
      if (loader && Array.isArray(loader.seriesList)) {
        return { ...loaderPageInfo(loader, page), items: mapSeries(loader.seriesList) };
      }
      const doc = await Jmlis.html.parse(html);
      const main = doc.selectFirst('main');
      if (!main) throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
      return { ...pageInfo(doc, page), items: parseCards(main) };
    },

    async detail(value) {
      const id = assertId(value);
      const { html, loader } = await fetchPage(this, `/s/${id}`);
      if (loader && loader.series && typeof loader.series === 'object') {
        const s = loader.series;
        if (String(s.id) !== id) throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
        const title = String(s.name || s.nameZh || '').trim();
        const cover = absolute(s.coverImageUrl || s.cover || '');
        if (!Array.isArray(loader.episodes)) {
          throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
        }
        const chapters = [];
        const seen = new Set();
        for (const ep of loader.episodes) {
          const epId = String((ep && ep.id) || '');
          const order = Number(ep && ep.episode);
          if (
            !/^[a-z0-9]{10,40}$/.test(epId) ||
            !Number.isSafeInteger(order) ||
            order < 1 ||
            seen.has(epId)
          ) {
            throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
          }
          seen.add(epId);
          chapters.push({ id: epId, title: `第${order}集`, order });
        }
        chapters.sort((a, b) => a.order - b.order);
        if (!chapters.length || chapters.some((c, i) => c.order !== i + 1)) {
          throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
        }
        if (title && cover) {
          const tags = [
            ...new Set(
              (Array.isArray(s.tags) ? s.tags : [])
                .map((t) => String(t || '').trim())
                .filter(Boolean)
            ),
          ].map((name) => ({ name, keyword: name }));
          return {
            id,
            title,
            url: `${BASE}/s/${id}`,
            cover,
            coverAspect: COVER_ASPECT,
            description: String(s.description || ''),
            tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
            chapters: chapters.map(({ id: cid, title: ctitle }) => ({ id: cid, title: ctitle })),
          };
        }
      }
      const doc = await Jmlis.html.parse(html);
      const h1 = doc.selectFirst('h1');
      const title = h1 ? h1.text() : '';
      const ogImage = doc.selectFirst('meta[property="og:image"]');
      const cover = ogImage ? absolute(ogImage.attr('content')) : '';
      if (!title || !cover) throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
      const grid = doc.select('main section').find((s) => {
        const h2 = s.selectFirst('h2');
        return h2 && h2.text() === '選集';
      });
      if (!grid) throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
      const chapters = [];
      const seen = new Set();
      for (const a of grid.select('a[href^="/v/"]')) {
        const m = /^\/v\/([a-z0-9]{10,40})$/.exec(a.attr('href') || '');
        const match = /^第\s*(\d+)\s*集/.exec(a.text());
        if (!m || !match || seen.has(m[1])) {
          throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
        }
        seen.add(m[1]);
        chapters.push({ id: m[1], title: match[0], order: Number(match[1]) });
      }
      chapters.sort((a, b) => a.order - b.order);
      if (!chapters.length || chapters.some((c, i) => c.order !== i + 1)) {
        throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
      }
      const metaDesc = doc.selectFirst('meta[name="description"]');
      return {
        id,
        title,
        url: `${BASE}/s/${id}`,
        cover,
        coverAspect: COVER_ASPECT,
        description: metaDesc ? metaDesc.attr('content') || '' : '',
        chapters: chapters.map(({ id: cid, title: ctitle }) => ({ id: cid, title: ctitle })),
      };
    },

    async webVideo(value, episodeId = '_') {
      const detail = await this.detail(value);
      const chapter =
        episodeId === '_' || !episodeId
          ? detail.chapters[0]
          : detail.chapters.find((c) => c.id === String(episodeId));
      if (!chapter) throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
      return {
        url: `${BASE}/v/${chapter.id}`,
        navigationDomains: ['rou.video'],
      };
    },
  });
})();
