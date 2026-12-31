/* Eporner：公开目录 API 与多清晰度 MP4 */
(() => {
  const BASE = 'https://www.eporner.com';
  const API = `${BASE}/api/v2/video`;
  const PAGE_SIZE = 20;
  const VALID_SORTS = ['top-weekly', 'top-rated', 'latest', 'most-popular'];
  const SORT_OPTIONS = [
    { value: 'top-weekly', label: '本周热门' },
    { value: 'top-rated', label: '评分' },
    { value: 'latest', label: '最新' },
    { value: 'most-popular', label: '热门' },
  ];
  const BROWSE_FILTERS = [
    {
      key: 'sort',
      label: '排序',
      default: 'top-weekly',
      options: SORT_OPTIONS,
    },
  ];

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!/^[A-Za-z0-9]{1,32}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '视频编号无效');
    }
    return id;
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h.includes(':') || h.includes('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) return false;
    if (/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(h)) return false;
    return true;
  }

  function safeHttps(raw, base) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s || s.length > 16384) return '';
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    if (!isPublicHost(u.hostname)) return '';
    u.hash = '';
    return u.href;
  }

  function siteUrl(raw, base) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.origin !== BASE || u.username || u.password) return null;
    return u;
  }

  function isOk(res) {
    return Boolean(res && typeof res.status === 'number' && res.status >= 200 && res.status < 300);
  }

  function parseJsonBody(res, errorMessage) {
    try {
      return JSON.parse(String(res && res.body != null ? res.body : ''));
    } catch (_) {
      throw Jmlis.error('PARSE', errorMessage || 'Eporner 返回的数据无效');
    }
  }

  async function apiGet(http, path, params) {
    const res = await http.get(API + path, {
      params: Object.assign({}, params || {}, { format: 'json' }),
      timeout: 30000,
    });
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '视频不存在', { statusCode: 404 });
    }
    if (!isOk(res)) {
      throw Jmlis.error('HTTP', 'Eporner 请求失败', { statusCode: res.status });
    }
    return parseJsonBody(res, 'Eporner 返回的数据无效');
  }

  async function htmlGet(http, path) {
    const url = path.startsWith('http') ? path : BASE + path;
    const res = http.ensureOk(await http.get(url, { timeout: 30000 }));
    return Jmlis.html.parse(res.body);
  }

  function qualityRank(q) {
    const s = String(q == null ? '' : q).toLowerCase();
    const m = /(\d+)/.exec(s);
    if (m) return Number(m[1]);
    if (s === 'auto' || s === 'hls') return 1;
    return 0;
  }

  function formatDuration(sec, fallbackMin) {
    const total = Math.floor(Number(sec));
    if (Number.isFinite(total) && total > 0) {
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      const pad = (n) => String(n).padStart(2, '0');
      return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    }
    return String(fallbackMin || '').trim();
  }

  function mapApiItem(v) {
    if (!v || typeof v !== 'object') return null;
    const rawId = String(v.id == null ? '' : v.id).trim();
    if (!/^[A-Za-z0-9]{1,32}$/.test(rawId)) return null;
    const title = Jmlis.utils.collapseWhitespace(v.title);
    if (!title) return null;
    const thumb = v.default_thumb && typeof v.default_thumb === 'object' ? v.default_thumb : null;
    const rawCover = String((thumb && thumb.src) || v.thumb || '');
    const cover = /^https:\/\//i.test(rawCover) ? safeHttps(rawCover) : '';
    const w = Number(thumb && thumb.width);
    const h = Number(thumb && thumb.height);
    const coverAspect = w > 0 && h > 0 ? w / h : 16 / 9;
    const rawUrl = String(v.url || `${BASE}/video-${rawId}/`);
    const item = {
      id: rawId,
      title,
      cover,
      coverAspect,
      duration: formatDuration(v.length_sec, v.length_min),
      url: safeHttps(rawUrl) || `${BASE}/video-${rawId}/`,
    };
    const views = Number(v.views);
    if (v.views != null && v.views !== '' && Number.isFinite(views) && views >= 0) {
      item.views = Math.floor(views);
    }
    if (v.rate != null && String(v.rate).trim() !== '') {
      item.likes = String(v.rate).trim();
    }
    if (v.added != null && String(v.added).trim() !== '') {
      item.uploaded = String(v.added).trim();
    }
    return item;
  }

  async function listing(http, req, keyword) {
    const r = req && typeof req === 'object' ? req : {};
    const page = Math.max(1, Math.floor(Number(r.page) || 1));
    const sourceOpts = keyword === undefined ? (r.options || {}) : (r.filters || r.options || {});
    const order = String(sourceOpts.sort || 'top-weekly');
    if (!VALID_SORTS.includes(order)) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const query = keyword === undefined ? 'all' : String(keyword).slice(0, 100);
    const data = await apiGet(http, '/search/', {
      query,
      per_page: PAGE_SIZE,
      page,
      order,
    });
    if (!data || !Array.isArray(data.videos)) {
      throw Jmlis.error('PARSE', 'Eporner 返回的数据无效');
    }
    const rows = data.videos;
    const items = rows.map(mapApiItem).filter(Boolean);
    const totalCount = data.total_count == null ? NaN : Math.ceil(Number(data.total_count) / PAGE_SIZE);
    const totalPages = Number(data.total_pages !== undefined ? data.total_pages : totalCount);
    const validTotalPages = Number.isSafeInteger(totalPages) && totalPages >= 0 ? totalPages : undefined;
    const hasNext = validTotalPages !== undefined
      ? page < validTotalPages
      : rows.length >= PAGE_SIZE;
    const result = { items, page, hasNext };
    if (validTotalPages !== undefined) result.totalPages = validTotalPages;
    return result;
  }

  async function categoryFeed(http, req) {
    const r = req && typeof req === 'object' ? req : {};
    const slug = String((r.options && r.options.category) || 'all');
    const sort = String((r.options && r.options.sort) || 'top-weekly');
    const page = Math.max(1, Math.floor(Number(r.page) || 1));
    if (!/^[a-z0-9-]{1,100}$/.test(slug) || !VALID_SORTS.includes(sort)) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    if (slug === 'all') {
      return listing(http, Object.assign({}, r, { options: { sort } }));
    }
    if (sort !== 'top-weekly') {
      return listing(http, Object.assign({}, r, { options: { sort } }), slug.replace(/-/g, ' '));
    }
    const path = `/cat/${slug}/${page > 1 ? `${page}/` : ''}`;
    const doc = await htmlGet(http, path);
    const items = [];
    const seen = new Set();
    for (const a of doc.select('a[href]')) {
      const u = siteUrl(a.attr('href'));
      if (!u) continue;
      const m = /^\/video-([A-Za-z0-9]{1,32})\//.exec(u.pathname);
      if (!m || seen.has(m[1])) continue;
      const img = a.selectFirst('img');
      if (!img) continue;
      const rawCover = img.attr('data-src') || img.attr('src');
      const title = Jmlis.utils.collapseWhitespace(img.attr('alt'));
      if (!title) continue;
      seen.add(m[1]);
      items.push({
        id: m[1],
        title,
        cover: safeHttps(rawCover, u.href),
        coverAspect: 16 / 9,
        url: u.href,
      });
    }
    const next = doc.selectFirst('a.nmnext[href]');
    const nextUrl = next ? siteUrl(next.attr('href')) : null;
    const expectedNext = `/cat/${slug}/${page + 1}/`;
    return {
      items,
      page,
      hasNext: Boolean(nextUrl && nextUrl.pathname === expectedNext),
    };
  }

  function extractPlainText(rawNode) {
    const out = [];
    const skip = { script: true, style: true, noscript: true, template: true, svg: true };
    const block = { p: true, div: true, li: true, blockquote: true, pre: true };
    function walk(node) {
      if (!node) return;
      if (typeof node === 'string') {
        out.push(node);
        return;
      }
      const tag = String(node.t || '').toLowerCase();
      if (skip[tag]) return;
      if (tag === 'br') {
        out.push('\n');
        return;
      }
      const isBlock = Boolean(block[tag]);
      if (isBlock && out.length && out[out.length - 1] !== '\n') out.push('\n');
      const children = node.c || [];
      for (let i = 0; i < children.length; i++) walk(children[i]);
      if (isBlock && out.length && out[out.length - 1] !== '\n') out.push('\n');
    }
    walk(rawNode);
    return out
      .join('')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function transformHash(hash) {
    let transformed = '';
    for (let i = 0; i < 32; i += 8) {
      transformed += parseInt(hash.slice(i, i + 8), 16).toString(36);
    }
    return transformed;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'eporner',
    name: 'Eporner',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#e84b39',
    description: '成人视频目录、搜索与多清晰度播放',
    homepage: `${BASE}/`,
    domains: ['eporner.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['eporner\\.com/video-([A-Za-z0-9]{1,32})(?:/|[?#]|$)'],
    idPattern: '^[A-Za-z0-9]{1,32}$',
    defaultFeed: 'recommended',
    searchHint: '搜索作品名或标签',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommended', label: '推荐', options: BROWSE_FILTERS, layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'category', label: '分类', default: 'all', dynamic: true, options: [] },
          { key: 'sort', label: '排序', default: 'top-weekly', options: SORT_OPTIONS },
        ],
      },
    ],
    searchFilters: BROWSE_FILTERS,

    async filterOptions(req) {
      const r = req && typeof req === 'object' ? req : {};
      if (r.scope !== 'feed' || r.feed !== 'categories' || r.filter !== 'category') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const doc = await htmlGet(this.http, '/cats/');
      const values = new Map([['all', '全部']]);
      for (const a of doc.select('a[href]')) {
        const u = siteUrl(a.attr('href'));
        if (!u) continue;
        const m = /^\/cat\/([a-z0-9-]+)\/$/.exec(u.pathname);
        if (!m || m[1] === 'all' || values.has(m[1])) continue;
        const heading = a.selectFirst('h2, h3, .ctt');
        const img = a.selectFirst('img');
        const label = Jmlis.utils.collapseWhitespace(
          (heading ? heading.text() : '') || (img ? img.attr('alt') : '') || a.text()
        );
        if (label) values.set(m[1], label);
      }
      if (values.size < 2) {
        throw Jmlis.error('PARSE', '分类列表解析失败');
      }
      return Array.from(values.entries()).map(([value, label]) => ({ value, label }));
    },

    async feed(key, req = {}) {
      if (key === 'categories') return categoryFeed(this.http, req);
      if (key !== 'recommended') throw Jmlis.error('CONFIG', '未知推荐列表');
      return listing(this.http, req);
    },

    async searchSuggestions(keyword) {
      const q = String(keyword == null ? '' : keyword).trim();
      if (!q) return [];
      const doc = await htmlGet(this.http, `/suggest/${encodeURIComponent(q)}/video/?layout=sections`);
      const out = [];
      for (const row of doc.select('a[id^="sugga"]').slice(0, 10)) {
        const labelEl = row.selectFirst('.qslabel, .qsstarname');
        const word = Jmlis.utils.collapseWhitespace(
          row.attr('title') || (labelEl ? labelEl.text() : '') || row.text()
        );
        if (word) out.push({ keyword: word, label: word, subtitle: '' });
      }
      return out;
    },

    async search(req = {}) {
      const q = String((req && req.keyword) || '').trim();
      if (!q) return { items: [], page: 1, hasNext: false };
      return listing(this.http, req, q);
    },

    async detail(value) {
      const id = validId(value);
      const data = await apiGet(this.http, '/id/', { id });
      const v = (data && data.video) || data;
      const item = mapApiItem(v);
      if (!item) {
        throw Jmlis.error('NOT_FOUND', '视频不存在');
      }
      const tags = String((v && v.keywords) || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((name) => ({ name, keyword: name }));
      const stats = {};
      if (item.views !== undefined) stats.views = item.views;
      if (item.likes !== undefined) stats.likes = item.likes;
      const detailObj = Object.assign({}, item, {
        description: String((v && v.description) || ''),
        tags,
        chapters: null,
        singleChapterId: id,
      });
      if (Object.keys(stats).length) detailObj.stats = stats;
      return detailObj;
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number((req && req.page) || 1)));
      if (req && req.sort && req.sort !== 'default') {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      if (page > 1) return { items: [], page, hasNext: false };
      const pageUrl = `${BASE}/video-${id}/`;
      const doc = await htmlGet(this.http, pageUrl);
      const area = doc.selectFirst('#commentdivleft');
      if (!area) return { items: [], page, hasNext: false };

      const roots = [];
      const stack = [];
      const seen = new Set();
      for (const row of area.select('.commbox[id][itemprop="comment"]')) {
        const cidMatch = /^c(\d+)$/.exec(row.attr('id'));
        const cid = cidMatch ? cidMatch[1] : '';
        if (!cid || seen.has(cid)) continue;
        const bodyEl = row.selectFirst('[itemprop="commentText"]');
        const body = bodyEl ? extractPlainText(bodyEl.__raw) : '';
        if (!body) continue;

        const authorEl = row.selectFirst('[itemprop="creator"]');
        const avatarEl = row.selectFirst('.commboxprofile img');
        const dateEl = row.selectFirst('[itemprop="commentTime"] small');
        const likesEl = row.selectFirst('.commboxvote');
        const indentMatch = /margin-left:\s*(\d+)px/.exec(row.attr('style'));
        const indent = indentMatch ? Number(indentMatch[1]) : 0;

        while (stack.length && stack[stack.length - 1].indent >= indent) {
          stack.pop();
        }
        const parent = stack.length ? stack[stack.length - 1].item : null;
        const author = {
          name: Jmlis.utils.collapseWhitespace(authorEl ? authorEl.text() : ''),
        };
        const authorUrl = authorEl ? safeHttps(authorEl.attr('href'), pageUrl) : '';
        const avatarUrl = avatarEl ? safeHttps(avatarEl.attr('src'), pageUrl) : '';
        if (authorUrl) author.url = authorUrl;
        if (avatarUrl) author.avatar = avatarUrl;

        const item = {
          id: cid,
          author,
          body,
          date: Jmlis.utils.collapseWhitespace(dateEl ? dateEl.text() : ''),
          likes: Number(likesEl ? likesEl.text() : 0) || 0,
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        };
        if (parent) {
          item.parentId = parent.id;
          parent.replies.push(item);
        } else {
          roots.push(item);
        }
        seen.add(cid);
        stack.push({ indent, item });
      }

      const allItems = [];
      function finalize(list) {
        for (const item of list) {
          item.replyCount = item.replies.length;
          item.repliesAvailable = item.replies.length > 0;
          allItems.push(item);
          if (item.replies.length) finalize(item.replies);
        }
      }
      finalize(roots);

      if (req && req.parentId != null && String(req.parentId).trim() !== '') {
        const pid = String(req.parentId).trim();
        const found = allItems.find((item) => item.id === pid);
        return { items: found ? found.replies : [], page, hasNext: false };
      }
      return { items: roots, page, hasNext: false };
    },

    async videos(value) {
      const id = validId(value);
      const data = await apiGet(this.http, '/id/', { id });
      const v = (data && data.video) || data;
      let hash = String((v && v.hash) || '');
      const rawPageUrl = String((v && v.url) || `${BASE}/video-${id}/`);
      const pageUrl = safeHttps(rawPageUrl) || `${BASE}/video-${id}/`;

      if (!/^[a-f0-9]{32}$/i.test(hash)) {
        const pageRes = await this.http.get(pageUrl, { timeout: 30000 });
        if (pageRes.status === 404) {
          throw Jmlis.error('NOT_FOUND', '视频不存在', { statusCode: 404 });
        }
        if (!isOk(pageRes)) {
          throw Jmlis.error('HTTP', 'Eporner 详情页请求失败', { statusCode: pageRes.status });
        }
        const match = String(pageRes.body || '').match(/EP\.video\.player\.hash\s*=\s*['"]([a-f0-9]{32})['"]/i);
        hash = match ? match[1] : '';
      }
      if (!/^[a-f0-9]{32}$/i.test(hash)) {
        throw Jmlis.error('UNSUPPORTED', '此视频没有可用的 MP4');
      }

      const transformed = transformHash(hash);
      const res = await this.http.get(`${BASE}/xhr/video/${encodeURIComponent(id)}`, {
        params: {
          hash: transformed,
          device: 'generic',
          domain: 'www.eporner.com',
          fallback: 'false',
        },
        timeout: 30000,
      });
      if (!isOk(res)) {
        throw Jmlis.error('HTTP', 'Eporner 媒体请求失败', { statusCode: res.status });
      }
      const mediaData = parseJsonBody(res, 'Eporner 返回的媒体无效');
      const sources = (mediaData && mediaData.sources) || {};
      const out = [];
      const seen = new Set();
      const pushSource = (label, entry, format) => {
        const rawSrc = typeof entry === 'string' ? entry : (entry && (entry.src || entry.url));
        const url = safeHttps(rawSrc);
        if (!url || seen.has(url)) return;
        seen.add(url);
        const qm = /^(\d+)/.exec(String(label || '').trim());
        const qNum = qm ? Number(qm[1]) : 0;
        out.push({
          url,
          format,
          label: qNum ? `${qNum}P` : (format === 'hls' ? 'HLS' : String(label || 'MP4')),
          quality: qNum ? `${qNum}p` : 'auto',
          headers: { Referer: `${BASE}/` },
        });
      };
      const mp4Map = sources.mp4 && typeof sources.mp4 === 'object' ? sources.mp4 : null;
      if (mp4Map) {
        for (const [label, entry] of Object.entries(mp4Map)) {
          pushSource(label, entry, 'mp4');
        }
      }
      const hlsSources = sources.hls;
      if (typeof hlsSources === 'string') {
        pushSource('auto', hlsSources, 'hls');
      } else if (hlsSources && typeof hlsSources === 'object') {
        for (const [label, entry] of Object.entries(hlsSources)) {
          pushSource(label, entry, 'hls');
        }
      }
      if (!mp4Map && !hlsSources && typeof sources === 'object') {
        for (const [label, entry] of Object.entries(sources)) {
          const rawSrc = typeof entry === 'string' ? entry : (entry && (entry.src || entry.url));
          const isHls = /\.m3u8(?:[?#]|$)/i.test(String(rawSrc || ''));
          pushSource(label, entry, isHls ? 'hls' : 'mp4');
        }
      }
      out.sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
      if (!out.length) {
        throw Jmlis.error('UNSUPPORTED', '此视频没有可用的播放地址');
      }
      out[0].preferred = true;
      return out;
    },
  });
})();
