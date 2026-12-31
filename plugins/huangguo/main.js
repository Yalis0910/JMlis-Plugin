/*
 * 黄果短剧：列表采用站点当前分类 API 与服务端渲染页面。
 * 分集目录来自真实的 data-ep-id 链接；epPlaySrcs 只预载邻集，不是完整目录。
 * 播放地址带时效签名，每次播放重新读取指定分集，不缓存媒体地址。
 */
(() => {
  const BASE = 'https://huangguoai.com';
  const COVER_ASPECT = 374 / 420;
  const FALLBACK_HOSTS = {
    'mts.hhjd.mobi': ['ts.zhixunkeji.xyz', 'tx.doudou520.online'],
  };

  const CATEGORY_OPTIONS = [
    { value: 'ai-duanju', label: 'AI短剧' },
    { value: 'ai-manju', label: 'AI 漫剧' },
    { value: 'ai-huanlian', label: 'AI 换脸' },
    { value: 'ai-mogai', label: 'AI 魔改' },
  ];
  const RANKING_OPTIONS = [
    { value: 'hot', label: '热门榜' },
    { value: 'recommend', label: '推荐榜' },
    { value: 'potential', label: '潜力榜' },
  ];
  const SORT_OPTIONS = [
    { value: 'hot', label: '热门' },
    { value: 'new', label: '最新' },
    { value: 'score', label: '高分推荐' },
    { value: 'collect', label: '收藏' },
  ];

  const SKIP_TAGS = { script: true, style: true, noscript: true, template: true, svg: true };

  function absolute(value) {
    if (!value || typeof value !== 'string') return '';
    const u = Jmlis.url.parse(value.trim(), BASE);
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password) return '';
    return u.href;
  }

  function hasClass(node, cls) {
    if (!node || typeof node === 'string' || !node.a) return false;
    const raw = ` ${String(node.a['class'] || '').replace(/\s+/g, ' ').trim()} `;
    return raw.includes(` ${cls} `);
  }

  function cleanText(node) {
    if (!node) return '';
    if (node.__raw) {
      const out = [];
      const walk = (n) => {
        if (!n) return;
        if (typeof n === 'string') {
          out.push(n);
          return;
        }
        const tag = n.t || '';
        if (SKIP_TAGS[tag] || hasClass(n, 'sr-only')) return;
        const ch = n.c;
        if (!ch) return;
        for (let i = 0; i < ch.length; i++) walk(ch[i]);
      };
      walk(node.__raw);
      return Jmlis.utils.collapseWhitespace(out.join(''));
    }
    return node.text();
  }

  function decodeEntities(str) {
    return String(str || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, entity) => {
      const lower = entity.toLowerCase();
      if (lower === 'amp') return '&';
      if (lower === 'lt') return '<';
      if (lower === 'gt') return '>';
      if (lower === 'quot') return '"';
      if (lower === 'apos') return "'";
      if (lower === 'nbsp') return ' ';
      if (lower.startsWith('#x')) {
        const code = parseInt(lower.slice(2), 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      if (lower.startsWith('#')) {
        const code = parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return m;
    });
  }

  function commentText(raw) {
    const s = String(raw || '')
      .replace(/\r\n?/g, '\n')
      .replace(/<\s*br\s*\/?\s*>/gi, '\n')
      .replace(/<\s*\/\s*(?:p|div|li|blockquote|h[1-6])\s*>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    return decodeEntities(s)
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function commentAvatar(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return absolute(raw);
  }

  function pageNumber(value) {
    const page = Number(value);
    return Number.isSafeInteger(page) && page > 0 ? page : 1;
  }

  function workId(value) {
    const id = String(value || '');
    if (!/^[1-9]\d*$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '黄果短剧作品不存在');
    }
    return id;
  }

  async function request(plugin, path, params) {
    const res = await plugin.http.get(BASE + path, {
      params,
      headers: {
        Referer: `${BASE}/`,
        'Cache-Control': 'no-cache',
      },
    });
    if (res.status === 401) throw Jmlis.error('LOGIN_REQUIRED', '黄果短剧需要登录后访问');
    if (res.status === 403) throw Jmlis.error('BLOCKED', '黄果短剧访问受限');
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '黄果短剧作品或分集不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '黄果短剧请求失败', { statusCode: res.status });
    }
    return res;
  }

  async function fetchDocument(plugin, path, params) {
    const res = await request(plugin, path, params);
    return await Jmlis.html.parse(res.body);
  }

  function parseCards(root, ranking = false) {
    if (!root) return [];
    const seen = new Set();
    const items = [];
    for (const card of root.select(ranking ? '.hg-rank-item' : '.hg-drama-card')) {
      const anchor = card.selectFirst(ranking ? '.hg-rank-item__cover' : '.hg-drama-card__cover-link');
      const match = /\/(?:video|detail)\/(\d+)(?:\/|$)/.exec(anchor ? anchor.attr('href') || '' : '');
      const img = anchor ? anchor.selectFirst('img') : null;
      if (!match || !img || seen.has(match[1])) continue;
      const title =
        cleanText(card.selectFirst(ranking ? '.hg-rank-item__title' : '.hg-drama-card__title')) ||
        img.attr('alt') ||
        '';
      if (!title) continue;
      seen.add(match[1]);
      const width = Number(img.attr('width'));
      const height = Number(img.attr('height'));
      const item = {
        id: match[1],
        title,
        cover: absolute(img.attr('data-src') || img.attr('src')),
        coverAspect: width > 0 && height > 0 ? width / height : COVER_ASPECT,
        subtitle: cleanText(card.selectFirst('.hg-drama-card__episode')),
      };
      const rating = parseFloat(cleanText(card.selectFirst('.hg-drama-card__score')));
      if (rating > 0) item.rating = rating;
      items.push(item);
    }
    return items;
  }

  function parseList(doc, page, ranking = false) {
    // 页头的搜索建议也有卡片，必须限定到主内容，空搜索才不会返回推荐作品。
    const main = doc.selectFirst('main');
    if (!main || !main.selectFirst('.hg-list-page, .hg-card-grid, .hg-rank-list')) {
      throw Jmlis.error('PARSE', '黄果短剧列表解析失败');
    }
    const items = parseCards(main, ranking);
    let totalPages = page;
    let hasNext = false;
    for (const a of main.select('.hg-pager a[href]')) {
      const href = a.attr('href') || '';
      const match = /\/(\d+)\/?(?:[?#].*)?$/.exec(href) || /[?&]page=(\d+)/.exec(href);
      if (match) {
        const target = Number(match[1]);
        totalPages = Math.max(totalPages, target);
        if (target > page) hasNext = true;
      }
      if (a.attr('rel') === 'next') hasNext = true;
    }
    return { items, page, totalPages, hasNext: items.length > 0 && hasNext };
  }

  async function categoryPage(plugin, category, sort, page) {
    if (!['ai-duanju', 'ai-manju', 'ai-huanlian', 'ai-mogai'].includes(category)) {
      throw Jmlis.error('CONFIG', '黄果短剧分类无效');
    }
    const resolvedSort = ['hot', 'new', 'score', 'collect'].includes(sort) ? sort : 'hot';
    const res = await request(plugin, `/api/videos/category/${category}`, {
      sort: resolvedSort,
      page,
      size: 20,
    });
    let payload;
    try {
      payload = JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '黄果短剧列表解析失败');
    }
    if (Number(payload.status) !== 1) {
      const message = String(payload.msg || '');
      if (/登录|登入|login|unauthorized/i.test(message)) {
        throw Jmlis.error('LOGIN_REQUIRED', '黄果短剧需要登录后访问');
      }
      if (/权限|会员|付费|受限|forbidden/i.test(message)) {
        throw Jmlis.error('BLOCKED', '黄果短剧访问受限');
      }
      throw Jmlis.error('PARSE', '黄果短剧列表请求失败');
    }
    const data = payload.data;
    if (!data || !Array.isArray(data.items) || !data.pagination || Number(data.pagination.page) !== page) {
      throw Jmlis.error('PARSE', '黄果短剧列表解析失败');
    }
    const items = data.items
      .filter((it) => it && /^\d+$/.test(String(it.id)) && it.title)
      .map((it) => ({
        id: String(it.id),
        title: String(it.title),
        cover: absolute(it.cover),
        coverAspect: COVER_ASPECT,
        duration: typeof it.duration === 'string' ? it.duration : '',
        rating: Number(it.score) || null,
        likes: Number(it.like_count) || null,
        uploaded: it.created_at || '',
      }));
    const totalPages = Math.max(0, Number(data.pagination.pages) || 0);
    return {
      items,
      page,
      totalPages,
      total: Number(data.pagination.total) || 0,
      hasNext: page < totalPages,
    };
  }

  function extractScriptById(html, id) {
    const escaped = String(id || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<script\\b[^>]*\\bid\\s*=\\s*(?:"${escaped}"|'${escaped}'|${escaped})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>`, 'i');
    const m = re.exec(String(html || ''));
    return m ? m[1] : '';
  }

  function parseInitialData(html, doc, id) {
    let rawJson = extractScriptById(html, 'videoInitialData');
    if (!rawJson) {
      const node = doc.selectFirst('#videoInitialData');
      if (node && node.__raw && Array.isArray(node.__raw.c)) {
        rawJson = node.__raw.c.filter((c) => typeof c === 'string').join('');
      }
    }
    if (!rawJson) throw Jmlis.error('PARSE', '黄果短剧详情解析失败');
    let data;
    try {
      data = JSON.parse(rawJson);
    } catch (_) {
      throw Jmlis.error('PARSE', '黄果短剧详情解析失败');
    }
    if (!data || String(data.id) !== id || !data.title) {
      throw Jmlis.error('NOT_FOUND', '黄果短剧作品不存在');
    }
    return data;
  }

  function parseEpisodes(doc, id) {
    const chapters = [];
    const seen = new Set();
    for (const a of doc.select('a[data-ep-id]')) {
      const ep = a.attr('data-ep-id') || '';
      const match = /\/video\/(\d+)\/(?:ep-(\d+)\/?)?(?:[?#].*)?$/.exec(a.attr('href') || '');
      if (!/^[1-9]\d*$/.test(ep) || (match && (match[1] !== id || (match[2] && match[2] !== ep))) || seen.has(ep)) {
        continue;
      }
      seen.add(ep);
      const rawText = cleanText(a);
      const title = rawText || `第${ep}集`;
      const durEl = a.selectFirst('.ep-dur, .duration, .time');
      const duration = durEl ? cleanText(durEl) : '';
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
    return chapters.length ? chapters : null;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'huangguo',
    name: '黄果短剧',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'aiDrama',
    color: '#F2AD24',
    language: 'zh',
    description: 'AI短剧与漫剧，支持分类、排行、搜索和分集播放',
    homepage: BASE,
    domains: ['huangguoai.com'],
    linkPatterns: ['huangguoai\\.com/(?:video|detail)/(\\d+)(?:/|[?#]|$)'],
    idPattern: '^(\\d+)$',
    imageHeaders: { Referer: `${BASE}/` },
    imageDecrypt: {
      type: 'aes-cbc',
      keyBase64: 'ZjVkOTY1ZGY3NTMzNjI3MA==',
      ivBase64: 'OTdiNjAzOTRhYmMyZmJlMQ==',
    },
    network: { mode: 'native', vpnHint: false },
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
            label: '类型',
            default: 'ai-duanju',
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
    ],
    searchHint: '搜索作品名、标签或作者',

    async feed(key, req = {}) {
      const page = pageNumber(req.page);
      const options = req.options || {};
      if (key === 'category') {
        return categoryPage(this, options.category || 'ai-duanju', options.sort || 'hot', page);
      }
      if (key === 'ranking') {
        // 当前站点榜单为固定条目，没有下一页；不能反复把第一页当作下一页返回。
        if (page > 1) return { items: [], page, totalPages: 1, hasNext: false };
        const ranking = options.ranking || 'hot';
        if (!['hot', 'recommend', 'potential'].includes(ranking)) {
          throw Jmlis.error('CONFIG', '黄果短剧榜单无效');
        }
        const doc = await fetchDocument(this, `/ranks/${ranking}/`);
        return parseList(doc, page, true);
      }
      const route = { recommend: 'recommend', latest: 'newest' }[key];
      if (!route) throw Jmlis.error('CONFIG', '黄果短剧列表无效');
      const doc = await fetchDocument(this, `/${route}${page > 1 ? '/' + page : ''}/`);
      return parseList(doc, page);
    },

    async search(req = {}) {
      const page = pageNumber(req.page);
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page, totalPages: 0, hasNext: false };
      const doc = await fetchDocument(this, '/search/', { keyword, page });
      return parseList(doc, page);
    },

    async comments(value, req = {}) {
      const work = workId(value);
      const parent = req.parentId == null || req.parentId === '' ? null : String(req.parentId);
      const episode = req.context && req.context.episodeId;
      const ep = episode == null || episode === '' || episode === '_' ? 1 : Number(episode);
      if (!Number.isSafeInteger(ep) || ep < 1 || (parent && !/^[1-9]\d*$/.test(parent))) {
        throw Jmlis.error('CONFIG', '评论参数无效');
      }
      if (req.sort && req.sort !== 'default') {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      let page = pageNumber(req.page);
      let previous = [];
      let revision = '';
      if (req.cursor) {
        let state;
        try {
          state = JSON.parse(req.cursor);
        } catch (_) {}
        if (
          !state ||
          state.work !== work ||
          state.ep !== ep ||
          state.parent !== parent ||
          state.page !== page ||
          !Array.isArray(state.ids) ||
          typeof state.revision !== 'string'
        ) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
        previous = state.ids;
        revision = state.revision;
      }
      const path = `/api/videos/${work}/comments${parent ? '/' + parent + '/replies' : ''}`;
      const read = async () => {
        const params = { page, size: 12 };
        if (!parent) params.ep = ep;
        if (revision) params.revision = revision;
        const response = await request(this, path, params);
        let payload;
        try {
          payload = JSON.parse(String(response.body || ''));
        } catch (_) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        const data = payload && payload.data;
        if (
          Number(payload && payload.status) !== 1 ||
          !data ||
          !Array.isArray(data.items) ||
          !data.pagination ||
          (!parent && Number(data.ep) !== ep)
        ) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        return data;
      };
      let data = await read();
      let reset = false;
      if (page > 1 && (data.reset === true || (revision && data.revision !== revision))) {
        page = 1;
        previous = [];
        revision = '';
        reset = true;
        data = await read();
      }
      if (Number(data.pagination.page) !== page || typeof data.revision !== 'string') {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const mapRow = (row, parentId) => {
        const id = String((row && row.id) || '');
        const body = commentText((row && (row.content || row.text)) || '');
        if (!/^[1-9]\d*$/.test(id) || !body.length) return null;
        const replies = (Array.isArray(row.reply_list) ? row.reply_list : [])
          .map((child) => mapRow(child, id))
          .filter(Boolean);
        const avatar = commentAvatar(row.avatar);
        const author = { name: String(row.nickname || '') };
        if (avatar) author.avatar = avatar;
        const replyCount = Number(row.reply_count) || replies.length;
        const out = {
          id,
          author,
          body,
          date: row.created_at || row.time || undefined,
          likes: Number(row.like_count) || 0,
          replyCount,
          replies,
          repliesAvailable: !parentId && replyCount > 0,
        };
        if (parentId) out.parentId = parentId;
        return out;
      };
      const seen = new Set(previous);
      const items = [];
      for (const row of data.items) {
        const item = mapRow(row, parent);
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      }
      if (
        data.items.length &&
        !items.length &&
        !data.items.every((row) => previous.includes(String(row && row.id)))
      ) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const hasNext = items.length > 0 && page < Number(data.pagination.pages);
      return {
        items,
        page,
        reset,
        total: Number(data.pagination.total) || 0,
        hasNext,
        cursor: hasNext
          ? JSON.stringify({ work, ep, parent, page: page + 1, revision: data.revision, ids: [...seen] })
          : null,
      };
    },

    async detail(value) {
      const id = workId(value);
      const url = `${BASE}/video/${id}/`;
      const res = await request(this, `/video/${id}/`);
      const html = String(res.body || '');
      const doc = await Jmlis.html.parse(html);
      const data = parseInitialData(html, doc, id);
      const names = Array.isArray(data.tags) ? data.tags : [];
      const tags = [...new Set(names.filter((name) => typeof name === 'string' && name.trim()))].map(
        (name) => ({ name, keyword: name })
      );
      const chapters = parseEpisodes(doc, id);
      const author = data.author ? String(data.author).trim() : '';
      const views = Jmlis.utils.parseCount(data.views || '');
      const likesNum = data.likesNum != null && Number.isFinite(Number(data.likesNum)) && Number(data.likesNum) > 0
        ? Math.floor(Number(data.likesNum))
        : 0;
      const stats = {};
      if (Number.isFinite(views) && views > 0) stats.views = Math.floor(views);
      if (likesNum > 0) stats.likes = likesNum;
      const result = {
        id,
        title: data.title,
        url,
        cover: absolute(data.coverSrc || data.posterSrc),
        coverAspect: COVER_ASPECT,
        authors: author ? [author] : [],
        authorSearch: author ? { keyword: author } : null,
        description: typeof data.description === 'string' ? data.description : '',
        uploaded: data.time || '',
        mediaType: 'video',
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters,
        related: parseCards(doc.selectFirst('#related-grid, .hg-play__related')).filter(
          (it) => it.id !== id
        ),
      };
      if (Number.isFinite(views) && views > 0) result.views = Math.floor(views);
      if (likesNum > 0) result.likes = String(likesNum);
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
