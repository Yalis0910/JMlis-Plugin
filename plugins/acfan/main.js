(() => {
  const API_BASE = 'https://acpcssr.jqfvntoo.work';
  const WEB_BASE = 'https://acfan1.730nun1l.work';
  const DEFAULT_IMAGE_CDN = 'https://immtmewh5qsq.kufogu.com';
  const LEGACY_IMAGE_HOST = '3h3ra8ruza22.xszc666.com';
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const DEFAULT_HEADERS = {
    Accept: 'application/json',
    'User-Agent': UA,
    Origin: WEB_BASE,
    Referer: `${WEB_BASE}/`,
  };

  const COMIC_ORDER_OPTIONS = [
    { value: '1', label: '最新更新' },
    { value: '2', label: '最多观看' },
    { value: '3', label: '最多点赞' },
  ];
  const COMIC_STATUS_OPTIONS = [
    { value: '0', label: '全部' },
    { value: '1', label: '已完结' },
    { value: '2', label: '连载中' },
  ];
  const COMIC_POPULAR_TAGS = [
    { value: '0', label: '全部' },
    { value: '21', label: '巨乳' },
    { value: '18', label: '兽耳' },
    { value: '20', label: '双马尾' },
    { value: '27', label: '情趣' },
    { value: '29', label: '老师' },
    { value: '31', label: '蔚蓝档案' },
    { value: '32', label: '丝袜' },
    { value: '33', label: '熟女' },
    { value: '34', label: '御姐' },
    { value: '35', label: '制服' },
    { value: '36', label: '人妻' },
    { value: '41', label: '口交' },
    { value: '42', label: '女仆' },
    { value: '44', label: '伪娘' },
  ];
  const ANIME_CLASSIFY_OPTIONS = [
    { value: '动漫', label: '全部动漫' },
    { value: '里番', label: '里番' },
    { value: '3D', label: '3D' },
    { value: '同人', label: '同人' },
  ];
  const VIDEO_SORT_OPTIONS = [
    { value: '0', label: '默认' },
    { value: '1', label: '最新上传' },
    { value: '2', label: '最多播放' },
    { value: '3', label: '最多点赞' },
  ];

  let cachedBaseImageDomain = '';
  let cachedTags = null;
  let cachedTagsAt = 0;
  let cachedHotWords = null;
  let cachedHotWordsAt = 0;
  const chapterCache = Jmlis.utils.lruMap(8);

  function firstStr(val) {
    if (val === null || val === undefined) return '';
    if (Array.isArray(val)) {
      for (const item of val) {
        const s = String(item || '').trim();
        if (s) return s;
      }
      return '';
    }
    return String(val).trim();
  }

  function toHttps(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const u = Jmlis.url.parse(s);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return '';
    if (u.username || u.password) return '';
    u.protocol = 'https:';
    return u.href;
  }

  function rewriteLegacyHost(urlStr) {
    const u = Jmlis.url.parse(urlStr);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return '';
    u.protocol = 'https:';
    const hasAuthKey = u.searchParams ? u.searchParams.has('auth_key') : /[?&]auth_key=/.test(u.href);
    if (hasAuthKey) return u.href;
    const host = String(u.hostname || '').toLowerCase();
    if (
      host.endsWith('.sayloot.com') ||
      host.endsWith('.pdawbdq.com') ||
      (host.endsWith('.xszc666.com') && host !== LEGACY_IMAGE_HOST)
    ) {
      u.hostname = LEGACY_IMAGE_HOST;
      u.host = u.port ? `${LEGACY_IMAGE_HOST}:${u.port}` : LEGACY_IMAGE_HOST;
    }
    return u.href;
  }

  function joinImageUrl(base, rel, rewriteLegacy) {
    const r = String(rel || '').trim();
    if (!r) return '';
    if (/^https?:\/\//i.test(r)) {
      return rewriteLegacy ? rewriteLegacyHost(r) : toHttps(r);
    }
    const b = String(base || '').trim().replace(/\/+$/, '');
    if (!b) return '';
    const joined = `${b}/${r.replace(/^\/+/, '')}`;
    return rewriteLegacy ? rewriteLegacyHost(joined) : toHttps(joined);
  }

  function buildImagePair(opts) {
    const o = opts || {};
    const path = firstStr(o.path);
    const authPath = firstStr(o.authPath);
    const domain = String(o.domain || o.fallbackDomain || cachedBaseImageDomain || '').trim();
    const authCdn = String(o.authImageCdn || (authPath ? DEFAULT_IMAGE_CDN : '')).trim();
    const primary = joinImageUrl(authCdn, authPath, false);
    const legacy = joinImageUrl(domain, path, true);
    return {
      primary: primary || legacy,
      legacy: legacy || primary,
    };
  }

  function parseWorkId(raw) {
    const s = String(raw || '').trim();
    let m = s.match(/^(comic|video):(\d{1,12})$/);
    if (m) return { type: m[1], id: m[2], workId: `${m[1]}:${m[2]}` };
    m = s.match(/^\/?comics\/(\d{1,12})$/);
    if (m) return { type: 'comic', id: m[1], workId: `comic:${m[1]}` };
    m = s.match(/^\/?(?:(?:anime|videos)\/)?play\/(\d{1,12})$/);
    if (m) return { type: 'video', id: m[1], workId: `video:${m[1]}` };
    throw Jmlis.error('NOT_FOUND', '无效的作品编号');
  }

  function parseNumericId(raw) {
    const s = String(raw || '').trim();
    if (/^\d{1,12}$/.test(s)) return s;
    const m = s.match(/^(?:comic|video):(\d{1,12})$/);
    return m ? m[1] : '';
  }

  function formatDuration(sec) {
    const n = Math.floor(Number(sec) || 0);
    if (n <= 0) return '';
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = n % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function formatDate(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : s;
  }

  function formatLikes(n) {
    const num = Number(n) || 0;
    if (num <= 0) return '';
    if (num >= 10000) return `${(num / 10000).toFixed(1)}万`;
    return String(Math.floor(num));
  }

  async function apiRequest(ctx, method, path, opts = {}) {
    const url = `${API_BASE}${path}`;
    const headers = { ...DEFAULT_HEADERS, ...(opts.headers || {}) };
    let res;
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
      res = await ctx.http.post(url, {
        headers,
        params: opts.params,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : '{}',
        timeout: opts.timeout || 15000,
      });
    } else {
      res = await ctx.http.get(url, {
        headers,
        params: opts.params,
        timeout: opts.timeout || 15000,
      });
    }
    ctx.http.ensureOk(res);
    let json;
    try {
      json = JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '接口返回了无效的 JSON 数据');
    }
    if (!json || typeof json !== 'object') {
      throw Jmlis.error('PARSE', '接口返回格式异常');
    }
    const code = Number(json.code);
    if (code === 404) {
      throw Jmlis.error('NOT_FOUND', String(json.msg || '内容不存在'));
    }
    if (Number.isFinite(code) && code !== 200) {
      throw Jmlis.error('HTTP', String(json.msg || `接口错误 (${code})`), { statusCode: code });
    }
    return json.data;
  }

  async function ensureBaseImageDomain(ctx) {
    if (cachedBaseImageDomain) return cachedBaseImageDomain;
    try {
      const data = await apiRequest(ctx, 'GET', '/api/sys/public/imageCdnDomain', { timeout: 8000 });
      const dom = toHttps(typeof data === 'string' ? data : (data && data.domain));
      if (dom) {
        cachedBaseImageDomain = dom;
        return dom;
      }
    } catch (_) {}
    cachedBaseImageDomain = `${DEFAULT_IMAGE_CDN}/`;
    return cachedBaseImageDomain;
  }

  function mapComicItem(item, domain, authImageCdn) {
    if (!item || typeof item !== 'object') return null;
    const cid = String(item.comicsId || item.id || '').trim();
    if (!/^\d{1,12}$/.test(cid)) return null;
    const cover = buildImagePair({
      domain: item.domain || domain,
      path: item.coverImg,
      authImageCdn: item.authImageCdn || authImageCdn,
      authPath: item.authCoverImg,
    }).primary;
    const chapNum = Number(item.chapterNewNum) || 0;
    const badge = item.isEnd === true ? '完结' : (chapNum > 0 ? `更新至${chapNum}话` : '');
    const views = Number(item.fakeWatchTimes);
    return {
      id: `comic:${cid}`,
      mediaType: 'comic',
      title: Jmlis.utils.collapseWhitespace(item.comicsTitle || item.title || ''),
      cover,
      category: '漫画',
      language: 'zh',
      badge: badge || undefined,
      views: views > 0 ? Math.floor(views) : undefined,
      uploaded: formatDate(item.createdAt) || undefined,
    };
  }

  function mapVideoItem(item, domain, authImageCdn, categoryFallback) {
    if (!item || typeof item !== 'object') return null;
    const vid = String(item.videoId || item.id || '').trim();
    if (!/^\d{1,12}$/.test(vid)) return null;
    const cover = buildImagePair({
      domain: item.domain || domain,
      path: item.coverImg,
      authImageCdn: item.authImageCdn || authImageCdn,
      authPath: item.authCoverImg,
    }).primary;
    const cat = (item.classify && (item.classify.classifyTitle || item.classify.title)) || categoryFallback || '动漫';
    const views = Number(item.fakeWatchNum);
    return {
      id: `video:${vid}`,
      mediaType: 'video',
      title: Jmlis.utils.collapseWhitespace(item.title || ''),
      cover,
      coverAspect: 1.77,
      duration: formatDuration(item.playTime) || undefined,
      category: cat,
      language: 'zh',
      views: views > 0 ? Math.floor(views) : undefined,
      uploaded: formatDate(item.createdAt) || undefined,
    };
  }

  function mapComments(data, fallbackDomain, fallbackAuthCdn) {
    const list = Array.isArray(data && data.data) ? data.data : [];
    const domain = (data && data.domain) || fallbackDomain || '';
    const authCdn = (data && data.authImageCdn) || fallbackAuthCdn || '';
    return list.map((c) => {
      if (!c || typeof c !== 'object') return null;
      const body = String(c.content || '').trim();
      if (!body) return null;
      const avatar = buildImagePair({
        domain: c.domain || domain,
        path: c.logo,
        authImageCdn: c.authImageCdn || authCdn,
        authPath: c.authLogo,
      }).primary;
      return {
        id: String(c.commentId || c.id || ''),
        author: {
          name: String(c.nickName || '匿名用户'),
          avatar: avatar || undefined,
        },
        body,
        date: String(c.createdAt || ''),
        likes: Number(c.fakeLikes) || 0,
        replyCount: Number(c.replyNum) || 0,
      };
    }).filter(Boolean);
  }

  async function loadComicTags(ctx) {
    const now = Date.now();
    if (cachedTags && now - cachedTagsAt < 30 * 60 * 1000) return cachedTags;
    try {
      const data = await apiRequest(ctx, 'GET', '/api/comics/other/public/tagList', { timeout: 10000 });
      const raw = Array.isArray(data)
        ? data
        : (Array.isArray(data && data.data) ? data.data : (Array.isArray(data && data.tagList) ? data.tagList : []));
      const opts = [{ value: '0', label: '全部' }];
      const seen = new Set(['0']);
      for (const t of raw) {
        if (opts.length >= 61) break;
        const val = String((t && (t.tagId || t.id)) || '').trim();
        const label = Jmlis.utils.collapseWhitespace((t && (t.title || t.name)) || '');
        if (!val || !label || seen.has(val)) continue;
        seen.add(val);
        opts.push({ value: val, label });
      }
      if (opts.length > 1) {
        cachedTags = opts;
        cachedTagsAt = now;
        return opts;
      }
    } catch (_) {}
    return COMIC_POPULAR_TAGS;
  }

  async function loadHotWords(ctx) {
    const now = Date.now();
    if (cachedHotWords && now - cachedHotWordsAt < 10 * 60 * 1000) return cachedHotWords;
    try {
      const data = await apiRequest(ctx, 'GET', '/api/search/public/hot/list', { timeout: 8000 });
      const container = (data && data.data && typeof data.data === 'object') ? data.data : (data || {});
      const words = [];
      const seen = new Set();
      for (const k of Object.keys(container)) {
        const arr = container[k];
        if (!Array.isArray(arr)) continue;
        for (const entry of arr) {
          const w = Jmlis.utils.collapseWhitespace(
            typeof entry === 'string' ? entry : (entry && (entry.hotTitle || entry.title || entry.keyword || entry.name)) || ''
          );
          if (!w || seen.has(w)) continue;
          seen.add(w);
          words.push(w);
        }
      }
      if (words.length > 0) {
        cachedHotWords = words;
        cachedHotWordsAt = now;
        return words;
      }
    } catch (_) {}
    return [];
  }

  async function loadChapterPages(ctx, workId, chapterId, refresh) {
    let comicId = '';
    try {
      const parsed = parseWorkId(workId);
      if (parsed.type === 'comic') comicId = parsed.id;
    } catch (_) {}
    let cid = parseNumericId(chapterId);
    if (!cid && comicId) {
      const info = await apiRequest(ctx, 'GET', '/api/comics/base/public/info', {
        params: { comicsId: comicId },
      });
      const list = Array.isArray(info && info.chapterList) ? [...info.chapterList] : [];
      list.sort((a, b) => (Number(a.chapterNum || a.chapterId) || 0) - (Number(b.chapterNum || b.chapterId) || 0));
      if (list[0] && list[0].chapterId) cid = String(list[0].chapterId);
    }
    if (!cid) throw Jmlis.error('NOT_FOUND', '章节不存在');

    const cacheKey = `${comicId || '0'}:${cid}`;
    if (!refresh) {
      const cached = chapterCache.get(cacheKey);
      if (cached && Date.now() - cached.at < 5 * 60 * 1000) {
        return cached.pages;
      }
    }

    const params = { chapterId: cid };
    if (comicId) params.comicsId = comicId;
    const data = await apiRequest(ctx, 'GET', '/api/comics/base/public/chapterInfo', { params });
    if (!data || typeof data !== 'object') throw Jmlis.error('NOT_FOUND', '章节不存在');

    const imgList = Array.isArray(data.imgList)
      ? data.imgList
      : (Array.isArray(data.imageList) ? data.imageList : (Array.isArray(data.images) ? data.images : []));
    const authImgList = Array.isArray(data.authImgList)
      ? data.authImgList
      : (Array.isArray(data.authImageList) ? data.authImageList : []);
    const len = Math.max(imgList.length, authImgList.length);
    if (len === 0) throw Jmlis.error('PARSE', '未解析到章节图片');

    const fallbackDomain = await ensureBaseImageDomain(ctx);
    const pages = [];
    for (let i = 0; i < len; i++) {
      const pair = buildImagePair({
        domain: data.domain,
        path: imgList[i],
        authImageCdn: data.authImageCdn,
        authPath: authImgList[i],
        fallbackDomain,
      });
      if (!pair.primary && !pair.legacy) continue;
      pages.push({
        primary: pair.primary,
        legacy: pair.legacy,
        cacheKey: `acfan:${cid}:${i}`,
      });
    }
    if (!pages.length) throw Jmlis.error('PARSE', '未解析到有效的章节图片');
    chapterCache.set(cacheKey, { at: Date.now(), pages });
    return pages;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'acfan',
    name: 'ACFAN',
    version: '1.0.0',
    minAppVersion: '3.1.0',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'doujin',
    language: 'zh',
    color: '#FF5E7E',
    description: 'ACFAN 漫画、里番动漫与视频源，支持多标签筛选、全文搜索、漫画章节阅读、HLS 在线播放、相关推荐与评论',
    homepage: 'https://acfan.com',
    domains: [
      'acpcssr.jqfvntoo.work',
      'acfan1.730nun1l.work',
      'acfan.com',
      '43urh.sy29wrn1.work',
    ],
    network: { mode: 'native', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: API_BASE },
    imageHeaders: { Referer: `${WEB_BASE}/` },
    imageDecrypt: {
      type: 'xor',
      keyBase64: 'MjAyMC16cTMtODg4',
      maxBytes: 100,
    },
    linkPatterns: [
      'acfan[^/]*/(comics/\\d+)',
      'acfan[^/]*/(?:(?:anime|videos)/)?(play/\\d+)',
    ],
    defaultFeed: 'comics',
    feeds: [
      {
        key: 'comics',
        label: '漫画',
        mediaType: 'comic',
        layout: 'grid',
        options: [
          { key: 'order', label: '排序', default: '1', options: COMIC_ORDER_OPTIONS },
          { key: 'status', label: '状态', default: '0', options: COMIC_STATUS_OPTIONS },
          { key: 'tagId', label: '标签', default: '0', dynamic: true, options: COMIC_POPULAR_TAGS },
        ],
      },
      {
        key: 'anime',
        label: '动漫',
        mediaType: 'video',
        layout: 'grid',
        options: [
          { key: 'classify', label: '频道', default: '动漫', options: ANIME_CLASSIFY_OPTIONS },
          { key: 'sort', label: '排序', default: '0', options: VIDEO_SORT_OPTIONS },
        ],
      },
      {
        key: 'videos',
        label: '视频',
        mediaType: 'video',
        layout: 'grid',
        options: [
          { key: 'sort', label: '排序', default: '0', options: VIDEO_SORT_OPTIONS },
        ],
      },
    ],
    searchHint: '搜索漫画、动漫或视频',
    searchFilters: [
      {
        key: 'type',
        label: '类型',
        default: 'all',
        options: [
          { value: 'all', label: '全部' },
          { value: 'comic', label: '漫画' },
          { value: 'video', label: '动漫/视频' },
        ],
      },
      { key: 'tagId', label: '漫画标签', default: '0', dynamic: true, options: COMIC_POPULAR_TAGS },
      { key: 'status', label: '漫画状态', default: '0', options: COMIC_STATUS_OPTIONS },
    ],
    browseLayout: 'grid',

    async filterOptions(req = {}) {
      const filter = String((req && req.filter) || '').trim();
      if (filter === 'tagId') return loadComicTags(this);
      if (filter === 'status') return COMIC_STATUS_OPTIONS;
      if (filter === 'order') return COMIC_ORDER_OPTIONS;
      if (filter === 'type') {
        return [
          { value: 'all', label: '全部' },
          { value: 'comic', label: '漫画' },
          { value: 'video', label: '动漫/视频' },
        ];
      }
      if (filter === 'classify') return ANIME_CLASSIFY_OPTIONS;
      if (filter === 'sort') return VIDEO_SORT_OPTIONS;
      return [];
    },

    async feed(feedKey, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const opts = (req && req.options) || {};

      if (feedKey === 'comics' || !feedKey) {
        const pageSize = 24;
        const body = { restricted: 0, page, pageSize };
        const orderNum = Number(opts.order);
        if (orderNum === 1 || orderNum === 2 || orderNum === 3) {
          body.orderType = orderNum;
        }
        if (String(opts.status) === '1') body.isEnd = true;
        else if (String(opts.status) === '2') body.isEnd = false;
        const tagNum = Number(opts.tagId);
        if (Number.isInteger(tagNum) && tagNum > 0) body.tagId = tagNum;

        const data = await apiRequest(this, 'POST', '/api/comics/base/public/findListPc', { body });
        const list = Array.isArray(data && data.data) ? data.data : [];
        const items = list.map((it) => mapComicItem(it, data.domain, data.authImageCdn)).filter(Boolean);
        const total = Number(data && data.total) || 0;
        const totalPages = total > 0 ? Math.ceil(total / pageSize) : undefined;
        const hasNext = total > 0 ? page * pageSize < total : items.length >= pageSize;
        return { items, page, totalPages, hasNext };
      }

      if (feedKey === 'anime' || feedKey === 'videos') {
        const pageSize = 30;
        const classifyTitle = feedKey === 'videos' ? '视频' : String(opts.classify || '动漫');
        const sortType = Number(opts.sort) || 0;
        const data = await apiRequest(this, 'GET', '/api/video/public/newGetByClassify', {
          params: { page, pageSize, sortType, classifyTitle },
        });
        const list = Array.isArray(data && data.data) ? data.data : [];
        const items = list.map((it) => mapVideoItem(it, data.domain, data.authImageCdn, classifyTitle)).filter(Boolean);
        const total = Number(data && data.total) || 0;
        const totalPages = total > 0 ? Math.ceil(total / pageSize) : undefined;
        const hasNext = total > 0 ? page * pageSize < total : items.length >= pageSize;
        return { items, page, totalPages, hasNext };
      }

      throw Jmlis.error('UNSUPPORTED', `不支持的列表入口: ${feedKey}`);
    },

    async search(req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const keyword = String(req.keyword || '').trim();
      const filters = (req && req.filters) || {};
      const reqMediaType = String(req.mediaType || '').trim().toLowerCase();
      let target = 'all';
      if (reqMediaType === 'comic' || filters.type === 'comic') target = 'comic';
      else if (reqMediaType === 'video' || filters.type === 'video') target = 'video';

      if (!keyword) {
        if (target === 'video') {
          return this.feed('anime', {
            page,
            options: { classify: filters.classify || '动漫', sort: filters.sort || '0' },
          });
        }
        return this.feed('comics', {
          page,
          options: {
            tagId: filters.tagId || '0',
            status: filters.status || '0',
            order: filters.order || '1',
          },
        });
      }

      const self = this;
      function runSearch(searchType, pageSize) {
        return apiRequest(self, 'GET', '/api/search/public/keyWord', {
          params: { searchWord: keyword, page, pageSize, searchType },
        });
      }

      if (target === 'comic') {
        const pageSize = 20;
        const data = await runSearch(2, pageSize);
        const raw = Array.isArray(data && data.comicsList) ? data.comicsList : [];
        const items = raw.map((it) => mapComicItem(it, data.domain, data.authImageCdn)).filter(Boolean);
        return { items, page, hasNext: raw.length >= pageSize };
      }

      if (target === 'video') {
        const pageSize = 20;
        const data = await runSearch(1, pageSize);
        const raw = Array.isArray(data && data.videoList) ? data.videoList : [];
        const items = raw.map((it) => mapVideoItem(it, data.domain, data.authImageCdn, '动漫')).filter(Boolean);
        return { items, page, hasNext: raw.length >= pageSize };
      }

      const pageSize = 12;
      const [comicData, videoData] = await Promise.all([
        runSearch(2, pageSize).catch(() => null),
        runSearch(1, pageSize).catch(() => null),
      ]);
      const comicsRaw = comicData && Array.isArray(comicData.comicsList) ? comicData.comicsList : [];
      const videosRaw = videoData && Array.isArray(videoData.videoList) ? videoData.videoList : [];
      const comics = comicsRaw.map((it) => mapComicItem(it, comicData.domain, comicData.authImageCdn)).filter(Boolean);
      const videos = videosRaw.map((it) => mapVideoItem(it, videoData.domain, videoData.authImageCdn, '动漫')).filter(Boolean);
      const items = [];
      const maxLen = Math.max(comics.length, videos.length);
      for (let i = 0; i < maxLen; i++) {
        if (i < comics.length) items.push(comics[i]);
        if (i < videos.length) items.push(videos[i]);
      }
      return {
        items,
        page,
        hasNext: comicsRaw.length >= pageSize || videosRaw.length >= pageSize,
      };
    },

    async searchSuggestions(keyword) {
      const q = String(keyword || '').trim().toLowerCase();
      const words = await loadHotWords(this);
      if (!words.length) return [];
      const matched = q ? words.filter((w) => w.toLowerCase().includes(q)) : words;
      return matched.slice(0, 12);
    },

    async detail(workId) {
      const parsed = parseWorkId(workId);
      const fallbackDomain = await ensureBaseImageDomain(this);

      if (parsed.type === 'comic') {
        const data = await apiRequest(this, 'GET', '/api/comics/base/public/info', {
          params: { comicsId: parsed.id },
        });
        if (!data || !data.comicsId) {
          throw Jmlis.error('NOT_FOUND', '漫画不存在');
        }
        const cover = buildImagePair({
          domain: data.domain,
          path: data.coverImg,
          authImageCdn: data.authImageCdn,
          authPath: data.authCoverImg,
          fallbackDomain,
        }).primary;

        const rawChapters = Array.isArray(data.chapterList) ? [...data.chapterList] : [];
        rawChapters.sort((a, b) => (Number(a.chapterNum || a.chapterId) || 0) - (Number(b.chapterNum || b.chapterId) || 0));
        const chapterItems = rawChapters
          .filter((c) => c && c.chapterId)
          .map((c, idx) => ({
            id: String(c.chapterId),
            title: Jmlis.utils.collapseWhitespace(c.chapterTitle || `第${c.chapterNum || idx + 1}话`),
            mediaType: 'comic',
          }));

        const tagGroups = [];
        if (Array.isArray(data.tagList) && data.tagList.length > 0) {
          const tItems = data.tagList.map((t) => {
            const name = Jmlis.utils.collapseWhitespace((t && (t.title || t.name)) || '');
            if (!name) return null;
            const tid = Number(t && (t.tagId || t.id));
            if (Number.isInteger(tid) && tid > 0) {
              return { name, keyword: '', filters: { type: 'comic', tagId: String(tid) } };
            }
            return { name, keyword: name };
          }).filter(Boolean);
          if (tItems.length) tagGroups.push({ label: '标签', tags: tItems });
        }
        if (Array.isArray(data.classList) && data.classList.length > 0) {
          const cItems = data.classList.map((c) => {
            const name = Jmlis.utils.collapseWhitespace((c && (c.title || c.name)) || '');
            if (!name || name === '最新') return null;
            return { name, keyword: name };
          }).filter(Boolean);
          if (cItems.length) tagGroups.push({ label: '分类', tags: cItems });
        }

        const authorName = Jmlis.utils.collapseWhitespace(data.authorName || '');
        const authors = authorName && authorName !== 'AcFan官方' ? [authorName] : [];

        let related = [];
        try {
          const recData = await apiRequest(this, 'GET', '/api/comics/base/public/getRec', {
            params: { comicsId: parsed.id },
            timeout: 8000,
          });
          const recList = Array.isArray(recData && recData.data) ? recData.data : (Array.isArray(recData) ? recData : []);
          related = recList.map((it) => mapComicItem(it, recData && recData.domain, recData && recData.authImageCdn)).filter(Boolean);
        } catch (_) {}

        const views = Number(data.fakeWatchTimes);
        return {
          id: parsed.workId,
          mediaType: 'comic',
          title: Jmlis.utils.collapseWhitespace(data.comicsTitle || ''),
          cover,
          url: `${WEB_BASE}/comics/${parsed.id}`,
          authors,
          uploader: Jmlis.utils.collapseWhitespace(data.nickName || '') || undefined,
          category: '漫画',
          language: 'zh',
          description: Jmlis.utils.collapseWhitespace(data.info || data.description || ''),
          views: views > 0 ? Math.floor(views) : undefined,
          likes: formatLikes(data.fakeLikes) || undefined,
          uploaded: formatDate(data.updatedAt || data.createdAt) || undefined,
          chapters: chapterItems.length > 1 ? chapterItems : null,
          singleChapterId: chapterItems.length === 1 ? chapterItems[0].id : null,
          tags: tagGroups,
          related,
        };
      }

      const data = await apiRequest(this, 'GET', '/api/video/public/getVideoById', {
        params: { videoId: parsed.id },
      });
      if (!data || !data.videoId) {
        throw Jmlis.error('NOT_FOUND', '视频不存在');
      }
      const cover = buildImagePair({
        domain: data.imgDomain || data.domain,
        path: data.coverImg,
        authImageCdn: data.authImageCdn,
        authPath: data.authCoverImg,
        fallbackDomain,
      }).primary;
      const w = Number(data.width) || 0;
      const h = Number(data.height) || 0;
      const coverAspect = w > 0 && h > 0 ? Number((w / h).toFixed(2)) : 1.77;
      const category = (data.classify && data.classify.classifyTitle) || (data.isAnime ? '动漫' : '视频');
      const tagGroups = [];
      if (Array.isArray(data.tagTitles) && data.tagTitles.length > 0) {
        const tItems = data.tagTitles
          .map((t) => Jmlis.utils.collapseWhitespace(t || ''))
          .filter(Boolean)
          .map((name) => ({ name, keyword: name }));
        if (tItems.length) tagGroups.push({ label: '标签', tags: tItems });
      }

      let related = [];
      try {
        const recData = await apiRequest(this, 'GET', '/api/video/public/guessLikePc', {
          params: { videoId: parsed.id, page: 1, pageSize: 10 },
          timeout: 8000,
        });
        const recList = Array.isArray(recData && recData.data) ? recData.data : [];
        related = recList.map((it) => mapVideoItem(it, recData && recData.domain, recData && recData.authImageCdn, category)).filter(Boolean);
      } catch (_) {}

      const views = Number(data.fakeWatchNum);
      const subtitle = Jmlis.utils.collapseWhitespace(data.subtitle || '');
      return {
        id: parsed.workId,
        mediaType: 'video',
        mediaKind: 'video',
        title: Jmlis.utils.collapseWhitespace(data.title || ''),
        subtitle: subtitle || undefined,
        cover,
        coverAspect,
        duration: formatDuration(data.playTime) || undefined,
        url: `${WEB_BASE}/play/${parsed.id}`,
        authors: [],
        uploader: Jmlis.utils.collapseWhitespace(data.nickName || '') || undefined,
        category,
        language: 'zh',
        description: subtitle,
        views: views > 0 ? Math.floor(views) : undefined,
        likes: formatLikes(data.fakeLikes) || undefined,
        uploaded: formatDate(data.createdAt) || undefined,
        chapters: null,
        singleChapterId: parsed.workId,
        tags: tagGroups,
        related,
      };
    },

    async related(workId, req = {}) {
      const parsed = parseWorkId(workId);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (parsed.type === 'video') {
        const pageSize = 10;
        const data = await apiRequest(this, 'GET', '/api/video/public/guessLikePc', {
          params: { videoId: parsed.id, page, pageSize },
        });
        const list = Array.isArray(data && data.data) ? data.data : [];
        const items = list.map((it) => mapVideoItem(it, data && data.domain, data && data.authImageCdn, '动漫')).filter(Boolean);
        const total = Number(data && data.total) || 0;
        const hasNext = total > 0 ? page * pageSize < total : list.length >= pageSize;
        return { items, page, hasNext };
      }

      if (page > 1) return { items: [], page, hasNext: false };
      const data = await apiRequest(this, 'GET', '/api/comics/base/public/getRec', {
        params: { comicsId: parsed.id },
      });
      const list = Array.isArray(data && data.data) ? data.data : (Array.isArray(data) ? data : []);
      const items = list.map((it) => mapComicItem(it, data && data.domain, data && data.authImageCdn)).filter(Boolean);
      return { items, page: 1, hasNext: false };
    },

    async comments(workId, req = {}) {
      const parsed = parseWorkId(workId);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const pageSize = 20;
      if (req.parentId) return { items: [], page, hasNext: false };
      const fallbackDomain = await ensureBaseImageDomain(this);

      const path = parsed.type === 'comic'
        ? '/api/comics/comment/public/commentList'
        : '/api/video/public/commentList';
      const params = parsed.type === 'comic'
        ? { comicsId: parsed.id, page, pageSize }
        : { videoId: parsed.id, page, pageSize };

      const data = await apiRequest(this, 'GET', path, { params });
      const rawList = Array.isArray(data && data.data) ? data.data : [];
      const items = mapComments(data, fallbackDomain, DEFAULT_IMAGE_CDN);
      const total = Number(data && data.total) || 0;
      const hasNext = total > 0 ? page * pageSize < total : rawList.length >= pageSize;
      return { items, page, hasNext };
    },

    async chapter(workId, chapterId) {
      const pages = await loadChapterPages(this, workId, chapterId, false);
      return {
        pages: pages.map((p, idx) => ({
          token: String(idx),
          cacheKey: p.cacheKey,
        })),
      };
    },

    async resolveImage(req = {}) {
      const idx = Number(req.token !== undefined ? req.token : req.index);
      if (!Number.isInteger(idx) || idx < 0) {
        throw Jmlis.error('NOT_FOUND', '图片索引无效');
      }
      const retry = Number(req.retry) || 0;
      const pages = await loadChapterPages(this, req.workId, req.chapterId, retry > 0);
      if (idx >= pages.length) throw Jmlis.error('NOT_FOUND', '图片不存在');
      const item = pages[idx];
      const url = (retry >= 2 && item.legacy && item.legacy !== item.primary)
        ? item.legacy
        : (item.primary || item.legacy);
      if (!url) throw Jmlis.error('NOT_FOUND', '图片地址无效');
      return {
        url,
        headers: { Referer: `${WEB_BASE}/` },
      };
    },

    async videos(workId, chapterId) {
      const parsed = parseWorkId(workId || chapterId);
      if (parsed.type !== 'video') {
        throw Jmlis.error('UNSUPPORTED', '该作品不是视频');
      }
      const data = await apiRequest(this, 'GET', '/api/video/public/getVideoById', {
        params: { videoId: parsed.id },
      });
      if (!data || !data.videoUrl) {
        throw Jmlis.error('NOT_FOUND', '没有找到可用的视频源');
      }
      if (data.canWatch === false) {
        throw Jmlis.error('LOGIN_REQUIRED', '当前视频需要权限或登录观看');
      }

      const qNum = Number(data.height) || 720;
      const qStr = String(qNum);
      const qTag = data.height ? `${data.height}P` : '高清';
      const defaultUrl = `${API_BASE}/api/m3u8/public/decode/authPath/hls.m3u8?path=${encodeURIComponent(data.videoUrl)}&auth_key=${encodeURIComponent(data.authKey || '')}`;
      const mediaHeaders = { Origin: WEB_BASE, Referer: `${WEB_BASE}/` };

      const sources = [
        {
          quality: qStr,
          label: `${qTag} · 默认线路`,
          url: defaultUrl,
          format: 'hls',
          headers: mediaHeaders,
          preferred: true,
        },
      ];

      const seenDomains = new Set();
      const cdnList = Array.isArray(data.cdnList) ? data.cdnList : [];
      for (let i = 0; i < cdnList.length && sources.length < 4; i++) {
        const cdn = cdnList[i];
        if (!cdn || cdn.status === false || !cdn.domain) continue;
        const cdnDomain = toHttps(cdn.domain);
        if (!cdnDomain || seenDomains.has(cdnDomain)) continue;
        seenDomains.add(cdnDomain);
        const lineName = Jmlis.utils.collapseWhitespace(cdn.line || `线路${sources.length}`);
        sources.push({
          quality: qStr,
          label: `${qTag} · ${lineName}`,
          url: `${defaultUrl}&domain=${encodeURIComponent(cdnDomain)}`,
          format: 'hls',
          headers: mediaHeaders,
        });
      }

      return sources;
    },
  });
})();
