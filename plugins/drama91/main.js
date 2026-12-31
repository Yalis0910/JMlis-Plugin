/* 91 短剧：稳定编号为 分类/作品编号，详情页提供当前规范链接与完整选集。 */
(() => {
  const BASE = 'https://91crdjai.com';
  const COVER_ASPECT = 360 / 640;
  const FALLBACK_HOSTS = {
    'mts.hhjd.mobi': ['ts.zhixunkeji.xyz', 'tx.doudou520.online'],
  };

  const CATEGORY_OPTIONS = [
    { value: 'duanju', label: '成人短剧' },
    { value: 'manju', label: '成人漫剧' },
    { value: 'zhenrenju', label: '真人剧' },
    { value: 'shipin', label: '成人视频' },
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
    zhenrenju: 'zhibo-huifang',
    shipin: 'videos',
  };

  function absolute(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const u = Jmlis.url.parse(value.trim(), BASE);
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password) return '';
    return u.href;
  }

  function nodeText(node) {
    return node ? node.text() : '';
  }

  function imageUrl(img) {
    return img ? absolute(img.attr('data-src') || img.attr('src')) : '';
  }

  function pageNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : 1;
  }

  function workId(value) {
    const id = String(value || '');
    if (!/^(?:duanju|manju|zhenrenju|shipin)\/[1-9]\d*$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
    }
    return id;
  }

  function linkId(value) {
    const url = absolute(value);
    if (!url) return '';
    const u = Jmlis.url.parse(url, BASE);
    if (!u || u.origin !== BASE) return '';
    const m = /^\/((?:duanju|manju|zhenrenju|shipin)\/[1-9]\d*)(?:-[^/]+)?\/(?:[1-9]\d*\/)?$/.exec(u.pathname);
    return m ? m[1] : '';
  }

  async function fetchDocument(plugin, path, params) {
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
    return await Jmlis.html.parse(res.body);
  }

  function parseCards(root, recommend = false) {
    const items = [];
    const seen = new Set();
    if (!root) return items;
    for (const card of root.select(recommend ? '.sh-slide' : 'a.card')) {
      const a = recommend ? card.selectFirst('.sh-more, .sh-btn') : card;
      const id = a ? linkId(a.attr('href')) : '';
      const title = nodeText(card.selectFirst(recommend ? '.sh-title' : 'h3'));
      const img = card.selectFirst(recommend ? '.sh-poster' : '.p-img');
      if (!id || !title || !img || seen.has(id)) continue;
      seen.add(id);
      const score = nodeText(card.selectFirst(recommend ? '.sh-meta strong' : '.score')).replace('★', '');
      items.push({
        id,
        title,
        cover: imageUrl(img),
        coverAspect: COVER_ASPECT,
        subtitle: nodeText(card.selectFirst('.eps-flag')),
        rating: parseFloat(score) || null,
      });
    }
    return items;
  }

  function parseList(doc, page, fragment = false, isSearch = false) {
    const root = fragment ? doc : doc.selectFirst('main');
    const body = root ? root.selectFirst(isSearch ? '.grid[data-search-result-count]' : '.grid') : null;
    if (!body) throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
    const pager = root.selectFirst('.pager[data-pages]');
    const totalPages = pager ? Number(pager.attr('data-pages')) : 1;
    if (!Number.isSafeInteger(totalPages) || totalPages < 1) {
      throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
    }
    const current = pager ? (pager.attr('data-page') || nodeText(pager.selectFirst('.pg.cur'))) : '';
    if (current && Number(current) !== page) {
      throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
    }
    const items = parseCards(body);
    // 搜索/榜单混有漫画、小说和其他视频；整页被排除时用游标保持下一页可达。
    const out = {
      items,
      page,
      totalPages,
      hasNext: page < totalPages,
    };
    if (page < totalPages) out.cursor = String(page + 1);
    return out;
  }

  function extractScriptById(html, id) {
    const escaped = String(id || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<script\\b[^>]*\\bid\\s*=\\s*(?:"${escaped}"|'${escaped}'|${escaped})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>`, 'i');
    const m = re.exec(String(html || ''));
    return m ? m[1] : '';
  }

  async function detailDocument(plugin, id) {
    const res = await plugin.http.get(`${BASE}/${id}/`, {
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
    let rawJson = extractScriptById(html, 'videoInitialData');
    if (!rawJson) {
      const node = doc.selectFirst('#videoInitialData');
      if (node && node.__raw && Array.isArray(node.__raw.c)) {
        rawJson = node.__raw.c.filter((c) => typeof c === 'string').join('');
      }
    }
    let data;
    try {
      data = JSON.parse(rawJson || '');
    } catch (_) {
      throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
    }
    if (!data || String(data.id) !== id.split('/')[1] || linkId(data.playBase) !== id) {
      throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
    }
    const base = absolute(data.playBase);
    const parsedBase = base ? Jmlis.url.parse(base, BASE) : null;
    const path = parsedBase ? parsedBase.pathname : '';
    if (!/^\/(?:duanju|manju|zhenrenju|shipin)\/[1-9]\d*(?:-[^/]+)?\/$/.test(path)) {
      throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
    }
    return { doc, data, path };
  }

  function parseEpisodes(doc, id, path) {
    const chapters = [];
    const seen = new Set();
    for (const a of doc.select('.ep-grid a[href]')) {
      const u = Jmlis.url.parse(a.attr('href'), BASE);
      const ep =
        u && u.pathname.startsWith(path)
          ? /^([1-9]\d*)\/$/.exec(u.pathname.slice(path.length))
          : null;
      if (!u || linkId(u.href) !== id || !ep) continue;
      if (seen.has(ep[1])) continue;
      seen.add(ep[1]);
      const rawText = Jmlis.utils.collapseWhitespace(a.text());
      const title = rawText || `第${ep[1]}集`;
      const durEl = a.selectFirst('.ep-dur, .duration, .time');
      const duration = durEl ? Jmlis.utils.collapseWhitespace(durEl.text()) : '';
      const isVip = Boolean(
        a.selectFirst('.vip, .lock, .is-vip, .badge-vip') ||
        /\bvip\b|会员|付费/i.test(a.attr('class') || '') ||
        /\bvip\b|会员|付费/i.test(rawText)
      );
      const chapter = { id: ep[1], title, mediaType: 'video' };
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
    key: 'drama91',
    name: '91短剧',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'aiDrama',
    color: '#E6C87A',
    language: 'zh',
    description: 'AI短剧、漫剧与视频，支持推荐、分类、搜索和分集播放',
    homepage: BASE,
    domains: ['91crdjai.com'],
    linkPatterns: ['91crdjai\\.com/((?:duanju|manju|zhenrenju|shipin)/[1-9]\\d*)(?:-[^/?#]+)?(?:/|[?#]|$)'],
    idPattern: '^((?:duanju|manju|zhenrenju|shipin)/[1-9]\\d*)$',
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
      { key: 'ranking', label: '排行榜', layout: 'grid', pagination: 'infinite' },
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
      const page = pageNumber(req.cursor || req.page);
      const options = req.options || {};
      if (key === 'category') {
        const category = options.category || 'duanju';
        const sort = options.sort || 'hot';
        if (
          !['duanju', 'manju', 'zhenrenju', 'shipin'].includes(category) ||
          !['hot', 'new', 'score', 'collect'].includes(sort)
        ) {
          throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
        }
        const channel = CHANNEL_MAP[category];
        const doc = await fetchDocument(this, '/api/list/fragment', {
          scope: 'category',
          key: channel,
          sort,
          page,
        });
        return parseList(doc, page, true);
      }
      if (key === 'ranking') {
        const path = '/paihang/' + (page > 1 ? `page/${page}/` : '');
        const doc = await fetchDocument(this, path);
        return parseList(doc, page);
      }
      if (key !== 'recommend') {
        throw Jmlis.error('CONFIG', 'AI短剧列表选项无效');
      }
      if (page > 1) return { items: [], page, totalPages: 1, hasNext: false };
      const doc = await fetchDocument(this, '/');
      const hero = doc.selectFirst('main .shelf-hero');
      const items = parseCards(hero, true);
      if (!hero || !items.length) {
        throw Jmlis.error('PARSE', 'AI短剧列表解析失败');
      }
      return { items, page, totalPages: 1, hasNext: false };
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      const page = pageNumber(req.cursor || req.page);
      if (!keyword) return { items: [], page, totalPages: 0, hasNext: false };
      const path = `/search/${encodeURIComponent(keyword)}/${page > 1 ? page + '/' : ''}`;
      const doc = await fetchDocument(this, path);
      return parseList(doc, page, false, true);
    },

    async detail(value) {
      const id = workId(value);
      const { doc, data, path } = await detailDocument(this, id);
      const main = doc.selectFirst('main');
      const title = nodeText(main ? main.selectFirst('.detail-title') : null);
      if (!title) throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
      const names = main.select('.d-tags a').map((a) => nodeText(a)).filter(Boolean);
      const meta = new Map(
        main.select('.work-meta > div').map((row) => [
          Jmlis.utils.collapseWhitespace(nodeText(row.selectFirst('dt'))),
          Jmlis.utils.collapseWhitespace(nodeText(row.selectFirst('dd'))),
        ])
      );
      const author = String(
        data.author || data.creator || meta.get('作者') || meta.get('UP主') || ''
      ).trim();
      const viewsRaw = data.views != null ? data.views : (meta.get('热度') || meta.get('播放') || '');
      const views = Jmlis.utils.parseCount(viewsRaw);
      const likesNum = data.likesNum != null && Number.isFinite(Number(data.likesNum)) && Number(data.likesNum) > 0
        ? Math.floor(Number(data.likesNum))
        : Jmlis.utils.parseCount(meta.get('点赞') || '');
      const uploaded = String(data.time || meta.get('发布') || meta.get('更新') || '').trim();
      const stats = {};
      if (Number.isFinite(views) && views > 0) stats.views = Math.floor(views);
      if (Number.isFinite(likesNum) && likesNum > 0) stats.likes = Math.floor(likesNum);
      const detail = {
        id,
        title,
        url: BASE + path,
        cover: imageUrl(main.selectFirst('.d-poster img')),
        coverAspect: COVER_ASPECT,
        description: nodeText(main.selectFirst('#viBody')),
        authors: author ? [author] : [],
        authorSearch: author ? { keyword: author } : null,
        rating: parseFloat(nodeText(main.selectFirst('.rv'))) || null,
        mediaType: 'video',
        tags: [
          {
            namespace: 'tag',
            label: '标签',
            tags: [...new Set(names)].map((name) => ({ name, keyword: name })),
          },
        ],
        chapters: parseEpisodes(doc, id, path),
        related: parseCards(main.selectFirst('.section')).filter((item) => item.id !== id),
      };
      if (uploaded) detail.uploaded = uploaded;
      if (Number.isFinite(views) && views > 0) detail.views = Math.floor(views);
      if (Number.isFinite(likesNum) && likesNum > 0) detail.likes = String(Math.floor(likesNum));
      if (Object.keys(stats).length) detail.stats = stats;
      return detail;
    },

    async videos(value, episodeId = '_') {
      const id = workId(value);
      const numericId = id.split('/')[1];
      const ep = episodeId === '_' || !episodeId ? '1' : String(episodeId);
      if (!/^[1-9]\d*$/.test(ep)) {
        throw Jmlis.error('NOT_FOUND', 'AI短剧作品或分集不存在');
      }
      const response = await this.http.post(
        `${BASE}/api/videos/${numericId}/episodes/${ep}/playback`,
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
        String(data.id) !== numericId ||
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
