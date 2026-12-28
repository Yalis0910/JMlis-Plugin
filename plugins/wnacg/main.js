(() => {
  const ORIGINS = [
    'https://www.wn001.cfd',
    'https://www.wn002.cfd',
    'https://www.wn10.cfd',
    'https://www.wnacg.com',
    'https://www.wnacg.ru',
  ];
  const PUBLISH_PAGES = ['https://wnacg01.link/', 'https://wnacg02.link/'];
  const CATEGORIES = [
    { value: '5', label: '同人志' },
    { value: '1', label: '同人志（汉化）' },
    { value: '12', label: '同人志（日文）' },
    { value: '16', label: '同人志（英文）' },
    { value: '6', label: '单行本' },
    { value: '9', label: '单行本（汉化）' },
    { value: '13', label: '单行本（日文）' },
    { value: '17', label: '单行本（英文）' },
    { value: '7', label: '短篇' },
    { value: '10', label: '短篇（汉化）' },
    { value: '14', label: '短篇（日文）' },
    { value: '18', label: '短篇（英文）' },
    { value: '19', label: '韩漫' },
    { value: '38', label: '韩漫合集' },
    { value: '2', label: 'CG画集' },
    { value: '37', label: 'AI图集' },
    { value: '22', label: '3D漫画' },
    { value: '3', label: 'Cosplay' },
  ];
  const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.value, c.label]));
  const PERIODS = ['day', 'week', 'month', 'year'];
  const SORTS = ['create_time_DESC', 'heat_day_DESC', 'heat_week_DESC', 'heat_month_DESC', 'heat_year_DESC'];

  function idOf(value) {
    const id = String(value || '').trim();
    if (!/^\d{1,9}$/.test(id)) throw Jmlis.error('NOT_FOUND', '内容不存在');
    return id;
  }

  function originOf(value) {
    try {
      const u = new URL(String(value || ''));
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      if (!/^(?:www\.)?(?:wn\d+\.cfd|wnacg\.(?:com|ru))$/.test(u.hostname)) return null;
      if (u.port || u.username || u.password) return null;
      return `https://${u.hostname}`;
    } catch (_) {
      return null;
    }
  }

  function imageUrl(value, origin) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const u = new URL(raw, origin);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      u.protocol = 'https:';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function languageOf(category) {
    if (/漢化|汉化/.test(category)) return 'chinese';
    if (/日語|日文/.test(category)) return 'japanese';
    if (/English|英文/i.test(category)) return 'english';
    return '';
  }

  function pageNumberFromUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, 'https://www.wnacg.com');
      const m = u.pathname.match(/-page-(\d+)/);
      if (m) return Number(m[1]) || 1;
      const p = u.searchParams.get('p') || u.searchParams.get('page');
      return p ? (Number(p) || 1) : 1;
    } catch (_) {
      return 1;
    }
  }

  function pageInfo(doc, origin, page) {
    for (const a of doc.select('.paginator a[href]')) {
      const href = a.attr('href');
      if (!href) continue;
      try {
        const next = new URL(href, origin);
        if (pageNumberFromUrl(next.href) === page + 1 && originOf(next.href)) {
          return { hasNext: true, cursor: next.pathname + next.search };
        }
      } catch (_) {}
    }
    return { hasNext: false, cursor: '' };
  }

  function parseList(doc, origin, page) {
    const seen = new Set();
    const items = [];
    for (const card of doc.select('.gallary_item')) {
      const link = card.selectFirst('.title a[href]');
      if (!link) continue;
      const m = (link.attr('href') || '').match(/\/photos-index-aid-(\d+)\.html/);
      if (!m) continue;
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);

      const img = card.selectFirst('.pic_box img');
      const rawCover = img ? (img.attr('data-original') || img.attr('src')) : '';
      const infoEl = card.selectFirst('.info_col');
      const infoText = infoEl ? infoEl.text() : '';
      const pagesMatch = infoText.match(/(\d+)\s*[張张][圖图]片/);
      const dateMatch = infoText.match(/\d{4}-\d{2}-\d{2}/);
      const picBox = card.selectFirst('.pic_box');
      const cateMatch = picBox ? (picBox.attr('class') || '').match(/\bcate-(\d+)\b/) : null;
      const category = cateMatch ? (CATEGORY_MAP[cateMatch[1]] || '') : '';
      const badgeEl = card.selectFirst('.sr_ctag');

      items.push({
        id,
        title: Jmlis.utils.collapseWhitespace(link.text()),
        cover: imageUrl(rawCover, origin),
        pages: pagesMatch ? Number(pagesMatch[1]) : undefined,
        uploaded: dateMatch ? dateMatch[0] : '',
        category,
        language: languageOf(category),
        badge: badgeEl ? badgeEl.text() : '',
      });
    }
    const pi = pageInfo(doc, origin, page);
    return { items, page, hasNext: pi.hasNext, cursor: pi.cursor || undefined };
  }

  function extractInitData(body) {
    const match = /\bmReader\.initData\(\s*\{/.exec(body);
    if (!match) throw Jmlis.error('PARSE', '站点返回了无效结果');
    const start = body.indexOf('{', match.index);
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = start; i < body.length; i++) {
      const c = body[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    if (end < 0) throw Jmlis.error('PARSE', '站点返回了无效结果');
    const raw = body.slice(start, end)
      .replace(/"(?:[^"\\]|\\.)*"|,\s*(?=[}\]])/g, (tok) => (tok.startsWith('"') ? tok : ''));
    try {
      return JSON.parse(raw);
    } catch (_) {
      throw Jmlis.error('PARSE', '图片清单解析失败');
    }
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'wnacg',
    name: '绅士漫画',
    version: '1.0.0',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'doujin',
    language: 'multi',
    color: '#E86F9C',
    description: '汉化漫画与图集，支持 18 分类、多话合集和自动切换线路',
    homepage: 'https://www.wnacg.com',
    domains: ['wnacg.com', 'wnacg.ru', 'wn001.cfd', 'wn002.cfd', 'wn10.cfd', 'wnacg01.link', 'wnacg02.link'],
    network: {
      mode: 'native',
      vpnHint: false,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      },
    },
    imageHeaders: { Referer: 'https://www.wnacg.com/' },
    linkPatterns: [
      '(?:^|[\\s:：（(【<])https?://(?:www\\.)?(?:wn\\d+\\.cfd|wnacg\\.(?:com|ru))/photos-(?:index|slide|list)-(?:page-\\d+-)?aid-(\\d+)(?:-sid-\\d+)?(?:-page-\\d+)?\\.html(?=$|[\\s）)】>,;，；。?#])',
      '(?:^|[\\s:：（(【<])(?:[Ww][Nn][Aa][Cc][Gg]|[Ww][Nn])\\s*[-_:：#]?\\s*(\\d{1,9})(?!\\d)',
    ],
    idPattern: '^(?:(?:[Ww][Nn][Aa][Cc][Gg]|[Ww][Nn])\\s*)?(\\d{1,9})$',
    defaultFeed: 'ranking',
    feeds: [
      { key: 'latest', label: '最新' },
      {
        key: 'ranking',
        label: '排行榜',
        options: [
          {
            key: 'period',
            label: '周期',
            default: 'week',
            options: [
              { value: 'day', label: '今日' },
              { value: 'week', label: '本周' },
              { value: 'month', label: '本月' },
              { value: 'year', label: '今年' },
            ],
          },
        ],
      },
      {
        key: 'category',
        label: '分类',
        options: [
          { key: 'category', label: '类别', default: '1', options: CATEGORIES },
        ],
      },
    ],
    searchHint: '搜索作品名、作者，或 tag:标签 / WNACG 编号',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'create_time_DESC',
        options: [
          { value: 'create_time_DESC', label: '最新' },
          { value: 'heat_day_DESC', label: '今日热门' },
          { value: 'heat_week_DESC', label: '本周热门' },
          { value: 'heat_month_DESC', label: '本月热门' },
          { value: 'heat_year_DESC', label: '今年' },
        ],
      },
    ],

    async init() {
      const savedOrigin = originOf(await this.store.get('origin'));
      const savedList = await this.store.get('origins');
      const merged = [];
      const seen = new Set();
      for (const candidate of [savedOrigin, ...(Array.isArray(savedList) ? savedList : []), ...ORIGINS]) {
        const norm = originOf(candidate);
        if (norm && !seen.has(norm)) {
          seen.add(norm);
          merged.push(norm);
        }
      }
      this.origins = merged;
      this.pageCache = new Map();
      this.pageRequests = new Map();
    },

    async refreshOrigins() {
      if (this.originRefresh) return this.originRefresh;
      this.originRefresh = (async () => {
        try {
          for (const pub of PUBLISH_PAGES) {
            try {
              const text = await this.http.text(pub, { timeout: 6000 });
              const found = [];
              const re = /(?:https?:\/\/)?(?:www\.)?(?:wn\d+\.cfd|wnacg\.(?:com|ru))\b/g;
              let m;
              while ((m = re.exec(text))) {
                const norm = originOf(m[0].startsWith('http') ? m[0] : `https://${m[0]}`);
                if (norm && !found.includes(norm)) found.push(norm);
              }
              if (found.length > 0) {
                const next = [...new Set([...found, ...(this.origins || ORIGINS)])].slice(0, 10);
                this.origins = next;
                await this.store.set('origins', next);
                return;
              }
            } catch (_) {}
          }
        } finally {
          this.originRefresh = null;
        }
      })();
      return this.originRefresh;
    },

    async request(path, parse) {
      if (!String(path).startsWith('/') || String(path).startsWith('//')) {
        throw Jmlis.error('PARSE', '站点返回了无效结果');
      }
      const tried = new Set();
      let lastError = null;
      for (let round = 0; round < 2; round++) {
        const snapshot = [...(this.origins || ORIGINS)];
        for (const origin of snapshot) {
          if (tried.has(origin)) continue;
          tried.add(origin);
          try {
            const res = await this.http.get(origin + path, {
              timeout: 12000,
              headers: { Referer: origin + '/' },
            });
            this.http.ensureOk(res);
            if (!originOf(res.url || origin)) {
              throw Jmlis.error('PARSE', '镜像跳转异常');
            }
            const value = await parse(String(res.body || ''), origin);
            this.origins = [origin, ...(this.origins || ORIGINS).filter((o) => o !== origin)];
            await this.store.set('origin', origin);
            return value;
          } catch (err) {
            lastError = err;
          }
        }
        if (round === 0) await this.refreshOrigins();
      }
      throw lastError || Jmlis.error('NETWORK', '全部镜像节点不可用');
    },

    async document(path) {
      return this.request(path, async (body, origin) => {
        const doc = await Jmlis.html.parse(body);
        const detailMatch = String(path).match(/^\/photos-index-.*?aid-(\d+)/);
        if (detailMatch) {
          const aid = detailMatch[1];
          const heading = doc.selectFirst('.userwrap h2');
          const labels = doc.select('.uwconn label').map((el) => el.text()).join(' ');
          if (!heading || !new RegExp(`\\bwnacg${aid}(?!\\d)`, 'i').test(labels)) {
            throw Jmlis.error('NOT_FOUND', '内容不存在');
          }
        }
        if (!doc.selectFirst('.gallary_wrap') && !doc.selectFirst('.userwrap') && !doc.selectFirst('.sr_compact')) {
          throw Jmlis.error('PARSE', '站点返回了无效结果');
        }
        return { doc, origin };
      });
    },

    async feed(feedKey, req = {}) {
      const page = Math.max(1, Number(req.page) || 1);
      const options = req.options || {};
      let path;
      if (req.cursor && page > 1) {
        path = String(req.cursor);
      } else if (feedKey === 'ranking') {
        const period = PERIODS.includes(options.period) ? options.period : 'week';
        path = `/albums-favorite_ranking-page-${page}-type-${period}.html`;
      } else if (feedKey === 'category') {
        const cat = CATEGORY_MAP[options.category] ? options.category : '1';
        path = page === 1 ? `/albums-index-cate-${cat}.html` : `/albums-index-page-${page}-cate-${cat}.html`;
      } else {
        path = page === 1 ? '/albums.html' : `/albums-index-page-${page}.html`;
      }
      const { doc, origin } = await this.document(path);
      return parseList(doc, origin, page);
    },

    async search(req = {}) {
      const query = String(req.keyword || '').trim();
      const page = Math.max(1, Number(req.page) || 1);
      if (!query) return this.feed('latest', { page, cursor: req.cursor });
      const sort = SORTS.includes((req.filters || {}).sort) ? req.filters.sort : 'create_time_DESC';
      let path;
      if (req.cursor && page > 1) {
        path = String(req.cursor);
      } else {
        const terms = query.split(/\s+/).filter(Boolean);
        if (terms.length > 1 && terms.every((t) => /^tag:[^\s,"，]+$/iu.test(t))) {
          const tags = terms.map((t) => t.slice(4)).join(',');
          path = `/search/index.php?q=*&f=_all&s=${sort}&syn=yes&tag=${encodeURIComponent(tags)}&p=${page}`;
        } else if (/^tag:/i.test(query)) {
          const tag = query.slice(4).trim().replace(/^"(.*)"$/, '$1');
          if (!tag) return { items: [], page, hasNext: false };
          path = `/albums-index-page-${page}-tag-${encodeURIComponent(tag)}.html`;
        } else {
          path = `/search/?q=${encodeURIComponent(query)}&f=_all&s=${sort}&syn=yes&p=${page}`;
        }
      }
      const { doc, origin } = await this.document(path);
      return parseList(doc, origin, page);
    },

    async detail(value) {
      const id = idOf(value);
      let current = await this.document(`/photos-index-aid-${id}.html?order=asc&mode=list`);
      const { doc, origin } = current;
      const heading = doc.selectFirst('.userwrap h2');
      const labels = doc.select('.uwconn label').map((el) => el.text());
      const categoryLabel = labels.find((l) => l.startsWith('分類：')) || '';
      const category = categoryLabel.replace(/^分類：/, '').trim();
      const joinedLabels = labels.join(' ');
      const pagesMatch = joinedLabels.match(/頁數：(\d+)/);
      const totalChMatch = joinedLabels.match(/章節：(\d+)/);
      const totalChapters = totalChMatch ? Number(totalChMatch[1]) : 0;

      let chapters = null;
      if (doc.selectFirst('#sr_pub')) {
        const collected = new Map();
        const visited = new Set();
        let page = 1;
        while (true) {
          const before = collected.size;
          for (const a of current.doc.select('a[data-chid]')) {
            const chId = idOf(a.attr('data-chid'));
            collected.set(chId, { id: chId, title: a.text() });
          }
          if (collected.size === before) throw Jmlis.error('PARSE', '章节目录解析异常');
          const pi = pageInfo(current.doc, current.origin, page);
          if (!pi.hasNext || !pi.cursor) break;
          if (visited.has(pi.cursor)) throw Jmlis.error('PARSE', '章节翻页循环');
          visited.add(pi.cursor);
          const nextUrl = new URL(pi.cursor, current.origin);
          nextUrl.searchParams.set('order', 'asc');
          nextUrl.searchParams.set('mode', 'list');
          current = await this.document(nextUrl.pathname + nextUrl.search);
          page++;
        }
        chapters = [...collected.values()];
        if (totalChapters > 0 && chapters.length !== totalChapters) {
          throw Jmlis.error('PARSE', '章节数量不一致');
        }
      }

      const tagEls = doc.select('.addtags a.tagshow[href]');
      const tags = tagEls.length
        ? [{
            namespace: 'tag',
            label: '标签',
            tags: tagEls.map((a) => {
              const name = a.text();
              const kw = `tag:${name}`;
              return { name, keyword: kw, searchTerm: /^[^\s,"，]+$/u.test(name) ? kw : undefined };
            }),
          }]
        : [];

      const coverEl = doc.selectFirst('.uwthumb img');
      const descEl = doc.selectFirst('.uwconn p');
      const uploaderEl = doc.selectFirst('.uwuinfo a[href*="albums-user"]');

      return {
        id,
        title: heading ? heading.text() : id,
        url: `${origin}/photos-index-aid-${id}.html`,
        cover: coverEl ? imageUrl(coverEl.attr('src'), origin) : '',
        category,
        language: languageOf(category),
        pages: pagesMatch ? Number(pagesMatch[1]) : undefined,
        chapters,
        singleChapterId: chapters ? null : id,
        authors: [],
        description: descEl ? descEl.text().replace(/^簡介：/, '').trim() : '',
        uploader: uploaderEl ? uploaderEl.text() : '',
        tags,
      };
    },

    async imagePages(value, refresh = false) {
      const id = idOf(value);
      this.pageCache = this.pageCache || new Map();
      this.pageRequests = this.pageRequests || new Map();
      const cached = this.pageCache.get(id);
      if (!refresh && cached && Date.now() - cached.at < 5 * 60 * 1000) {
        return cached.pages;
      }
      if (!refresh && this.pageRequests.has(id)) return this.pageRequests.get(id);
      const task = (async () => {
        const pages = await this.request(`/photos-item-aid-${id}.html`, async (body, origin) => {
          const data = extractInitData(body);
          if (!Array.isArray(data.page_url) || data.page_url.length === 0) {
            throw Jmlis.error('NOT_FOUND', '内容不存在');
          }
          return data.page_url.map((rawUrl, index) => {
            const url = imageUrl(rawUrl, origin);
            if (!url) throw Jmlis.error('PARSE', '无效的图片地址');
            const size = data.page_size && data.page_size[index];
            return {
              url,
              headers: { Referer: origin + '/' },
              width: Number(size && size[0]) || undefined,
              height: Number(size && size[1]) || undefined,
              cacheKey: `wnacg:${id}:${index}`,
            };
          });
        });
        this.pageCache.set(id, { at: Date.now(), pages });
        if (this.pageCache.size > 8) {
          this.pageCache.delete(this.pageCache.keys().next().value);
        }
        return pages;
      })();
      this.pageRequests.set(id, task);
      try {
        return await task;
      } finally {
        this.pageRequests.delete(id);
      }
    },

    async chapter(workId, chapterId) {
      const aid = idOf(chapterId || workId);
      const pages = await this.imagePages(aid, false);
      return {
        pages: pages.map((p, index) => ({
          token: String(index),
          width: p.width,
          height: p.height,
          cacheKey: p.cacheKey,
        })),
      };
    },

    async resolveImage(req = {}) {
      const pageIdx = Number(req.token !== undefined ? req.token : req.index);
      if (!Number.isInteger(pageIdx) || pageIdx < 0) {
        throw Jmlis.error('NOT_FOUND', '内容不存在');
      }
      const pages = await this.imagePages(req.chapterId || req.workId, Number(req.retry) > 0);
      if (pageIdx >= pages.length) throw Jmlis.error('NOT_FOUND', '内容不存在');
      return pages[pageIdx];
    },

    async comments(value, req = {}) {
      const id = idOf(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId) throw Jmlis.error('UNSUPPORTED', '此内容暂不支持评论');
      const sort = req.sort === 'new' ? 'new' : 'hot';
      return this.request(`/?ctl=comment&act=frag&aid=${id}&sort=${sort}&page=${page}`, async (body) => {
        const doc = await Jmlis.html.parse(body);
        const rows = doc.select('.plItem');
        if (!rows.length && !doc.selectFirst('.plEmpty')) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        const items = [];
        for (const row of rows) {
          const cid = row.attr('data-id');
          const textEl = row.selectFirst('.plText');
          if (!/^\d+$/.test(cid) || !textEl) throw Jmlis.error('PARSE', '评论数据无效');
          const nameEl = row.selectFirst('.plName');
          const timeEl = row.selectFirst('.plTime');
          const upEl = row.selectFirst('.plUp i');
          const replyEls = row.select('.plReplies .plRe');
          const replies = replyEls.map((re) => ({
            id: re.attr('data-id') || '',
            author: { name: (re.selectFirst('.plName') || { text: () => '' }).text() },
            body: (re.selectFirst('.plText') || { text: () => '' }).text(),
            date: (re.selectFirst('.plTime') || { text: () => '' }).text(),
            likes: 0,
            replies: [],
          }));
          items.push({
            id: cid,
            author: { name: nameEl ? nameEl.text() : '' },
            body: textEl.text(),
            date: timeEl ? timeEl.text() : '',
            likes: upEl ? (Number(upEl.text()) || 0) : 0,
            replies,
          });
        }
        return { items, hasNext: rows.length === 10 };
      });
    },
  });
})();
