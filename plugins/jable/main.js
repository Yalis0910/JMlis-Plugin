(() => {
  const BASE = 'https://jable.tv';
  const CATALOG_LEAF_RE = /^\/categories\/[a-zA-Z0-9_%+-]+\/$/;
  const CATALOG_INDEX_RE = /^\/categories\/?$/;
  const ID_RE = /^[a-z0-9][a-z0-9-]{1,120}$/;
  const CATEGORY_FILTER_RE = /^\/(?:categories|tags|models)\/[a-zA-Z0-9_%+-]+\/$/;
  const FEED_ROUTES = {
    hot: ['/hot/', 'video_viewed_week'],
    'today-hot': ['/hot/', 'video_viewed_today'],
    'monthly-hot': ['/hot/', 'video_viewed_month'],
    new: ['/latest-updates/', ''],
    release: ['/new-release/', ''],
  };

  let categoryCache = null;

  function isChallengeHtml(body) {
    return /just a moment|cf-browser-verification|challenge-running/i.test(String(body || ''));
  }

  function isPublicHttpsUrl(raw, base = BASE) {
    const u = Jmlis.url.parse(String(raw || '').trim(), base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = String(u.hostname || '').toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return null;
    return u;
  }

  function validId(id) {
    const value = String(id || '').trim().toLowerCase();
    if (!ID_RE.test(value)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return value;
  }

  function identity(id, labels = '') {
    const code = id.replace(/(?:-(?:uncensored-leak|uncensored|chinese-subtitle|english-subtitle))+$/, '');
    const editions = [];
    const text = id + ' ' + labels;
    if (/uncensored-leak|无码流出|無碼流出/i.test(text)) editions.push('无码流出');
    else if (/uncensored|无码|無碼/i.test(text)) editions.push('无码');
    if (/chinese-subtitle|中文字幕/i.test(text)) editions.push('中文字幕');
    if (/english-subtitle|英文字幕/i.test(text)) editions.push('英文字幕');
    const workCode = /^(?:\d{0,4}[a-z]{2,12}-\d{2,8}[a-z]?|fc2-ppv-\d{2,12})$/i.test(code) ? code.toUpperCase() : '';
    return { workCode, editions };
  }

  async function getPage(ctx, path, params = {}) {
    const res = await ctx.http.get(`${BASE}${path}`, { params });
    const body = String(res.body || '');
    if (res.status === 403 && isChallengeHtml(body)) {
      throw Jmlis.error('CLOUDFLARE', '需要完成 Cloudflare 安全验证');
    }
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `JableTV HTTP ${res.status}`, { statusCode: res.status });
    }
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    return { html: body, doc: await Jmlis.html.parse(body) };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const card of doc.select('.video-img-box')) {
      const a = card.selectFirst('.detail a[href]');
      const img = card.selectFirst('.img-box img');
      const match = a && /^https:\/\/jable\.tv\/videos\/([a-z0-9][a-z0-9-]{1,120})\/$/.exec(a.attr('href') || '');
      const coverRaw = img ? (img.attr('data-src') || img.attr('src') || '') : '';
      const coverUrl = isPublicHttpsUrl(coverRaw);
      const title = a ? Jmlis.utils.collapseWhitespace(a.text()) : '';
      if (!match || !title || !coverUrl || seen.has(match[1])) continue;
      seen.add(match[1]);
      const labels = card.select('.label, .badge').map((el) => el.text()).join(' ');
      const durationEl = card.selectFirst('.label');
      items.push({
        id: match[1],
        title,
        cover: coverUrl.href,
        coverAspect: 16 / 9,
        duration: durationEl ? Jmlis.utils.collapseWhitespace(durationEl.text()) : '',
        mediaKind: 'video',
        ...identity(match[1], labels),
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
    collect((await getPage(ctx, '/')).doc);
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
    const { doc } = await getPage(ctx, path + (page > 1 ? page + '/' : ''), params);
    let totalPages = page;
    for (const a of doc.select('.pagination a[href]')) {
      const m = /\/(\d+)\/(?:[?#]|$)/.exec(a.attr('href') || '');
      if (m) totalPages = Math.max(totalPages, Number(m[1]));
    }
    return { items: parseCards(doc), page, totalPages, hasNext: page < totalPages };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'jable',
    name: 'JableTV',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'jav',
    language: 'zh-Hant',
    color: '#14B8A6',
    description: 'JAV 视频，支持热门榜单、分类筛选、搜索、相关推荐与 HLS 播放（需过盾）',
    homepage: BASE,
    domains: ['jable.tv'],
    network: { mode: 'browser', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['jable\\.tv/videos/([a-z0-9][a-z0-9-]{1,120})(?:/|[?#]|$)'],
    idPattern: '^[a-z0-9][a-z0-9-]{1,120}$',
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
      { key: 'release', label: '最新上市', layout: 'grid', pagination: 'paged' },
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
      return listing(this, route[0], req, route[1] ? { sort_by: route[1] } : {});
    },

    async search(req = {}) {
      const category = (req.filters || {}).category;
      if (typeof category === 'string' && CATEGORY_FILTER_RE.test(category)) {
        return listing(this, category, req);
      }
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, totalPages: 1, hasNext: false };
      return listing(this, '/search/' + encodeURIComponent(keyword) + '/', req);
    },

    async detail(value) {
      const id = validId(value);
      const { doc } = await getPage(this, `/videos/${id}/`);
      const titleEl = doc.selectFirst('.video-info h4');
      const title = titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '';
      if (!title) throw Jmlis.error('NOT_FOUND', '影片不存在');
      const imgEl = doc.selectFirst('meta[property="og:image"]');
      const descEl = doc.selectFirst('.video-info .desc');
      const tags = [];
      for (const a of doc.select('.video-info .tags a[href], .video-info .models a[href]')) {
        const m = /^https:\/\/jable\.tv(\/(categories|tags|models)\/[a-zA-Z0-9_%+-]+\/)$/.exec(a.attr('href') || '');
        const tooltip = a.selectFirst('[data-original-title], [title]');
        const name = Jmlis.utils.collapseWhitespace(
          (tooltip && (tooltip.attr('data-original-title') || tooltip.attr('title'))) || a.text()
        );
        if (m && name) tags.push({ name, keyword: '', filters: { category: m[1] } });
      }
      const idInfo = identity(id, tags.map((t) => t.name).join(' '));
      const related = parseCards(doc).filter((i) => i.id !== id);
      return {
        id,
        title,
        cover: imgEl ? imgEl.attr('content') : '',
        coverAspect: 16 / 9,
        ...idInfo,
        variants: idInfo.workCode ? related.filter((i) => i.workCode === idInfo.workCode) : [],
        url: `${BASE}/videos/${id}/`,
        description: descEl ? Jmlis.utils.collapseWhitespace(descEl.text()) : '',
        authors: tags.filter((t) => t.filters.category.startsWith('/models/')).map((t) => t.name),
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
        singleChapterId: id,
        mediaKind: 'video',
        related,
      };
    },

    async related(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (page > 1) return { items: [], page, hasNext: false };
      const { doc } = await getPage(this, `/videos/${id}/`);
      return { items: parseCards(doc).filter((i) => i.id !== id), page, hasNext: false };
    },

    async videos(value) {
      const id = validId(value);
      const { html } = await getPage(this, `/videos/${id}/`);
      const match = /\bhlsUrl\s*=\s*['"](https:\/\/[^'"\s]+)['"]/.exec(html);
      const media = match ? isPublicHttpsUrl(match[1], BASE) : null;
      if (!media || !/\.m3u8$/i.test(media.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '此影片没有可用的 HLS 清晰度');
      }
      const quality = Number(this.settings && this.settings.quality) || 1080;
      return [{
        url: media.href,
        quality: String(quality),
        label: '原画',
        format: 'hls',
        preferred: true,
        headers: { Referer: `${BASE}/videos/${id}/`, Origin: BASE },
      }];
    },
  });
})();
