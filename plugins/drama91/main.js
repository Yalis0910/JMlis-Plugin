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
      if (!u || linkId(u.href) !== id || !ep) {
        throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
      }
      if (!seen.has(ep[1])) {
        seen.add(ep[1]);
        chapters.push({ id: ep[1], title: `第${ep[1]}集` });
      }
    }
    chapters.sort((a, b) => Number(a.id) - Number(b.id));
    const count = /共\s*(\d+)\s*集/.exec(nodeText(doc.selectFirst('.ep-panel .sec-head')));
    if (
      !count ||
      chapters.length !== Number(count[1]) ||
      !chapters.length ||
      chapters.some((c, i) => Number(c.id) !== i + 1)
    ) {
      throw Jmlis.error('PARSE', 'AI短剧详情解析失败');
    }
    return chapters;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'drama91',
    name: '91短剧',
    version: '1.1.0',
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
    network: { mode: 'native', origin: BASE, vpnHint: true },
    media: {
      mode: 'native',
      scope: 'session',
      origin: BASE,
      requestHeaders: {
        'x-cdn-auth': { scope: 'playback-origin' },
        'x-cdn-app': { scope: 'playback-origin' },
      },
    },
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
          !['hot', 'new'].includes(sort)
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
          nodeText(row.selectFirst('dt')),
          nodeText(row.selectFirst('dd')),
        ])
      );
      return {
        id,
        title,
        url: BASE + path,
        cover: imageUrl(main.selectFirst('.d-poster img')),
        coverAspect: COVER_ASPECT,
        description: nodeText(main.selectFirst('#viBody')),
        authors: [],
        rating: parseFloat(nodeText(main.selectFirst('.rv'))) || null,
        views: Jmlis.utils.parseCount(meta.get('热度') || ''),
        likes: Number(data.likesNum) || null,
        uploaded: meta.get('发布') || '',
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
        throw Jmlis.error('NOT_FOUND', 'AI短剧该分集暂无可用播放地址');
      }
      if (
        String(data.id) !== numericId ||
        String(data.n !== undefined && data.n !== null ? data.n : data.ep) !== ep ||
        data.manifest_method !== 'GET'
      ) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      const raw = data.streams && data.streams.main;
      const target = typeof raw === 'string' ? Jmlis.url.parse(raw) : null;
      if (!target || !/^https?:$/.test(target.protocol) || target.username || target.password) {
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
      const fallbacks = FALLBACK_HOSTS[target.hostname];
      const source = {
        quality: '0',
        label: '原画',
        url: target.href,
        headers,
        preferred: true,
        format: 'hls',
      };
      if (Array.isArray(fallbacks) && fallbacks.length) source.fallbackHosts = fallbacks;
      return [source];
    },
  });
})();
