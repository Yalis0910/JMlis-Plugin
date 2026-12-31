/* 黄豆短剧：仅解析当前站点公开页面；播放时重新读取指定集的签名地址。 */
(() => {
  const BASE = 'https://aihuangdou.com';
  const COVER_ASPECT = 360 / 640;
  const FALLBACK_HOSTS = {
    'mts.hhjd.mobi': ['ts.zhixunkeji.xyz', 'tx.doudou520.online'],
  };

  const RANKING_OPTIONS = [
    { value: 'hot', label: '热门榜' },
    { value: 'week', label: '推荐榜' },
    { value: 'rising', label: '潜力榜' },
  ];
  const CATEGORY_OPTIONS = [
    { value: 'duanju', label: 'AI短剧' },
    { value: 'manju', label: 'AI 漫剧' },
    { value: 'mogai', label: 'AI 魔改' },
  ];
  const SORT_OPTIONS = [
    { value: 'hot', label: '热门' },
    { value: 'new', label: '最新' },
    { value: 'score', label: '高分推荐' },
    { value: 'collect', label: '收藏' },
  ];
  const CHANNEL_MAP = {
    duanju: 'duanju',
    manju: 'dongman-sm',
    mogai: 'videos',
  };

  function absolute(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const u = Jmlis.url.parse(value.trim(), BASE);
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password) return '';
    return u.href;
  }

  function pageNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : 1;
  }

  function workId(value) {
    const id = String(value || '');
    if (!/^[1-9]\d*$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    }
    return id;
  }

  function nodeText(node) {
    return node ? node.text() : '';
  }

  function imageUrl(img) {
    return img ? absolute(img.attr('data-src') || img.attr('src')) : '';
  }

  async function fetchPage(plugin, path, params) {
    const res = await plugin.http.get(BASE + path, {
      params,
      headers: {
        Referer: `${BASE}/`,
        'Cache-Control': 'no-cache',
      },
    });
    if (res.status === 401) throw Jmlis.error('LOGIN_REQUIRED', 'AI短剧需要登录后访问');
    if (res.status === 403) throw Jmlis.error('BLOCKED', '访问受限');
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', 'AI短剧请求失败', { statusCode: res.status });
    }
    const html = String(res.body || '');
    const doc = await Jmlis.html.parse(html);
    return { html, doc };
  }

  async function fetchDocument(plugin, path, params) {
    const { doc } = await fetchPage(plugin, path, params);
    return doc;
  }

  function extractInitialData(html) {
    const re = /<script\b[^>]*\bid\s*=\s*(?:"videoInitialData"|'videoInitialData'|videoInitialData)(?:\s[^>]*)?>([\s\S]*?)<\/script>/i;
    const m = re.exec(String(html || ''));
    if (!m || !m[1]) return null;
    try {
      const parsed = JSON.parse(m[1]);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function parseCards(root, ranking = false) {
    const items = [];
    const seen = new Set();
    if (!root) return items;
    const selector = ranking ? '.rank-lead, .rank-runner, .rank-row' : '.drama-card';
    for (const card of root.select(selector)) {
      const a = card.selectFirst('a[href*="/drama/"]');
      const href = a ? absolute(a.attr('href')) : '';
      const parsed = href ? Jmlis.url.parse(href, BASE) : null;
      const match =
        parsed && parsed.origin === BASE
          ? /\/drama\/([1-9]\d*)\/$/.exec(parsed.pathname)
          : null;
      const img = a ? a.selectFirst('img') : null;
      const title = nodeText(card.selectFirst('h3, h2'));
      if (!match || !img || !title || seen.has(match[1])) continue;
      seen.add(match[1]);
      const width = Number(img.attr('width'));
      const height = Number(img.attr('height'));
      const score = parseFloat(nodeText(card.selectFirst('.card-score')));
      items.push({
        id: match[1],
        title,
        cover: imageUrl(img),
        coverAspect: width > 0 && height > 0 ? width / height : COVER_ASPECT,
        subtitle: nodeText(card.selectFirst('.eps-flag')),
        rating: score > 0 ? score : null,
      });
    }
    return items;
  }

  function parseList(doc, page, fragment = false) {
    const root = fragment ? doc : doc.selectFirst('main');
    const body = root ? root.selectFirst('.drama-grid, .result-list.is-video') : null;
    if (!body) throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
    const pager = root.selectFirst('[data-page-jump]');
    if (pager && Number(pager.attr('data-page')) !== page) {
      throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
    }
    const totalPages = pager ? Number(pager.attr('data-pages')) : 1;
    if (!Number.isSafeInteger(totalPages) || totalPages < 1) {
      throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
    }
    const items = parseCards(body);
    return {
      items,
      page,
      totalPages,
      hasNext: items.length > 0 && page < totalPages,
    };
  }

  function parseEpisodes(doc, id) {
    const grid = doc.selectFirst('#nineEpisodeGrid');
    if (!grid && nodeText(doc.selectFirst('.detail-cover-status')) === '单片上线') {
      return null;
    }
    if (!grid) throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
    const chapters = [];
    const seen = new Set();
    for (const a of grid.select('a[href]')) {
      const u = Jmlis.url.parse(a.attr('href'), BASE);
      const m = u ? /^\/video\/([1-9]\d*)\/(?:([1-9]\d*)\/)?$/.exec(u.pathname) : null;
      if (!u || u.origin !== BASE || !m || m[1] !== id) continue;
      const ep = m[2] || '1';
      if (seen.has(ep)) continue;
      seen.add(ep);
      const rawText = Jmlis.utils.collapseWhitespace(a.text());
      const title = rawText || `第${ep}集`;
      const durEl = a.selectFirst('.ep-dur, .duration, .time');
      const duration = durEl ? Jmlis.utils.collapseWhitespace(durEl.text()) : '';
      const isVip = Boolean(
        a.selectFirst('.vip, .lock, .is-vip, .badge-vip') ||
        /\bvip\b|会员|付费/i.test(a.attr('class') || '') ||
        /\bvip\b|会员|付费/i.test(rawText)
      );
      const chapter = { id: ep, title, mediaType: 'video' };
      if (duration) chapter.duration = duration;
      if (isVip) chapter.locked = true;
      chapters.push(chapter);
    }
    chapters.sort((a, b) => Number(a.id) - Number(b.id));
    if (!chapters.length) {
      throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
    }
    return chapters;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'huangdou',
    name: '黄豆短剧',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'aiDrama',
    color: '#FFC857',
    language: 'zh',
    description: 'AI短剧与漫剧，支持分类、排行、搜索和分集播放',
    homepage: BASE,
    domains: ['aihuangdou.com'],
    linkPatterns: ['aihuangdou\\.com/(?:drama|video)/(\\d+)(?:/|[?#]|$)'],
    idPattern: '^([1-9]\\d*)$',
    imageHeaders: { Referer: `${BASE}/` },
    imageDecrypt: {
      type: 'aes-cbc',
      keyBase64: 'ZjVkOTY1ZGY3NTMzNjI3MA==',
      ivBase64: 'OTdiNjAzOTRhYmMyZmJlMQ==',
    },
    network: { mode: 'native', vpnHint: true },
    defaultFeed: 'recommend',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'grid', pagination: 'infinite' },
      {
        key: 'ranking',
        label: '排行榜',
        layout: 'grid',
        pagination: 'infinite',
        options: [
          {
            key: 'ranking',
            label: '榜单',
            default: 'hot',
            options: RANKING_OPTIONS,
          },
        ],
      },
      {
        key: 'category',
        label: '分类',
        layout: 'grid',
        pagination: 'infinite',
        options: [
          {
            key: 'category',
            label: '类型',
            default: 'duanju',
            options: CATEGORY_OPTIONS,
          },
          {
            key: 'sort',
            label: '排序',
            default: 'hot',
            options: SORT_OPTIONS,
          },
        ],
      },
    ],
    searchHint: '搜索作品名、标签或作者',

    async feed(key, req = {}) {
      const page = pageNumber(req.page);
      const options = req.options || {};
      if (key === 'category') {
        const category = options.category || 'duanju';
        const sort = options.sort || 'hot';
        if (
          !['duanju', 'manju', 'mogai'].includes(category) ||
          !['hot', 'new', 'score', 'collect'].includes(sort)
        ) {
          throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
        }
        const channel = CHANNEL_MAP[category];
        const doc = await fetchDocument(this, '/api/list/fragment', {
          scope: 'ninechannel',
          key: channel,
          sort,
          page,
        });
        return parseList(doc, page, true);
      }
      if (key === 'ranking') {
        const ranking = options.ranking || 'hot';
        if (!['hot', 'week', 'rising'].includes(ranking)) {
          throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
        }
        if (page > 1) return { items: [], page, totalPages: 1, hasNext: false };
        const path = '/rankings/' + (ranking === 'hot' ? '' : ranking + '/');
        const doc = await fetchDocument(this, path);
        const main = doc.selectFirst('main');
        if (!main || !main.selectFirst('.rank-podium')) {
          throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
        }
        return { items: parseCards(main, true), page, totalPages: 1, hasNext: false };
      }
      if (key !== 'recommend') {
        throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
      }
      if (page > 1) return { items: [], page, totalPages: 1, hasNext: false };
      const doc = await fetchDocument(this, '/');
      const hero = doc.selectFirst('main .hero');
      if (!hero) throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
      const items = [];
      const seen = new Set();
      for (const card of hero.select('.hero-card[data-url]')) {
        const match = /^\/drama\/([1-9]\d*)\/$/.exec(card.attr('data-url') || '');
        const title = card.attr('data-title');
        const cover = imageUrl(card.selectFirst('.poster-img'));
        if (!match || !title || !cover || seen.has(match[1])) continue;
        seen.add(match[1]);
        items.push({
          id: match[1],
          title,
          cover,
          coverAspect: COVER_ASPECT,
          rating: Number(card.attr('data-score')) || null,
        });
      }
      if (!items.length) throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
      return { items, page, totalPages: 1, hasNext: false };
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      const page = pageNumber(req.page);
      if (!keyword) return { items: [], page, totalPages: 0, hasNext: false };
      const path = `/search/video/${encodeURIComponent(keyword)}/${page > 1 ? page + '/' : ''}`;
      const doc = await fetchDocument(this, path);
      return parseList(doc, page);
    },

    async detail(value) {
      const id = workId(value);
      const { html, doc } = await fetchPage(this, `/drama/${id}/`);
      const data = extractInitialData(html) || {};
      const top = doc.selectFirst('.detail-top');
      if (!top || top.attr('data-drama-id') !== id) {
        throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
      }
      const title = nodeText(top.selectFirst('h1'));
      if (!title) throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
      const names = top.select('a[href*="/tag/"]').map((a) => nodeText(a)).filter(Boolean);
      const chapters = parseEpisodes(doc, id);
      const authorEl = top.selectFirst('.detail-author, .author-name, a[href*="/author/"], a[href*="/up/"]');
      const author = String(
        data.author || data.creator || (authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '')
      ).trim();
      const statsText = Jmlis.utils.collapseWhitespace(nodeText(top.selectFirst('.detail-stats, .detail-meta')));
      const viewsMatch = /(?:播放|热度|观看)[：:\s]*([\d.,]+\s*[万亿wWkKmM]?)/.exec(statsText);
      const likesMatch = /(?:点赞|喜欢|收藏)[：:\s]*([\d.,]+\s*[万亿wWkKmM]?)/.exec(statsText);
      const views = data.views != null
        ? Jmlis.utils.parseCount(data.views)
        : (viewsMatch ? Jmlis.utils.parseCount(viewsMatch[1]) : 0);
      const likesNum = data.likesNum != null && Number.isFinite(Number(data.likesNum)) && Number(data.likesNum) > 0
        ? Math.floor(Number(data.likesNum))
        : (likesMatch ? Jmlis.utils.parseCount(likesMatch[1]) : 0);
      const dateMatch = /\d{4}-\d{2}-\d{2}/.exec(statsText);
      const uploaded = String(data.time || (dateMatch ? dateMatch[0] : '')).trim();
      const stats = {};
      if (Number.isFinite(views) && views > 0) stats.views = Math.floor(views);
      if (Number.isFinite(likesNum) && likesNum > 0) stats.likes = Math.floor(likesNum);
      const result = {
        id,
        title,
        url: `${BASE}/drama/${id}/`,
        cover: imageUrl(top.selectFirst('.detail-cover img')),
        coverAspect: COVER_ASPECT,
        description: nodeText(top.selectFirst('#nineDetailIntro')),
        authors: author ? [author] : [],
        authorSearch: author ? { keyword: author } : null,
        rating: parseFloat(nodeText(top.selectFirst('.detail-stats em'))) || null,
        mediaType: 'video',
        tags: [
          {
            namespace: 'tag',
            label: '标签',
            tags: [...new Set(names)].map((name) => ({ name, keyword: name })),
          },
        ],
        chapters,
        related: parseCards(doc.selectFirst('.nine-detail-recos')).filter((item) => item.id !== id),
      };
      if (uploaded) result.uploaded = uploaded;
      if (Number.isFinite(views) && views > 0) result.views = Math.floor(views);
      if (Number.isFinite(likesNum) && likesNum > 0) result.likes = String(Math.floor(likesNum));
      if (Object.keys(stats).length) result.stats = stats;
      if (!chapters) result.singleChapterId = '1';
      return result;
    },

    async videos(value, episodeId = '_') {
      const id = workId(value);
      const ep = episodeId === '_' || !episodeId ? '1' : String(episodeId);
      if (!/^[1-9]\d*$/.test(ep)) {
        throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
      }
      const response = await this.http.post(
        `${BASE}/api/videos/${id}/episodes/${ep}/playback`,
        {
          body: '{}',
          headers: {
            'Content-Type': 'application/json',
            Referer: `${BASE}/`,
            Origin: BASE,
          },
        }
      );
      if (response.status === 401 || response.status === 403) {
        throw Jmlis.error('LOGIN_REQUIRED', '需要登录或开通会员后观看', { statusCode: response.status });
      }
      if (response.status < 200 || response.status >= 300) {
        throw Jmlis.error('HTTP', `HTTP ${response.status}`, { statusCode: response.status });
      }
      let result;
      try {
        result = JSON.parse(String(response.body || ''));
      } catch (_) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      const data = result && result.data;
      if (!result || result.status !== 1 || !data) {
        const msg = String((result && result.msg) || '');
        if (/登录|登入|login|unauthorized|vip|会员|付费|权限/i.test(msg)) {
          throw Jmlis.error('LOGIN_REQUIRED', msg || '需要登录或开通会员后观看');
        }
        throw Jmlis.error('NOT_FOUND', msg || 'AI短剧该分集暂无可用播放地址');
      }
      if (
        String(data.id) !== id ||
        String(data.n !== undefined && data.n !== null ? data.n : data.ep) !== ep ||
        data.manifest_method !== 'GET'
      ) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      const headers = { Referer: `${BASE}/` };
      if (data.cdn && data.cdn.m3u8Enabled) {
        if (
          data.cdn.authKey !== 'x-cdn-auth' ||
          typeof data.cdn.authValue !== 'string' ||
          !data.cdn.authValue ||
          !/^[0-9]{1,12}$/.test(String(data.cdn.app))
        ) {
          throw Jmlis.error('PARSE', '媒体数据无效');
        }
        headers['x-cdn-auth'] = data.cdn.authValue;
        headers['x-cdn-app'] = String(data.cdn.app);
      }
      const streamsObj = data.streams && typeof data.streams === 'object' ? data.streams : {};
      const candidates = [];
      const addStream = (lineKey, rawUrl) => {
        if (typeof rawUrl !== 'string' || !rawUrl.trim()) return;
        const target = Jmlis.url.parse(rawUrl.trim());
        if (!target || target.protocol !== 'https:' || target.username || target.password) return;
        if (candidates.some((c) => c.target.href === target.href)) return;
        candidates.push({ lineKey, target });
      };
      addStream('main', streamsObj.main);
      for (const [k, v] of Object.entries(streamsObj)) {
        if (k !== 'main') addStream(k, v);
      }
      if (!candidates.length) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      return candidates.map((cand, idx) => {
        const fallbacks = FALLBACK_HOSTS[cand.target.hostname];
        const source = {
          quality: '0',
          label: idx === 0 ? '原画' : `备用线路 ${idx}`,
          url: cand.target.href,
          headers,
          format: /\.mp4(?:$|\?)/i.test(cand.target.pathname) ? 'mp4' : 'hls',
        };
        if (idx === 0) source.preferred = true;
        if (Array.isArray(fallbacks) && fallbacks.length) source.fallbackHosts = fallbacks;
        return source;
      });
    },
  });
})();
