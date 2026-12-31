(() => {
  const HOME = 'https://www.literotica.com';
  const SEARCH = 'https://search.literotica.com';
  const API = 'https://literotica.com/api/3';
  const ALLOWED_HOSTS = ['www.literotica.com', 'literotica.com', 'search.literotica.com'];
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const ID_RE = /^[a-z0-9][a-z0-9-]{0,220}$/;

  const RANK_SORT_OPTIONS = [
    { value: 'top-rated', label: '评分最高' },
    { value: 'most-read', label: '播放最多' },
  ];
  const RANK_PERIOD_OPTIONS = [
    { value: 'all', label: '全部' },
    { value: 'week', label: '本周' },
    { value: 'month', label: '本月' },
    { value: 'year', label: '近一年' },
  ];
  const WHERE_OPTIONS = [
    { value: 'text', label: '正文' },
    { value: 'desc', label: '简介' },
    { value: 'tags', label: '标签' },
  ];
  const SEARCH_SORT_OPTIONS = [
    { value: 'relevancy', label: '相关度' },
    { value: 'date', label: '日期' },
    { value: 'vote', label: '评分' },
    { value: 'comments', label: '评论' },
  ];
  const ORDER_OPTIONS = [
    { value: 'desc', label: '降序' },
    { value: 'asc', label: '升序' },
  ];
  const SEARCH_PERIOD_OPTIONS = [
    { value: 'all', label: '不限' },
    { value: '1 week', label: '一周' },
    { value: '1 month', label: '一个月' },
    { value: '3 month', label: '三个月' },
    { value: '6 month', label: '六个月' },
    { value: '1 year', label: '一年' },
  ];
  const DIRECTION_OPTIONS = [
    { value: 'within', label: '以内' },
    { value: 'before', label: '以前' },
  ];
  const YES_NO_OPTIONS = [
    { value: 'all', label: '不限' },
    { value: 'yes', label: '是' },
  ];

  const SEARCH_FILTERS = [
    { key: 'where', label: '搜索范围', default: 'text', options: WHERE_OPTIONS },
    { key: 'sort', label: '排序', default: 'relevancy', options: SEARCH_SORT_OPTIONS },
    { key: 'order', label: '顺序', default: 'desc', options: ORDER_OPTIONS },
    { key: 'period', label: '时间', default: 'all', options: SEARCH_PERIOD_OPTIONS },
    { key: 'direction', label: '时间范围', default: 'within', options: DIRECTION_OPTIONS },
    { key: 'editor', label: '编辑推荐', default: 'all', options: YES_NO_OPTIONS },
    { key: 'winner', label: '获奖作品', default: 'all', options: YES_NO_OPTIONS },
    { key: 'popular', label: '热门', default: 'all', options: YES_NO_OPTIONS },
  ];

  function validId(value) {
    const id = String(value || '').trim();
    if (!ID_RE.test(id)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return id;
  }

  function safePage(raw) {
    const u = Jmlis.url.parse(String(raw || ''), HOME);
    if (
      !u ||
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.hash ||
      !ALLOWED_HOSTS.includes(u.hostname)
    ) {
      throw Jmlis.error('CONFIG', '站点链接无效');
    }
    return u;
  }

  const ALLOWED_AUDIO_EXTS = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac', 'mp4', 'm3u8'];
  const MIME_FORMAT_MAP = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/flac': 'flac',
    'audio/ogg': 'ogg',
    'audio/aac': 'aac',
    'video/mp4': 'mp4',
    'application/x-mpegurl': 'hls',
    'application/vnd.apple.mpegurl': 'hls',
  };

  function safeAudio(raw, mimeType) {
    const u = Jmlis.url.parse(String(raw || ''), HOME);
    if (!u || u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || u.hash) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    const parts = String(u.pathname || '').split('.');
    const ext = parts.length > 1 ? parts.pop().toLowerCase() : '';
    let format = '';
    if (ALLOWED_AUDIO_EXTS.includes(ext)) {
      format = ext === 'm3u8' ? 'hls' : ext;
    } else if (mimeType) {
      const mime = String(mimeType).split(';')[0].trim().toLowerCase();
      format = MIME_FORMAT_MAP[mime] || '';
    }
    if (!format) {
      throw Jmlis.error('UNSUPPORTED', '媒体格式不支持');
    }
    return { url: u.href, format };
  }

  function safeAudioOrNull(raw, mimeType) {
    try {
      return safeAudio(raw, mimeType);
    } catch (_) {
      return null;
    }
  }

  async function fetchPage(ctx, url, params) {
    const target = safePage(url);
    const opts = params && Object.keys(params).length ? { params } : undefined;
    const res = await ctx.http.get(target.href, opts);
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `HTTP ${res.status}`, { statusCode: res.status });
    }
    safePage(res.url || target.href);
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    const doc = await Jmlis.html.parse(body);
    return { doc, body };
  }

  function astAttr(node, name) {
    if (!node || typeof node === 'string' || !node.a) return '';
    const key = String(name || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(node.a, key) ? String(node.a[key]) : '';
  }

  function astText(node) {
    const out = [];
    function walk(n) {
      if (!n) return;
      if (typeof n === 'string') {
        out.push(n);
        return;
      }
      const tag = n.t || '';
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' || tag === 'svg') {
        return;
      }
      const ch = n.c;
      if (ch) {
        for (const c of ch) walk(c);
      }
    }
    walk(node);
    return Jmlis.utils.collapseWhitespace(out.join(''));
  }

  function astFindFirst(node, pred) {
    if (!node || typeof node === 'string') return null;
    const ch = node.c;
    if (!ch) return null;
    for (const c of ch) {
      if (typeof c === 'string') continue;
      if (pred(c)) return c;
      const hit = astFindFirst(c, pred);
      if (hit) return hit;
    }
    return null;
  }

  function isRowContainer(node) {
    if (!node || typeof node === 'string' || !node.t || node.t === '#root') return false;
    if (node.t === 'article' || node.t === 'li') return true;
    if (astAttr(node, 'typeof') === 'CreativeWork') return true;
    const cls = astAttr(node, 'class');
    return cls.includes('_item_') || cls.includes('story');
  }

  function hasToken(value, token) {
    if (!value) return false;
    return value.split(/\s+/).includes(token);
  }

  function parseEntries(doc) {
    const items = [];
    const seen = new Set();
    const root = doc && doc.__raw;
    if (!root) return items;

    const stack = [];
    function walk(node) {
      if (!node || typeof node === 'string') return;
      const isElem = Boolean(node.t && node.t !== '#root');
      if (isElem && node.t === 'a') {
        const href = astAttr(node, 'href');
        if (href) {
          let url = null;
          try {
            const resolved = Jmlis.url.resolve(HOME, href);
            if (resolved) url = safePage(resolved);
          } catch (_) {
            url = null;
          }
          if (url) {
            const match = /^\/s\/([a-z0-9][a-z0-9-]{0,220})\/?$/.exec(url.pathname);
            if (match && !seen.has(match[1])) {
              let row = null;
              for (let i = stack.length - 1; i >= 0; i--) {
                if (isRowContainer(stack[i])) {
                  row = stack[i];
                  break;
                }
              }
              if (!row && stack.length > 0) {
                row = stack[stack.length - 1];
              }
              const hasAudioCat = row && astFindFirst(row, (n) =>
                n.t === 'a' && astAttr(n, 'href').includes('/c/audio-sex-stories')
              );
              if (hasAudioCat) {
                const title = astText(node);
                if (title && !/^(?:Page \d+|Next|Previous)$/i.test(title)) {
                  const authorNode = astFindFirst(row, (n) =>
                    hasToken(astAttr(n, 'property'), 'author') ||
                    (n.t === 'a' && astAttr(n, 'href').includes('/authors/'))
                  );
                  let author = '';
                  if (authorNode) {
                    const metaName = astFindFirst(authorNode, (n) =>
                      n.t === 'meta' && astAttr(n, 'property') === 'name'
                    );
                    author = (metaName ? astAttr(metaName, 'content') : '') ||
                      astText(authorNode).replace(/^by\s+/i, '');
                  }
                  const dateNode = astFindFirst(row, (n) =>
                    astAttr(n, 'property') === 'datePublished'
                  );
                  seen.add(match[1]);
                  const item = {
                    id: match[1],
                    title,
                    cover: '',
                    uploaded: dateNode ? astAttr(dateNode, 'content') : '',
                  };
                  if (author) item.authors = [author];
                  items.push(item);
                }
              }
            }
          }
        }
      }

      if (isElem) stack.push(node);
      if (node.c) {
        for (const child of node.c) walk(child);
      }
      if (isElem) stack.pop();
    }

    walk(root);
    return items;
  }

  function findSearchState(html) {
    const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = scriptRe.exec(html)) !== null) {
      const text = m[1] || '';
      const idx = text.indexOf('"search":{');
      if (idx >= 0) return text.slice(idx);
    }
    return '';
  }

  async function htmlListing(ctx, url, req, params, audioSearch) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const maxAttempts = audioSearch ? 3 : 1;
    let doc = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const queryParams = Object.assign({}, params || {});
      if (page > 1) queryParams.page = page;
      const fetched = await fetchPage(ctx, url, queryParams);
      if (audioSearch) {
        const searchSlice = findSearchState(fetched.body);
        if (!/"filters"\s*:\s*\{[^{}]*"categories"\s*:\s*\[\s*39\s*\]/.test(searchSlice)) {
          continue;
        }
      }
      doc = fetched.doc;
      break;
    }
    if (!doc) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }

    const items = parseEntries(doc);
    const targetUrl = Jmlis.url.parse(url, HOME);
    let hasNext = false;
    for (const a of doc.select('a[href]')) {
      const resolved = Jmlis.url.resolve(url, a.attr('href'));
      if (!resolved) continue;
      let next = null;
      try {
        next = safePage(resolved);
      } catch (_) {
        continue;
      }
      if (!targetUrl || next.hostname !== targetUrl.hostname || next.pathname !== targetUrl.pathname) {
        continue;
      }
      const pNum = Number((next.searchParams && next.searchParams.get('page')) || 0);
      if (pNum > page) hasNext = true;
    }
    const result = { items, page, hasNext };
    if (hasNext) result.cursor = String(page + 1);
    return result;
  }

  async function fetchWork(ctx, value) {
    const id = validId(value);
    const { doc } = await fetchPage(ctx, `${HOME}/s/${id}`, {});
    const h1 = doc.selectFirst('h1');
    const title = h1 ? h1.text() : '';
    if (!title) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    const audios = [];
    const seen = new Set();
    for (const el of doc.select('audio[src], audio source[src]')) {
      const raw = el.attr('src');
      const parsed = safeAudioOrNull(raw, el.attr('type'));
      if (!parsed || seen.has(parsed.url)) continue;
      seen.add(parsed.url);
      const label = String(el.attr('label') || el.attr('data-label') || '').trim();
      audios.push({
        url: parsed.url,
        format: parsed.format,
        label,
      });
    }
    if (!audios.length) {
      throw Jmlis.error('UNSUPPORTED', '此作品暂无可用播放地址');
    }
    const authorEl = doc.selectFirst('a[rel="author"], a[href*="/authors/"]');
    const author = authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()).replace(/^by\s+/i, '') : '';
    const descMeta = doc.selectFirst('meta[name="description"]');
    const description = descMeta ? descMeta.attr('content') : '';
    const dateEl = doc.selectFirst('meta[property="article:published_time"], time[datetime], [property="datePublished"]');
    const uploaded = dateEl
      ? Jmlis.utils.collapseWhitespace(dateEl.attr('content') || dateEl.attr('datetime') || dateEl.text())
      : '';
    const tags = [];
    const tagSeen = new Set();
    for (const a of doc.select('a[href*="/tags/"], a[rel="tag"], .tags a')) {
      const name = Jmlis.utils.collapseWhitespace(a.text());
      if (!name || tagSeen.has(name.toLowerCase())) continue;
      tagSeen.add(name.toLowerCase());
      tags.push(name);
    }
    const stats = {};
    const viewsEl = doc.selectFirst('[itemprop="interactionCount"], .views, .view-count');
    const views = viewsEl ? Jmlis.utils.parseCount(viewsEl.attr('content') || viewsEl.text()) : 0;
    if (views > 0) stats.views = views;
    const commentsEl = doc.selectFirst('.comments-count, .comment-count');
    const comments = commentsEl ? Jmlis.utils.parseCount(commentsEl.text()) : 0;
    if (comments > 0) stats.comments = comments;
    const likesEl = doc.selectFirst('.rating, .likes-count, .vote-count');
    const likes = likesEl ? Jmlis.utils.parseCount(likesEl.text()) : 0;
    if (likes > 0) stats.likes = likes;
    return {
      id,
      title,
      author,
      audio: audios[0],
      audios,
      description,
      uploaded,
      tags,
      stats,
      views,
      likes: likes > 0 ? String(likes) : '',
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'literotica_audio',
    name: 'Literotica Audio',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'asmr',
    language: 'en',
    color: '#AE3942',
    description: '英语原创音声与有声故事，支持排行和搜索',
    homepage: `${HOME}/c/audio-sex-stories`,
    domains: ['literotica.com'],
    network: { mode: 'browser', vpnHint: true },
    browseLayout: 'list',
    defaultFeed: 'rank',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    linkPatterns: ['literotica\\.com/s/([a-z0-9][a-z0-9-]{0,220})(?:/|[?#]|$)'],
    idPattern: '^[a-z0-9][a-z0-9-]{0,220}$',
    feeds: [
      {
        key: 'rank',
        label: '排行',
        layout: 'list',
        pagination: 'paged',
        options: [
          { key: 'sort', label: '排序', default: 'top-rated', options: RANK_SORT_OPTIONS },
          { key: 'period', label: '时间', default: 'all', options: RANK_PERIOD_OPTIONS },
        ],
      },
      { key: 'recent', label: '最新', layout: 'list', pagination: 'paged' },
    ],
    searchFilters: SEARCH_FILTERS,

    async feed(key, req) {
      if (key === 'recent') {
        const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
        const res = await this.http.get(`${API}/stories/new`, {
          params: {
            params: JSON.stringify({ category: 39, page, pageSize: 35 }),
          },
        });
        if (res.status < 200 || res.status >= 300) {
          throw Jmlis.error('HTTP', `HTTP ${res.status}`, { statusCode: res.status });
        }
        const body = String(res.body || '');
        if (body.length > MAX_BODY_BYTES) {
          throw Jmlis.error('PARSE', '媒体数据无效');
        }
        let data;
        try {
          data = JSON.parse(body);
        } catch (_) {
          throw Jmlis.error('PARSE', '媒体数据无效');
        }
        if (
          !data ||
          !Array.isArray(data.submissions) ||
          !data.meta ||
          !Number.isSafeInteger(data.meta.submissions_count)
        ) {
          throw Jmlis.error('PARSE', '媒体数据无效');
        }
        const items = data.submissions
          .filter((value) => value && value.type === 'audio')
          .map((value) => {
            const rawSlug = String(value.url || '').replace(/^\/?s\//, '').replace(/\/$/, '');
            const item = {
              id: validId(rawSlug),
              title: String(value.title || ''),
              cover: '',
              authors: value.authorname ? [String(value.authorname)] : [],
              uploaded: String(value.date_approve || ''),
              subtitle: String(value.description || ''),
            };
            if (value.language === 1) item.language = 'en';
            return item;
          });
        const total = data.meta.submissions_count;
        return {
          items,
          page,
          total,
          totalPages: Math.max(1, Math.ceil(total / 35)),
          hasNext: page * 35 < total,
        };
      }

      if (key !== 'rank') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      const opts = (req && req.options) || {};
      const sort = String(opts.sort || 'top-rated');
      const period = String(opts.period || 'all');
      if (
        !['top-rated', 'most-read'].includes(sort) ||
        !['all', 'week', 'month', 'year'].includes(period)
      ) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      return htmlListing(
        this,
        `${HOME}/top/audio/${sort}/audio-39`,
        req,
        period === 'all' ? {} : { period },
        false
      );
    },

    async search(req) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) {
        return { items: [], page: 1, hasNext: false };
      }
      if (keyword.length > 200) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const selected = (req && (req.filters || req.options)) || {};
      const where = String(selected.where || 'text');
      const sort = String(selected.sort || 'relevancy');
      const order = String(selected.order || 'desc');
      const period = String(selected.period || 'all');
      const direction = String(selected.direction || 'within');
      const author = String(selected.author || '').trim();
      const editor = String(selected.editor || 'all');
      const winner = String(selected.winner || 'all');
      const popular = String(selected.popular || 'all');

      if (
        !['text', 'desc', 'tags'].includes(where) ||
        !['relevancy', 'date', 'vote', 'comments'].includes(sort) ||
        !['desc', 'asc'].includes(order) ||
        !['all', '1 week', '1 month', '3 month', '6 month', '1 year'].includes(period) ||
        !['within', 'before'].includes(direction) ||
        author.length > 100 ||
        /[\x00-\x1f\x7f]/.test(author) ||
        [editor, winner, popular].some((v) => v !== 'all' && v !== 'yes')
      ) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }

      const params = { query: keyword, type: 'story', categories: '39' };
      if (where !== 'text') params.where = where;
      if (sort !== 'relevancy') params.sort = sort;
      if (order !== 'desc') params.sortOrder = order;
      if (period !== 'all') params.period = period;
      if (period !== 'all' && direction === 'before') params.timeDirection = 'before';
      if (author) params.author = author;
      if (editor === 'yes') params.editorsChoice = 'true';
      if (winner === 'yes') params.winner = 'true';
      if (popular === 'yes') params.popular = 'true';

      return htmlListing(this, `${SEARCH}/`, req, params, true);
    },

    async filterOptions(req) {
      const filter = req && req.filter;
      const scope = req && req.scope;
      if (scope === 'feed') {
        if (filter === 'sort') return RANK_SORT_OPTIONS;
        if (filter === 'period') return RANK_PERIOD_OPTIONS;
        return [];
      }
      if (filter === 'where') return WHERE_OPTIONS;
      if (filter === 'sort') return SEARCH_SORT_OPTIONS;
      if (filter === 'order') return ORDER_OPTIONS;
      if (filter === 'period') return SEARCH_PERIOD_OPTIONS;
      if (filter === 'direction') return DIRECTION_OPTIONS;
      if (filter === 'editor' || filter === 'winner' || filter === 'popular') return YES_NO_OPTIONS;
      return [];
    },

    async detail(workId) {
      const work = await fetchWork(this, workId);
      const out = {
        id: work.id,
        title: work.title,
        cover: '',
        url: `${HOME}/s/${work.id}`,
        description: work.description,
        chapters: null,
        singleChapterId: '_',
      };
      if (work.author) {
        out.authors = [work.author];
        out.authorSearch = { filters: { author: work.author } };
      }
      if (work.uploaded) {
        out.uploaded = work.uploaded;
        out.publishedAt = work.uploaded;
      }
      if (Array.isArray(work.tags) && work.tags.length) out.tags = work.tags;
      if (work.views > 0) out.views = work.views;
      if (work.likes) out.likes = work.likes;
      if (work.stats && Object.keys(work.stats).length) out.stats = work.stats;
      return out;
    },

    async videos(workId) {
      const work = await fetchWork(this, workId);
      const list = Array.isArray(work.audios) && work.audios.length ? work.audios : [work.audio];
      return list.map((src, idx) => {
        const quality = String(src.label || (idx === 0 ? '原画' : src.format.toUpperCase()));
        return {
          quality,
          url: src.url,
          format: src.format,
          label: quality,
          preferred: idx === 0,
          headers: { Referer: `${HOME}/` },
        };
      });
    },
  });
})();
