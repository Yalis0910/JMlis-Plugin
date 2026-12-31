(() => {
  const BASE = 'https://www.pornhub.com';
  const ORIGIN = 'https://www.pornhub.com';
  const DOMAIN = 'pornhub.com';
  const ID_RE = /^[a-z0-9]{5,64}$/;
  const CREATOR_RE = /^\/(?:channels|model|pornstar|users)\/[a-z0-9_-]+\/?$/i;

  const SEARCH_FILTERS = [
    {
      key: 'sort',
      label: '排序',
      default: '',
      options: [
        { value: '', label: '相关度' },
        { value: 'mr', label: '最新' },
        { value: 'mv', label: '最多观看' },
        { value: 'tr', label: '评分' },
        { value: 'lg', label: '时长' },
      ],
    },
    {
      key: 'period',
      label: '周期',
      default: 'a',
      options: [
        { value: 'a', label: '不限' },
        { value: 't', label: '今天' },
        { value: 'w', label: '本周' },
        { value: 'm', label: '本月' },
        { value: 'y', label: '本年' },
      ],
    },
    {
      key: 'production',
      label: '类型',
      default: '',
      options: [
        { value: '', label: '不限' },
        { value: 'professional', label: '专业制作' },
        { value: 'homemade', label: '自制' },
      ],
    },
  ];

  function isPublicHost(host) {
    const h = String(host || '').trim().toLowerCase();
    if (!h) return false;
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') && h.endsWith(']')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    return true;
  }

  function safeHttps(raw, base = BASE) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    if (!isPublicHost(u.hostname)) return '';
    return u.href;
  }

  function parseSiteUrl(raw, base = BASE) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const h = String(u.hostname || '').toLowerCase();
    if (h !== DOMAIN && !h.endsWith('.' + DOMAIN)) return null;
    return u;
  }

  function validId(id) {
    const value = String(id || '').trim();
    if (!ID_RE.test(value)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return value;
  }

  function pageUrl(value) {
    const u = Jmlis.url.parse(String(value || '').trim(), BASE);
    if (!u) throw Jmlis.error('CONFIG', '视频列表地址无效');
    return u.href;
  }

  function astHasClass(node, cls) {
    if (!node || typeof node === 'string' || !node.a) return false;
    const raw = ` ${String(node.a['class'] || '').replace(/\s+/g, ' ').trim()} `;
    return raw.includes(` ${cls} `);
  }

  function astAttr(node, name) {
    if (!node || typeof node === 'string' || !node.a) return '';
    const k = String(name || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(node.a, k) ? String(node.a[k]) : '';
  }

  function astFindFirst(node, pred) {
    if (!node || typeof node === 'string') return null;
    if (pred(node)) return node;
    const ch = node.c;
    if (!ch) return null;
    for (let i = 0; i < ch.length; i++) {
      const found = astFindFirst(ch[i], pred);
      if (found) return found;
    }
    return null;
  }

  function astText(node, preserveBr = false) {
    const out = [];
    const blockTags = { p: true, div: true, li: true, blockquote: true, br: true };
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
      if (preserveBr && tag === 'br') {
        out.push('\n');
        return;
      }
      const isBlock = preserveBr && blockTags[tag];
      if (isBlock && out.length && out[out.length - 1] !== '\n') out.push('\n');
      const ch = n.c;
      if (ch) {
        for (let i = 0; i < ch.length; i++) walk(ch[i]);
      }
      if (isBlock && out.length && out[out.length - 1] !== '\n') out.push('\n');
    }
    walk(node);
    if (!preserveBr) return Jmlis.utils.collapseWhitespace(out.join(''));
    return out
      .join('')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isHiddenOrClone(node) {
    if (!node || typeof node === 'string') return false;
    const id = astAttr(node, 'id');
    if (id === 'commentClone') return true;
    if (astHasClass(node, 'commentClone')) return true;
    if (node.a && Object.prototype.hasOwnProperty.call(node.a, 'hidden')) return true;
    return false;
  }

  function collectCommentEntries(rootRaw, desktop) {
    const entries = [];
    function walk(node, parent) {
      if (!node || typeof node === 'string') return;
      if (isHiddenOrClone(node)) return;
      if (desktop) {
        if (parent && astHasClass(parent, 'commentBlock') && astHasClass(node, 'topCommentBlock')) {
          entries.push({ row: node, parent });
        }
      } else {
        if (astHasClass(node, 'commentBlock') && astAttr(node, 'data-id')) {
          entries.push({ row: node, parent });
        }
      }
      const ch = node.c;
      if (!ch) return;
      for (let i = 0; i < ch.length; i++) {
        walk(ch[i], node);
      }
    }
    walk(rootRaw, null);
    return entries;
  }

  function parseCards(doc, requireCover = true) {
    const items = [];
    const seen = new Set();
    for (const c of doc.select('li[data-video-vkey]')) {
      const a = c.selectFirst('.title a[href]') || c.selectFirst('a[href*="view_video.php"]');
      const img = c.selectFirst('img');
      const href = a ? a.attr('href') : '';
      const m = href && /(?:\?|&)viewkey=([a-z0-9]{5,64})(?:&|$)/.exec(href);
      const title = a ? Jmlis.utils.collapseWhitespace(a.text()) : '';
      const rawCover = img ? (img.attr('data-image') || img.attr('src')) : '';
      const image = safeHttps(rawCover, BASE);
      if (!m || !title || (requireCover && !image) || seen.has(m[1])) continue;
      seen.add(m[1]);
      const durEl = c.selectFirst('.duration');
      const viewsEl = c.selectFirst('.views var, .videoViews');
      const upEl = c.selectFirst('.usernameWrap a, .uploaderLink');
      const uploader = upEl ? Jmlis.utils.collapseWhitespace(upEl.text()) : '';
      const views = viewsEl ? Jmlis.utils.parseCount(viewsEl.text()) : 0;
      const item = {
        id: m[1],
        title,
        cover: image || '',
        coverAspect: 16 / 9,
        url: `${BASE}/view_video.php?viewkey=${m[1]}`,
        duration: durEl ? Jmlis.utils.collapseWhitespace(durEl.text()) : '',
      };
      if (views > 0) item.views = views;
      if (uploader) item.uploader = uploader;
      items.push(item);
    }
    return items;
  }

  function parsePlayerData(html) {
    const m = /\bvar\s+flashvars_\d+\s*=\s*/.exec(html);
    if (!m) throw Jmlis.error('UNSUPPORTED', '此影片没有可用的 MP4 清晰度');
    const start = m.index + m[0].length;
    let depth = 0;
    let quoted = false;
    let escape = false;
    for (let end = start; end < html.length; end++) {
      const c = html[end];
      if (quoted) {
        if (escape) escape = false;
        else if (c === '\\') escape = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') {
        quoted = true;
      } else if (c === '{') {
        depth++;
      } else if (c === '}' && --depth === 0) {
        try {
          return JSON.parse(html.slice(start, end + 1));
        } catch (_) {
          break;
        }
      }
    }
    throw Jmlis.error('PARSE', '成人视频播放数据解析失败');
  }

  async function getPage(ctx, url, headers) {
    const opts = { timeout: 30000 };
    if (headers && Object.keys(headers).length) opts.headers = headers;
    const res = await ctx.http.get(url, opts);
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `成人视频请求失败 (HTTP ${res.status})`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    const finalParsed = parseSiteUrl(res.url || url, url);
    const finalUrl = finalParsed ? finalParsed.href : String(res.url || url);
    const doc = await Jmlis.html.parse(body);
    return { html: body, doc, url: finalUrl };
  }

  async function listing(ctx, url, req = {}) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    let target = pageUrl(req.cursor || url);
    if (!req.cursor && page > 1) {
      const u = Jmlis.url.parse(target, BASE);
      if (!u) throw Jmlis.error('CONFIG', '视频列表地址无效');
      u.searchParams.set('page', String(page));
      target = u.href;
    }
    const { doc, url: finalUrl } = await getPage(ctx, target);
    let cursor = null;
    for (const a of doc.select('.pagination a[href], .pagination3 a[href]')) {
      const u = Jmlis.url.parse(a.attr('href'), finalUrl);
      if (!u) continue;
      if (Number(u.searchParams.get('page')) === page + 1) {
        cursor = pageUrl(u.href);
        break;
      }
    }
    return {
      items: parseCards(doc),
      page,
      hasNext: Boolean(cursor),
      cursor,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'pornhub',
    name: 'Pornhub',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#FF9900',
    description: '综合成人视频，支持推荐、分类、搜索、评论和多清晰度播放',
    homepage: BASE,
    domains: [DOMAIN],
    network: { mode: 'native', origin: ORIGIN, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: ORIGIN },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['pornhub\\.com/view_video\\.php\\?(?:[^#]*&)?viewkey=([a-z0-9]{5,64})(?:&|#|$)'],
    idPattern: '^[a-z0-9]{5,64}$',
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
          { value: '240', label: '240P' },
        ],
      },
    ],
    defaultFeed: 'recommend',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          {
            key: 'category',
            label: '分类',
            default: '',
            dynamic: true,
            options: [],
          },
        ],
      },
    ],
    searchHint: '搜索作品名或标签',
    searchFilters: SEARCH_FILTERS,

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') {
        return [];
      }
      const { doc } = await getPage(this, `${BASE}/categories`);
      const options = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const link of doc.select('a[href]')) {
        const href = link.attr('href');
        if (!/^\/categories\/[a-z0-9_-]+$/.test(href) && !/^\/video\?c=\d{1,6}$/.test(href)) continue;
        const label = Jmlis.utils.collapseWhitespace(link.text()).replace(/\s+[\d,]+\s+Videos?\s*$/i, '').trim();
        if (!label || seen.has(href)) continue;
        seen.add(href);
        options.push({ value: href, label });
        if (options.length > 500) throw Jmlis.error('PARSE', '分类列表解析失败');
      }
      if (options.length === 1) throw Jmlis.error('PARSE', '未找到视频分类');
      return options;
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (!category) return listing(this, `${BASE}/recommended`, req);
        if (!/^\/categories\/[a-z0-9_-]+$/.test(category) && !/^\/video\?c=\d{1,6}$/.test(category)) {
          throw Jmlis.error('CONFIG', '视频分类无效');
        }
        return listing(this, `${BASE}${category}`, req);
      }
      if (key !== 'recommend') throw Jmlis.error('CONFIG', '未知视频列表');
      return listing(this, `${BASE}/recommended`, req);
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const filters = req.filters || {};
      const sort = String(filters.sort || '');
      if (!['', 'mr', 'mv', 'tr', 'lg'].includes(sort)) throw Jmlis.error('CONFIG', '筛选参数无效');
      const period = String(filters.period || 'a');
      if (!['a', 't', 'w', 'm', 'y'].includes(period)) throw Jmlis.error('CONFIG', '筛选参数无效');
      const production = String(filters.production || '');
      if (!['', 'professional', 'homemade'].includes(production)) throw Jmlis.error('CONFIG', '筛选参数无效');
      const queryObj = { search: keyword };
      if (sort) queryObj.o = sort;
      if (period !== 'a') queryObj.t = period;
      if (production) queryObj.p = production;
      const qs = Jmlis.url.buildQuery(queryObj);
      return listing(this, `${BASE}/video/search?${qs}`, req);
    },

    async detail(value) {
      const id = validId(value);
      const { doc, url } = await getPage(this, `${BASE}/view_video.php?viewkey=${id}`);
      const h1 = doc.selectFirst('h1.title');
      const ogTitle = doc.selectFirst('meta[property="og:title"]');
      const title = Jmlis.utils.collapseWhitespace(
        (h1 ? h1.text() : '') || (ogTitle ? ogTitle.attr('content') : '')
      );
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const cover = safeHttps(ogImg ? ogImg.attr('content') : '', BASE);
      if (!title || !cover) throw Jmlis.error('PARSE', '成人视频详情解析失败');

      const tags = [];
      const seenTags = new Set();
      for (const a of doc.select('.video-detailed-info a[href*="/video/search"], .abovePlayerButtons a[href*="/video/search"]')) {
        const u = parseSiteUrl(a.attr('href'), BASE);
        const keyword = u ? (u.searchParams.get('search') || '').trim() : '';
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (keyword && name && !seenTags.has(keyword)) {
          seenTags.add(keyword);
          tags.push({ name, keyword });
        }
      }

      const authorEl = doc.selectFirst('.userInfoContainer .usernameWrapper a[href], .userRow .usernameWrap a[href], .video-info-row .usernameWrap a[href]');
      const authorName = authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '';
      const authorUrl = authorEl ? parseSiteUrl(authorEl.attr('href'), BASE) : null;
      const descEl = doc.selectFirst('.videoDescription');

      const detailObj = {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url,
        description: descEl ? descEl.text() : '',
        authors: authorName ? [authorName] : [],
        uploader: authorName,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
        singleChapterId: id,
        related: parseCards(doc).filter((item) => item.id !== id),
      };
      if (authorUrl && CREATOR_RE.test(authorUrl.pathname) && authorName) {
        detailObj.authorSearch = { keyword: authorName };
      }
      return detailObj;
    },

    async comments(value, req = {}) {
      const work = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId != null && String(req.parentId).trim() !== '') {
        return { items: [], page, hasNext: false };
      }
      if (page > 1) return { items: [], page, hasNext: false };

      const url = `${BASE}/view_video.php?viewkey=${work}`;
      const detail = await getPage(this, url);
      const desktop = detail.doc.selectFirst('#cmtContent');
      let area = desktop;
      if (desktop) {
        const countEl = detail.doc.selectFirst('.cmtHeader h2 > span');
        const hasChildElem = Array.isArray(desktop.__raw && desktop.__raw.c) &&
          desktop.__raw.c.some((c) => c && typeof c === 'object' && c.t && c.t !== '#root');
        if (!hasChildElem && !desktop.text() && countEl && countEl.text() === '(0)') {
          return { items: [], page, hasNext: false };
        }
      } else {
        const internal = /\/comment\/show\?id=(\d+)/.exec(detail.html);
        if (!internal) return { items: [], page, hasNext: false };
        const res = this.http.ensureOk(await this.http.get(`${BASE}/comment/show`, {
          params: { id: internal[1], popular: 0, what: 'video', page: 1 },
          headers: { Referer: url },
          timeout: 30000,
        }));
        const cDoc = await Jmlis.html.parse(String(res.body || ''));
        area = cDoc.selectFirst('#commentsWrapper');
      }
      if (!area) return { items: [], page, hasNext: false };

      const entries = collectCommentEntries(area.__raw, Boolean(desktop));
      const items = [];
      const seen = new Set();
      for (let i = 0; i < entries.length; i++) {
        const { row, parent } = entries[i];
        let cid = '';
        if (desktop) {
          const pClass = astAttr(parent, 'class');
          const idMatch = /(?:^|\s)commentTag([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:\s|$)/i.exec(pClass);
          cid = idMatch ? idMatch[1] : '';
        } else {
          cid = astAttr(row, 'data-id');
        }
        if (!cid || seen.has(cid)) continue;

        const msgNode = astFindFirst(row, (n) => astHasClass(n, 'commentMessage'));
        const body = msgNode ? astText(msgNode, true) : '';
        if (!body) continue;

        const authorNode = astFindFirst(row, (n) => astHasClass(n, 'usernameLink'));
        const userLinkNode = astFindFirst(row, (n) => astHasClass(n, 'userLink'));
        const avatarImg = userLinkNode ? astFindFirst(userLinkNode, (n) => n.t === 'img') : null;
        const dateNode = astFindFirst(row, (n) => astHasClass(n, 'date'));
        const likeNode = astFindFirst(row, (n) => astAttr(n, 'class').includes('thumbsUpVote'));
        const likes = likeNode ? (Number(astText(likeNode, false)) || 0) : 0;

        seen.add(cid);
        items.push({
          id: cid,
          author: {
            name: (authorNode ? astText(authorNode, false) : '') || '匿名',
            avatar: avatarImg ? safeHttps(astAttr(avatarImg, 'src'), url) : '',
          },
          body,
          date: dateNode ? astText(dateNode, false) : '',
          likes: Math.max(0, likes),
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        });
      }
      return { items, page, hasNext: false };
    },

    async videos(value) {
      const id = validId(value);
      const referer = `${BASE}/view_video.php?viewkey=${id}`;
      const { html } = await getPage(this, referer);
      const data = parsePlayerData(html);
      const entries = Array.isArray(data && data.mediaDefinitions) ? data.mediaDefinitions : [];
      const videos = [];
      const seen = new Set();
      const endpoint = entries.find((item) => item && item.format === 'mp4' && typeof item.videoUrl === 'string');
      const u = endpoint ? parseSiteUrl(endpoint.videoUrl, BASE) : null;
      if (u && u.pathname === '/video/get_media') {
        const res = await this.http.get(u.href, {
          headers: { Referer: referer },
          timeout: 30000,
        });
        if (res.status < 200 || res.status >= 300) {
          throw Jmlis.error('HTTP', `播放清单请求失败 (HTTP ${res.status})`, { statusCode: res.status });
        }
        let qualities;
        try {
          qualities = JSON.parse(String(res.body || ''));
        } catch (_) {
          throw Jmlis.error('PARSE', '成人视频播放数据解析失败');
        }
        for (const e of Array.isArray(qualities) ? qualities : []) {
          if (!e || typeof e !== 'object') continue;
          const url = safeHttps(e.videoUrl, BASE);
          const quality = Number(e.quality);
          if (!url || !Number.isInteger(quality) || quality < 144 || quality > 4320 || seen.has(quality)) continue;
          seen.add(quality);
          videos.push({
            quality,
            label: `${quality}P`,
            format: 'mp4',
            url,
            headers: { Referer: referer },
          });
        }
      }

      if (!videos.length) {
        const hlsSeen = new Set();
        for (const item of entries) {
          if (!item || item.format !== 'hls' || typeof item.videoUrl !== 'string') continue;
          const url = safeHttps(item.videoUrl, BASE);
          if (!url || hlsSeen.has(url)) continue;
          const qRaw = Array.isArray(item.quality) ? item.quality[0] : item.quality;
          const qNum = Number(qRaw);
          const quality = Number.isInteger(qNum) && qNum >= 144 && qNum <= 4320 ? qNum : 0;
          if (quality && seen.has(quality)) continue;
          hlsSeen.add(url);
          if (quality) seen.add(quality);
          videos.push({
            quality,
            label: quality ? `${quality}P` : '原画',
            format: 'hls',
            url,
            headers: { Referer: referer },
          });
        }
      }

      videos.sort((a, b) => b.quality - a.quality);
      if (!videos.length) throw Jmlis.error('UNSUPPORTED', '此影片没有可用的播放地址');
      const targetQuality = Number((this.settings && this.settings.quality) || 1080) || 1080;
      const best = videos.find((v) => v.quality && v.quality <= targetQuality) || videos[0];
      best.preferred = true;
      return videos;
    },
  });
})();
