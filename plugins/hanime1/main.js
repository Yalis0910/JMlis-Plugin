(() => {
  const BASE = 'https://hanime1.me';
  const GENRES = ['全部', '裏番', '泡麵番', 'Motion Anime', '3DCG', '2.5D', '2D動畫', 'AI生成', 'MMD', 'Cosplay'];
  const GENRE_OPTIONS = [
    { value: '@setting', label: '跟随设置' },
    ...GENRES.map((g) => ({ value: g, label: g })),
  ];
  const SORTS = [
    { value: '', label: '相关度' },
    { value: '最新上市', label: '最新上市' },
    { value: '最新上傳', label: '最新上传' },
    { value: '本日排行', label: '今日热门' },
    { value: '本週排行', label: '本周热门' },
    { value: '本月排行', label: '本月热门' },
    { value: '觀看次數', label: '观看最多' },
    { value: '讚好比例', label: '好评最多' },
    { value: '時長最長', label: '时长最长' },
  ];
  const BROWSE_FILTERS = [
    {
      key: 'genre',
      label: '类型',
      default: '全部',
      options: GENRE_OPTIONS,
    },
    {
      key: 'sort',
      label: '排序',
      default: '',
      options: SORTS,
    },
  ];

  function watchId(href) {
    try {
      const u = new URL(String(href || ''), BASE);
      if (u.origin !== BASE || u.pathname !== '/watch' || u.username || u.password) return '';
      const v = u.searchParams.get('v') || '';
      return /^\d{1,8}$/.test(v) ? v : '';
    } catch (_) {
      return '';
    }
  }

  function safeHttps(raw) {
    const u = Jmlis.url.parse(String(raw || '').trim(), BASE);
    return u && u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  }

  function mediaUrl(value) {
    try {
      const u = new URL(String(value || '').trim(), BASE);
      if (u.protocol !== 'https:' || u.username || u.password) return '';
      if (!/\.mp4$/i.test(u.pathname)) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function resolveGenre(settings, value) {
    const fallback = (settings && settings.genre) || '裏番';
    const g = value === '@setting' || value === undefined ? fallback : value;
    return g === '全部' ? '' : (g || '');
  }

  function parseCards(doc, playlist = false) {
    const titles = new Map();
    if (playlist) {
      for (const a of doc.select('a[href*="watch?"]')) {
        const id = watchId(a.attr('href'));
        if (!id || a.selectFirst('img')) continue;
        const t = Jmlis.utils.collapseWhitespace(a.text());
        if (t) titles.set(id, t);
      }
    }

    const seen = new Set();
    const items = [];
    const selector = 'div[class^="horizontal-card"], div[class^="video-item-container"], .playlist-hover-wrap[data-href], a[href*="watch?"]';
    for (const card of doc.select(selector)) {
      const nestedLink = card.selectFirst('a[href*="watch?"]');
      const href = card.attr('data-href') || card.attr('href') || (nestedLink ? nestedLink.attr('href') : '');
      const id = watchId(href);
      if (!id || seen.has(id)) continue;

      const img = card.selectFirst('img.main-thumb, img[class^="main-thumb"]') || card.selectFirst('img');
      if (!img) continue;

      let cover = '';
      for (const attrName of ['data-src', 'data-original', 'src']) {
        const candidate = safeHttps(img.attr(attrName));
        if (candidate) {
          cover = candidate;
          break;
        }
      }
      if (!cover) continue;

      const titleSel = '.home-rows-videos-title, .card-mobile-title, h4.video-title, h4, .title';
      const titleEl = card.selectFirst(titleSel);
      const title = Jmlis.utils.collapseWhitespace(
        titles.get(id) ||
        (titleEl ? titleEl.text() : '') ||
        card.attr('title') ||
        img.attr('alt') ||
        img.attr('title') ||
        (playlist ? `#${id}` : '')
      );
      if (!title) continue;

      seen.add(id);
      const durEl = card.selectFirst('.card-mobile-duration, .duration, div[class^="duration"]');
      const durMatch = durEl ? durEl.text().match(/(?:\d+:)?\d{1,2}:\d{2}/) : null;
      const portrait = /\/image\/cover\//.test(cover);
      items.push({
        id,
        title,
        cover,
        coverAspect: portrait ? 268 / 394 : 16 / 9,
        duration: durMatch ? durMatch[0] : '',
        mediaKind: 'video',
      });
    }
    return items;
  }

  function maxPage(doc) {
    let max = 0;
    const skip = doc.selectFirst('input#skip-page-input');
    if (skip) {
      const m = (skip.attr('oninput') || '').match(/validateNumberInput\s*\(\s*this\s*,\s*\d+\s*,\s*(\d+)\s*\)/);
      if (m) max = Math.max(max, Number(m[1]) || 0);
      max = Math.max(max, Number(skip.attr('max')) || 0);
    }
    for (const a of doc.select('a.page-link, ul.pagination a[href]')) {
      const m = (a.attr('href') || '').match(/[?&]page=(\d+)/);
      if (m) max = Math.max(max, Number(m[1]) || 0);
    }
    return max || null;
  }

  function parseSources(doc, download = false) {
    const found = new Map();
    function add(rawUrl, label = '') {
      const url = mediaUrl(rawUrl);
      if (!url) return;
      const named = String(label || '').match(/(?:^|\D)(\d{3,4})\s*p?(?:$|\s)/i);
      const pathM = url.split('?')[0].match(/[-_](\d{3,4})p\.mp4$/i);
      const q = /\b4k\b/i.test(label) ? 2160 : Number((named && named[1]) || (pathM && pathM[1]) || 0);
      const quality = q >= 144 && q <= 4320 ? q : 0;
      if (!found.has(quality)) found.set(quality, url);
    }

    const player = doc.selectFirst('#player-div-wrapper');
    const root = player || doc;
    for (const s of root.select('video source[src], video[src]')) {
      add(s.attr('src'), s.attr('size') || s.attr('label'));
    }

    if (player || download || !found.size) {
      const scope = download ? doc : root;
      for (const el of scope.select('[data-url*=".mp4"], a[href*=".mp4"]')) {
        const rawUrl = el.attr('data-url') || el.attr('href');
        const hasQualityAttr = Boolean(el.attr('data-quality') || el.attr('size'));
        if (!player && !/[-_]\d{3,4}p\.mp4(?:[?#]|$)/i.test(rawUrl) && !(download && hasQualityAttr)) {
          continue;
        }
        add(rawUrl, el.attr('size') || el.attr('data-quality') || el.text());
      }
    }

    if (player && !found.size) {
      for (const scriptEl of player.select('script')) {
        const code = scriptEl.rawText ? scriptEl.rawText() : scriptEl.text();
        const sm = String(code || '').match(/\b(?:const|let|var)\s+source\s*=\s*['"](https:\/\/[^'"\s]+\.mp4(?:\?[^'"\s]*)?)['"]/i);
        if (sm) add(sm[1], '');
      }
    }

    return [...found.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([quality, url]) => ({
        quality,
        url,
      }));
  }

  async function getDoc(ctx, path, params = {}) {
    const res = await ctx.http.get(`${BASE}${path}`, { params });
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `Hanime1 返回 HTTP ${res.status}`, { statusCode: res.status });
    }
    return Jmlis.html.parse(res.body);
  }

  async function searchPage(ctx, params, page) {
    const p = Math.max(1, Number(page) || 1);
    const query = {};
    for (const [k, v] of Object.entries(params || {})) {
      if (v) query[k] = v;
    }
    if (p > 1) query.page = String(p);

    const tags = Array.isArray(query.tags) ? query.tags.filter(Boolean) : [];
    delete query.tags;
    let path = '/search';
    if (tags.length) {
      path += '?' + tags.map((t) => `tags%5B%5D=${encodeURIComponent(String(t))}`).join('&');
    }

    const doc = await getDoc(ctx, path, query);
    const items = parseCards(doc);
    const mp = maxPage(doc);
    const totalPages = items.length ? Math.max(mp || 1, p) : mp;
    return {
      items,
      page: p,
      totalPages,
      hasNext: Boolean(totalPages && p < totalPages),
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'hanime1',
    name: 'Hanime1',
    version: '1.0.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'anime',
    language: 'zh',
    color: '#E5355F',
    description: '里番、泡面番与 3D 动画，支持多清晰度在线播放（需过盾）',
    homepage: BASE,
    domains: ['hanime1.me'],
    network: { mode: 'browser', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['hanime1\\.(?:me|com)/watch\\?v=(\\d+)'],
    idPattern: '^(\\d{1,8})$',
    settings: [
      {
        key: 'genre',
        type: 'select',
        label: '默认类型',
        default: '裏番',
        options: GENRES.map((g) => ({ value: g, label: g })),
      },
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
    defaultFeed: 'ranking',
    feeds: [
      {
        key: 'ranking',
        label: '排行榜',
        options: [
          {
            key: 'period',
            label: '周期',
            default: '本週排行',
            options: [
              { value: '本日排行', label: '日榜' },
              { value: '本週排行', label: '周榜' },
              { value: '本月排行', label: '月榜' },
              { value: '觀看次數', label: '总榜' },
            ],
          },
        ],
      },
      { key: 'category', label: '分类', options: BROWSE_FILTERS },
      { key: 'latest', label: '最新上市' },
      { key: 'uploads', label: '最新上传' },
    ],
    searchHint: '搜索作品名、标签或作者',
    searchFilters: BROWSE_FILTERS,

    async feed(feedKey, req = {}) {
      if (feedKey === 'category') {
        return this.search({
          keyword: '',
          page: req.page,
          cursor: req.cursor,
          filters: req.options || {},
        });
      }
      const g = resolveGenre(this.settings, undefined);
      const page = Math.max(1, Number(req.page) || 1);
      if (feedKey === 'ranking') {
        return searchPage(this, { genre: g, sort: (req.options && req.options.period) || '本週排行' }, page);
      }
      if (feedKey === 'uploads') {
        return searchPage(this, { genre: g, sort: '最新上傳' }, page);
      }
      return searchPage(this, { genre: g, sort: '最新上市' }, page);
    },

    async search(req = {}) {
      const f = req.filters || {};
      const tags = Array.isArray(f.tags) ? f.tags : (f.tags ? [f.tags] : []);
      return searchPage(this, {
        query: String(req.keyword || '').trim(),
        genre: resolveGenre(this.settings, f.genre),
        sort: f.sort || '',
        tags,
      }, req.page || 1);
    },

    async detail(value) {
      const id = String(value || '').trim();
      if (!/^\d{1,8}$/.test(id)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
      const doc = await getDoc(this, '/watch', { v: id });
      const titleEl = doc.selectFirst('#shareBtn-title');
      const ogTitle = doc.selectFirst('meta[property="og:title"]');
      const title = Jmlis.utils.collapseWhitespace(
        (titleEl ? titleEl.text() : '') ||
        (ogTitle ? ogTitle.attr('content').replace(/\s*-\s*Hanime1\.me\s*$/i, '') : '')
      );
      if (!title) throw Jmlis.error('NOT_FOUND', `Hanime1 影片 ${id} 不存在或需要登录`);

      const panelEl = doc.selectFirst('.video-description-panel');
      const panelText = panelEl ? panelEl.text() : '';
      const vd = panelText.match(/(?:觀看次數|观看次数)：\s*([\d.,]+\s*[萬万億亿]?)次\s*(\d{4}-\d{2}-\d{2})?/);
      const views = vd ? Jmlis.utils.parseCount(vd[1]) : null;
      const uploaded = vd && vd[2] ? vd[2] : '';

      const subEl = doc.selectFirst('.video-description-panel div:not(.hidden-xs)');
      const videoEl = doc.selectFirst('video');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const descEl = doc.selectFirst('.video-caption-text');
      const ogDesc = doc.selectFirst('meta[property="og:description"]');
      const artistEl = doc.selectFirst('#video-artist-name');

      const seenTags = new Set();
      const tagItems = [];
      for (const a of doc.select('.single-video-tag a')) {
        const href = a.attr('href') || '';
        const tm = href.match(/tags%5B%5D=([^&]+)|tags\[\]=([^&]+)/);
        if (!tm) continue;
        const name = Jmlis.utils.collapseWhitespace(a.text().replace(/\u00a0/g, ' '));
        if (!name || seenTags.has(name)) continue;
        seenTags.add(name);
        let rawTag = name;
        try { rawTag = decodeURIComponent(tm[1] || tm[2]); } catch (_) {}
        tagItems.push({
          name,
          keyword: '',
          filters: { tags: [rawTag], genre: '全部' },
        });
      }

      const playlistEl = doc.selectFirst('#playlist-scroll');
      const series = playlistEl ? parseCards(playlistEl, true) : [];
      const seriesIds = new Set(series.map((s) => s.id));
      const relatedRoot = doc.selectFirst('#related-tabcontent') || doc;
      const related = parseCards(relatedRoot)
        .filter((item) => item.id !== id && !seriesIds.has(item.id))
        .slice(0, 24);

      const artist = artistEl ? Jmlis.utils.collapseWhitespace(artistEl.text()) : '';
      return {
        id,
        title,
        subtitle: subEl ? Jmlis.utils.collapseWhitespace(subEl.text()) : '',
        cover: safeHttps((videoEl && videoEl.attr('poster')) || (ogImg && ogImg.attr('content'))),
        coverAspect: 16 / 9,
        url: `${BASE}/watch?v=${id}`,
        authors: artist ? [artist] : [],
        views,
        uploaded,
        description: (descEl ? descEl.text() : '') || (ogDesc ? ogDesc.attr('content') : ''),
        chapters: null,
        singleChapterId: id,
        mediaKind: 'video',
        tags: tagItems.length ? [{ namespace: 'tag', label: '标签', tags: tagItems }] : [],
        series,
        related,
      };
    },

    async videos(value) {
      const id = String(value || '').trim();
      if (!/^\d{1,8}$/.test(id)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
      const [watchDoc, dlDoc] = await Promise.all([
        getDoc(this, '/watch', { v: id }),
        getDoc(this, '/download', { v: id }).catch(() => null),
      ]);
      const merged = new Map();
      for (const s of [...parseSources(watchDoc, false), ...(dlDoc ? parseSources(dlDoc, true) : [])]) {
        if (!merged.has(s.quality)) merged.set(s.quality, s.url);
      }
      if (merged.size > 1) merged.delete(0);
      const list = [...merged.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([q, url]) => ({
          quality: String(q || 0),
          label: q ? `${q}P` : '原画',
          url,
          format: 'mp4',
          headers: { Referer: `${BASE}/` },
        }));
      if (!list.length) {
        throw Jmlis.error('NOT_FOUND', '没有找到可用的视频源（可能需要登录或过盾）');
      }
      const preferred = Number(this.settings && this.settings.quality) || 1080;
      const best = list.find((s) => Number(s.quality) <= preferred) || list[list.length - 1];
      best.preferred = true;
      return list;
    },
  });
})();
