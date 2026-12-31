/* rou.video 成人视频源：视频库、分类、搜索与网页播放 */
(() => {
  const BASE = 'https://rou.video';
  const MAX_HTML_BYTES = 4 * 1024 * 1024;
  const CATEGORY_OPTIONS = [
    { value: 'all', label: '全部' },
    { value: '自拍流出', label: '自拍流出' },
    { value: '國產AV', label: '国产AV' },
    { value: '探花', label: '探花' },
    { value: '日本', label: '日本' },
    { value: '麻豆傳媒', label: '麻豆传媒' },
    { value: 'OnlyFans', label: 'OnlyFans' },
  ];
  const RECOMMEND_FIELDS = [
    'latestVideos',
    'dailyHotCNAV',
    'dailyHotSelfie',
    'dailyHot91',
    'dailyOnlyFans',
    'dailyJV',
    'hotCNAV',
    'hotSelfie',
    'hot91',
    'videos',
  ];

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!/^[a-z0-9]{10,40}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return id;
  }

  function validPage(value) {
    const page = value == null ? 1 : Number(value);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw Jmlis.error('CONFIG', '视频列表地址无效');
    }
    return page;
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h.includes(':') || h.includes('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) return false;
    if (/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(h)) return false;
    return true;
  }

  function absoluteUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const u = Jmlis.url.parse(value.trim(), BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    if (!isPublicHost(u.hostname)) return '';
    u.hash = '';
    return u.href;
  }

  function isOk(res) {
    return Boolean(res && typeof res.status === 'number' && res.status >= 200 && res.status < 300);
  }

  function formatDuration(value) {
    if (typeof value === 'string') return value.trim();
    const total = Math.round(Number(value));
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }

  // 解析 TanStack Router 内嵌数据字面量，遇到未知语法回退到 DOM。
  function parseTsrFromHtml(html) {
    const rawHtml = String(html || '');
    if (rawHtml.length > MAX_HTML_BYTES) return null;
    let src = '';
    const scriptRe = /<script\b[^>]*data-tsr-stream-part[^>]*>([\s\S]*?)<\/script>/gi;
    let sm;
    while ((sm = scriptRe.exec(rawHtml)) !== null) {
      if (/\$_TSR\.router\s*=/.test(sm[1])) {
        src = sm[1];
        break;
      }
    }
    const match = /\$_TSR\.router\s*=\s*\(\s*\$R\s*=>\s*/.exec(src);
    if (!match) return null;

    let i = match.index + match[0].length;
    let remaining = 100000;
    const n = src.length;
    const refs = new Map();
    const skipWs = () => { while (i < n && /\s/.test(src[i])) i++; };
    const isIdChar = (c) => Boolean(c && /[A-Za-z0-9_$]/.test(c));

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
              if (end === -1 || !/^[0-9a-f]{1,6}$/i.test(src.slice(i + 1, end))) throw new Error('bad unicode');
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
          } else {
            out += esc;
          }
        } else {
          out += ch;
        }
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
      const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i, i + 40));
      if (numMatch) {
        i += numMatch[0].length;
        return Number(numMatch[0]);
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
        if (src[i] === '"' || src[i] === "'") {
          key = parseString();
        } else if (src[i] >= '0' && src[i] <= '9') {
          const s = i;
          while (i < n && /[0-9.]/.test(src[i])) i++;
          key = src.slice(s, i);
        } else {
          key = parseIdent();
        }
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
        if (m && m.i !== '__root__#' && m.l && typeof m.l === 'object') {
          return m.l;
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  async function fetchPage(http, path, params) {
    const res = await http.get(BASE + path, {
      params,
      headers: { Referer: `${BASE}/` },
      timeout: 30000,
    });
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '影片不存在', { statusCode: 404 });
    }
    if (!isOk(res)) {
      throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: res.status });
    }
    const finalParsed = Jmlis.url.parse(res.url || (BASE + path), BASE);
    if (!finalParsed || (finalParsed.hostname !== 'rou.video' && !finalParsed.hostname.endsWith('.rou.video'))) {
      throw Jmlis.error('BLOCKED', '站点跳转到非预期地址');
    }
    const html = String(res.body || '');
    const doc = await Jmlis.html.parse(html);
    const loader = parseTsrFromHtml(html);
    return { html, doc, loader };
  }

  function mapVideos(list) {
    const out = [];
    const seen = new Set();
    for (const v of Array.isArray(list) ? list : []) {
      if (!v || typeof v !== 'object') continue;
      const id = String(v.id || '');
      if (!/^[a-z0-9]{10,40}$/.test(id) || seen.has(id)) continue;
      const title = String(v.name || v.nameZh || '').trim();
      const cover = absoluteUrl(v.coverImageUrl || v.cover || '');
      if (!title || !cover) continue;
      seen.add(id);
      const item = {
        id,
        title,
        cover,
        coverAspect: 16 / 10,
        duration: formatDuration(v.duration),
        url: `${BASE}/v/${id}`,
      };
      const rawViews = v.viewCount != null ? v.viewCount : v.views;
      const views = Number(rawViews);
      if (rawViews != null && rawViews !== '' && Number.isFinite(views) && views >= 0) {
        item.views = Math.floor(views);
      }
      const rawLikes = v.likeCount != null ? v.likeCount : v.likes;
      if (rawLikes != null && String(rawLikes).trim() !== '') {
        item.likes = String(rawLikes).trim();
      }
      out.push(item);
    }
    return out;
  }

  function parseCardsFromNode(container, seen) {
    const out = [];
    for (const a of container.select('a[href]')) {
      const href = a.attr('href');
      const m = /^\/v\/([a-z0-9]+)$/.exec(href || '');
      if (!m || seen.has(m[1])) continue;
      const img = a.selectFirst('img');
      const h3 = a.selectFirst('h3');
      if (!img || !h3) continue;
      const title = h3.text() || Jmlis.utils.collapseWhitespace(img.attr('alt'));
      if (!title) continue;
      const cover = absoluteUrl(img.attr('src') || img.attr('data-src') || '');
      if (!cover) continue;
      let duration = '';
      for (const sp of a.select('span')) {
        const t = sp.text();
        if (t && /^(?:\d+小時)?(?:\d+分)?(?:\d+秒)?$/.test(t)) {
          duration = t;
          break;
        }
      }
      seen.add(m[1]);
      out.push({
        id: m[1],
        title,
        cover,
        coverAspect: 16 / 10,
        duration,
        url: BASE + href,
      });
    }
    return out;
  }

  function parseCards(docOrMain) {
    const seen = new Set();
    return parseCardsFromNode(docOrMain, seen);
  }

  function extractNames(value) {
    const out = [];
    const seen = new Set();
    const push = (item) => {
      let name = '';
      if (typeof item === 'string') name = item.trim();
      else if (item && typeof item === 'object') {
        name = String(item.name || item.nameZh || item.username || item.title || '').trim();
      }
      if (name && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    };
    if (Array.isArray(value)) {
      for (const item of value) push(item);
    } else if (value != null) {
      push(value);
    }
    return out;
  }

  function extractNumber(value) {
    if (value == null || value === '') return undefined;
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
    const n = Jmlis.utils.parseCount(String(value));
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }

  function pageInfo(doc, page) {
    let totalPages = page;
    for (const a of doc.select('main a[href]')) {
      const href = a.attr('href');
      const m = /(?:[?&])page=(\d+)/.exec(href || '');
      if (m) totalPages = Math.max(totalPages, Number(m[1]));
    }
    return { page, totalPages, hasNext: totalPages > page };
  }

  function loaderPageInfo(loader, page) {
    const total = Number(loader && loader.totalPage);
    const totalPages = Number.isSafeInteger(total) && total > page ? total : page;
    return { page, totalPages, hasNext: totalPages > page };
  }

  function parseJsonLdFromHtml(html) {
    const rawHtml = String(html || '');
    const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(rawHtml)) !== null) {
      try {
        const v = JSON.parse(m[1] || '');
        if (v && (v['@type'] === 'VideoObject' || v.name)) return v;
      } catch (_) {}
    }
    return {};
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'rouvideo',
    name: '肉视频',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'zh',
    color: '#E85D75',
    description: '成人视频库，支持分类、搜索与网页播放',
    homepage: BASE,
    domains: ['rou.video'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['rou\\.video/v/([a-z0-9]+)(?:[/?#]|$)'],
    idPattern: '^[a-z0-9]{10,40}$',
    defaultFeed: 'recommend',
    searchHint: '搜索作品名或标签',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'grid', pagination: 'paged' },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'paged' },
      {
        key: 'category',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'category', label: '分类', default: 'all', options: CATEGORY_OPTIONS },
        ],
      },
    ],

    async feed(key, req = {}) {
      const page = validPage(req && req.page);
      const options = (req && req.options) || {};
      let path;
      if (key === 'recommend') {
        if (page > 1) return { items: [], page, totalPages: 1, hasNext: false };
        path = '/home';
      } else if (key === 'latest') {
        path = `/v?order=createdAt&page=${page}`;
      } else if (key === 'category') {
        const tag = String(options.category || 'all');
        if (!CATEGORY_OPTIONS.some((v) => v.value === tag)) {
          throw Jmlis.error('CONFIG', '视频列表地址无效');
        }
        path = tag === 'all' ? `/v?page=${page}` : `/t/${encodeURIComponent(tag)}?page=${page}`;
      } else {
        throw Jmlis.error('CONFIG', '未知视频列表');
      }

      const { doc, loader } = await fetchPage(this.http, path);
      if (loader) {
        let raw = [];
        if (key === 'recommend') {
          for (const field of RECOMMEND_FIELDS) {
            if (Array.isArray(loader[field])) raw = raw.concat(loader[field]);
          }
        } else if (Array.isArray(loader.videos)) {
          raw = loader.videos;
        }
        const items = mapVideos(raw);
        if (items.length) {
          const info = key === 'recommend'
            ? { page, totalPages: 1, hasNext: false }
            : loaderPageInfo(loader, page);
          return Object.assign(info, { items });
        }
      }

      const main = doc.selectFirst('main');
      if (!main) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
      const items = parseCards(main);
      if (!items.length) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
      return Object.assign(pageInfo(doc, page), { items });
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      const page = validPage(req && req.page);
      if (!keyword) return { items: [], page, totalPages: 0, hasNext: false };
      const { doc, loader } = await fetchPage(this.http, '/search', { q: keyword, page });
      if (loader && Array.isArray(loader.videos)) {
        return Object.assign(loaderPageInfo(loader, page), { items: mapVideos(loader.videos) });
      }
      const main = doc.selectFirst('main');
      if (!main) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
      return Object.assign(pageInfo(doc, page), { items: parseCards(main) });
    },

    async detail(value) {
      const id = validId(value);
      const { html, doc, loader } = await fetchPage(this.http, `/v/${id}`);
      if (loader && loader.video && typeof loader.video === 'object') {
        const v = loader.video;
        if (String(v.id) !== id) {
          throw Jmlis.error('PARSE', '成人视频详情解析失败');
        }
        const title = String(v.name || v.nameZh || '').trim();
        const cover = absoluteUrl(v.coverImageUrl || v.cover || '');
        if (title && cover) {
          const tags = Array.from(new Set(
            (Array.isArray(v.tags) ? v.tags : []).map((t) => String(t || '').trim()).filter(Boolean)
          )).map((name) => ({ name, keyword: name }));
          const rawViews = v.viewCount != null ? v.viewCount : v.views;
          const views = extractNumber(rawViews);
          const rawLikes = v.likeCount != null ? v.likeCount : v.likes;
          const likes = rawLikes != null && String(rawLikes).trim() !== ''
            ? String(rawLikes).trim()
            : undefined;
          const stats = {};
          if (views !== undefined) stats.views = views;
          if (likes !== undefined) stats.likes = likes;
          const authors = extractNames([
            ...(Array.isArray(v.actors) ? v.actors : (v.actors ? [v.actors] : [])),
            ...(Array.isArray(v.actresses) ? v.actresses : (v.actresses ? [v.actresses] : [])),
            ...(Array.isArray(v.authors) ? v.authors : (v.authors ? [v.authors] : [])),
            ...(Array.isArray(v.performers) ? v.performers : (v.performers ? [v.performers] : [])),
          ]);
          const uploaderNames = extractNames(v.uploader || v.publisher || v.studio || v.author);
          const uploader = uploaderNames[0] || '';
          const finalAuthors = authors.length ? authors : uploaderNames;
          const rawRelated = loader.relatedVideos || loader.related || loader.recommendedVideos || loader.moreVideos;
          let related = mapVideos(rawRelated).filter((item) => item.id !== id);
          if (!related.length) {
            related = parseCards(doc).filter((item) => item.id !== id);
          }
          const rawEpisodes = Array.isArray(loader.episodes)
            ? loader.episodes
            : (Array.isArray(loader.seriesVideos)
              ? loader.seriesVideos
              : (Array.isArray(v.episodes) ? v.episodes : []));
          const chapters = [];
          const seenEp = new Set();
          for (let idx = 0; idx < rawEpisodes.length; idx++) {
            const ep = rawEpisodes[idx];
            if (!ep || typeof ep !== 'object') continue;
            const epId = String(ep.id || '').trim();
            if (!/^[a-z0-9]{10,40}$/.test(epId) || seenEp.has(epId)) continue;
            seenEp.add(epId);
            const epNum = ep.episodeNumber != null ? ep.episodeNumber : (idx + 1);
            const epTitle = String(ep.name || ep.nameZh || ep.title || `第${epNum}集`).trim();
            chapters.push({ id: epId, title: epTitle, mediaType: 'video' });
          }
          const detailObj = {
            id,
            title,
            url: `${BASE}/v/${id}`,
            cover,
            coverAspect: 16 / 10,
            duration: formatDuration(v.duration),
            description: String(v.description || ''),
            uploaded: String(v.createdAt || ''),
            tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
            authors: finalAuthors,
            uploader,
            related,
            chapters: chapters.length > 1 ? chapters : null,
            singleChapterId: chapters.length > 1 ? null : id,
          };
          if (views !== undefined) detailObj.views = views;
          if (likes !== undefined) detailObj.likes = likes;
          if (Object.keys(stats).length) detailObj.stats = stats;
          return detailObj;
        }
      }

      const data = parseJsonLdFromHtml(html);
      const h1 = doc.selectFirst('h1');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const title = String(data.name || (h1 ? h1.text() : '') || '').trim();
      const rawThumb = Array.isArray(data.thumbnailUrl) ? data.thumbnailUrl[0] : data.thumbnailUrl;
      const cover = absoluteUrl(rawThumb || (ogImg ? ogImg.attr('content') : ''));
      if (!title || !cover) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }
      const kwMeta = doc.selectFirst('meta[name="keywords"]');
      const tags = Array.from(new Set(
        (kwMeta ? kwMeta.attr('content') : '').split(',').map((t) => t.trim()).filter(Boolean)
      )).map((name) => ({ name, keyword: name }));
      return {
        id,
        title,
        url: `${BASE}/v/${id}`,
        cover,
        coverAspect: 16 / 10,
        description: String(data.description || ''),
        uploaded: String(data.uploadDate || ''),
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        related: parseCards(doc).filter((item) => item.id !== id),
      };
    },

    async webVideo(value, episodeId) {
      const targetId = episodeId && /^[a-z0-9]{10,40}$/.test(String(episodeId).trim())
        ? String(episodeId).trim()
        : validId(value);
      return {
        url: `${BASE}/v/${targetId}`,
        navigationDomains: ['rou.video'],
      };
    },
  });
})();
