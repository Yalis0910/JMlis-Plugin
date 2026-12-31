(() => {
  'use strict';

  const HOME = 'https://www.lushstories.com';
  const ID_RE = /^[a-z0-9-]+\/[a-z0-9-]{1,240}$/;
  const STORY_PATH_RE = /^\/stories\/([^/]+\/[^/]+)$/;
  const CAT_PATH_RE = /^\/stories\/([a-z0-9-]+)$/;
  const CAT_KEY_RE = /^[a-z0-9-]{1,80}$/;
  const SORT_KEY_RE = /^[a-z0-9_-]{1,40}$/i;
  const NEXT_RE = /^(?:Next|Next Page|>|›|»)(?:\s*[>›»])?$/i;
  const PLACEHOLDER_RE = /^(?:Lorem ipsum|Sed ut perspiciatis)\b/i;

  function idValue(id) {
    const s = String(id == null ? '' : id).trim();
    if (!ID_RE.test(s)) {
      throw Jmlis.error('NOT_FOUND', '作品编号无效');
    }
    return s;
  }

  function safe(rawUrl, base) {
    const u = Jmlis.url.parse(rawUrl, base);
    if (
      !u ||
      u.protocol !== 'https:' ||
      u.hostname !== 'www.lushstories.com' ||
      u.username ||
      u.password ||
      (u.port && u.port !== '443')
    ) {
      throw Jmlis.error('CONFIG', '站点链接无效');
    }
    return u;
  }

  function safeOrNull(rawUrl, base) {
    try {
      return safe(rawUrl, base);
    } catch (_) {
      return null;
    }
  }

  function hasClass(el, className) {
    if (!el) return false;
    const cls = ` ${String(el.attr('class') || '').replace(/\s+/g, ' ').trim()} `;
    return cls.includes(` ${className} `);
  }

  async function fetchDoc(ctx, url) {
    safe(url);
    const res = await ctx.http.get(url);
    ctx.http.ensureOk(res);
    safe(res.url || url);
    return await Jmlis.html.parse(res.body);
  }

  function entries(doc) {
    const out = [];
    const seen = new Set();
    const skippedArticles = new Set();
    for (const art of doc.select('.relative > article')) {
      if (art.__raw) skippedArticles.add(art.__raw);
    }

    for (const row of doc.select('article')) {
      if (row.__raw && skippedArticles.has(row.__raw)) continue;
      for (const a of row.select('a[href]')) {
        const heading = a.selectFirst('h2, h3');
        const titleEl = heading || (hasClass(a, 'font-bold') ? a : null);
        const title = titleEl ? titleEl.text() : '';
        if (!title) continue;

        const u = safeOrNull(a.attr('href'), HOME);
        if (!u) continue;
        const m = u.pathname.match(STORY_PATH_RE);
        if (!m) continue;
        const id = m[1];
        const section = id.split('/')[0];
        if (seen.has(id)) continue;
        seen.add(id);

        const authorNode = row.selectFirst(
          'header a[href^="/profile/"], header a[href*="/profiles/view/"], a[href*="/profiles/view/"], a[href^="/profile/"]',
        );
        const author = authorNode
          ? (authorNode.attr('aria-label') || authorNode.text()).trim()
          : '';
        const categoryNode = row
          .select('footer a[href]')
          .find((n) => n.attr('href') === `/stories/${section}`);
        const category = categoryNode ? categoryNode.text() : '';

        const emEl = a.selectFirst('em');
        const pEl = a.selectFirst('p');
        const summary = [emEl ? emEl.text() : '', pEl ? pEl.text() : ''].find(
          (text) => text && !PLACEHOLDER_RE.test(text),
        ) || '';

        const tags = row
          .select('footer a[href*="?tag="]')
          .map((n) => n.text())
          .filter(Boolean);
        const timeEl = row.selectFirst('time');
        const uploaded = timeEl ? (timeEl.attr('datetime') || timeEl.attr('title') || '') : '';

        out.push({
          id,
          title,
          subtitle: summary,
          authors: author ? [author] : [],
          category,
          tags,
          uploaded,
          cover: '',
          language: 'en',
          mediaType: 'novel',
        });
      }
    }
    return out;
  }

  async function fetchList(ctx, req, path, params) {
    const page = Math.max(1, Number(req && req.page) || 1);
    const u = safe(path, HOME);
    if (params && typeof params === 'object') {
      for (const [k, v] of Object.entries(params)) {
        u.searchParams.set(k, v);
      }
    }
    let targetUrl = u.href;
    if (req && req.cursor) {
      targetUrl = safe(req.cursor).href;
    }

    const doc = await fetchDoc(ctx, targetUrl);
    const nextLink = doc.select('a[href]').find((a) => {
      if (a.attr('aria-disabled') === 'true') return false;
      const href = String(a.attr('href') || '');
      if (!/page=/i.test(href) && !/\/page\/\d+/i.test(href)) return false;
      const rel = String(a.attr('rel') || '').toLowerCase();
      const text = Jmlis.utils.collapseWhitespace(a.text());
      return rel.split(/\s+/).includes('next') || NEXT_RE.test(text);
    });
    const nextUrl = nextLink ? safe(nextLink.attr('href'), targetUrl).href : null;

    return {
      items: entries(doc),
      page,
      hasNext: Boolean(nextUrl),
      cursor: nextUrl,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'lushstories',
    name: 'Lush Stories',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'en',
    color: '#963643',
    description: '英文小说社区，支持推荐、最新、分类、搜索与正文阅读',
    homepage: HOME,
    domains: ['www.lushstories.com'],
    network: { mode: 'native', vpnHint: true },
    browseLayout: 'list',
    linkPatterns: ['lushstories\\.com/stories/([^/?#]+/[^/?#]+)'],
    idPattern: '^[a-z0-9-]+/[a-z0-9-]+$',
    defaultFeed: 'recommend',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'list', pagination: 'paged' },
      { key: 'latest', label: '最新', layout: 'list', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'list',
        pagination: 'paged',
        options: [
          {
            key: 'category',
            label: '分类',
            default: '',
            dynamic: true,
            options: [{ value: '', label: '全部' }],
          },
          {
            key: 'sort',
            label: '排序',
            default: '',
            dynamic: true,
            options: [{ value: '', label: '默认' }],
          },
        ],
      },
    ],
    searchHint: '搜索英文小说或关键词',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'relevance',
        dynamic: true,
        options: [{ value: 'relevance', label: '相关度' }],
      },
    ],

    async filterOptions(req = {}) {
      if (req.filter === 'sort' && ((req.scope === 'feed' && req.feed === 'categories') || req.scope === 'search')) {
        const isSearch = req.scope === 'search';
        const options = isSearch
          ? [{ value: 'relevance', label: '相关度' }]
          : [{ value: '', label: '默认' }];
        const seen = new Set(options.map((o) => o.value));
        try {
          const doc = await fetchDoc(this, `${HOME}/stories`);
          for (const opt of doc.select('select[name="sort"] option')) {
            const val = String(opt.attr('value') || '').trim();
            const label = Jmlis.utils.collapseWhitespace(opt.text());
            if (!val || !label || !SORT_KEY_RE.test(val) || seen.has(val)) continue;
            seen.add(val);
            options.push({ value: val, label });
          }
          for (const a of doc.select('a[href*="sort="]')) {
            const u = safeOrNull(a.attr('href'), HOME);
            if (!u || !u.searchParams) continue;
            const val = String(u.searchParams.get('sort') || '').trim();
            const label = Jmlis.utils.collapseWhitespace(a.text());
            if (!val || !label || !SORT_KEY_RE.test(val) || seen.has(val)) continue;
            seen.add(val);
            options.push({ value: val, label });
          }
        } catch (_) {}
        return options;
      }
      if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') {
        return [];
      }
      const doc = await fetchDoc(this, `${HOME}/stories`);
      const options = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const a of doc.select('a[href]')) {
        const u = safeOrNull(a.attr('href'), HOME);
        if (!u) continue;
        const m = CAT_PATH_RE.exec(u.pathname);
        const label = a.text();
        if (!m || !label || seen.has(m[1])) continue;
        seen.add(m[1]);
        options.push({ value: m[1], label });
      }
      if (!seen.size) {
        throw Jmlis.error('PARSE', '未找到分类');
      }
      return options;
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '').trim();
        const sort = String((req.options && req.options.sort) || '').trim();
        if (category && !CAT_KEY_RE.test(category)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        if (sort && !SORT_KEY_RE.test(sort)) {
          throw Jmlis.error('CONFIG', '排序无效');
        }
        const params = sort ? { sort } : undefined;
        return fetchList(this, req, category ? `/stories/${category}` : '/stories', params);
      }
      if (key !== 'recommend' && key !== 'latest') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      return fetchList(this, req, key === 'recommend' ? '/stories/recommended' : '/stories');
    },

    async search(req = {}) {
      const filters = (req && (req.filters || req.options)) || {};
      const sort = String(filters.sort || 'relevance').trim();
      if (sort && !SORT_KEY_RE.test(sort)) {
        throw Jmlis.error('CONFIG', '排序无效');
      }
      const params = { keywords: String(req.keyword || '') };
      if (sort) params.sort = sort;
      return fetchList(this, req, '/stories', params);
    },

    async detail(value) {
      const id = idValue(value);
      const section = id.split('/')[0];
      const url = `${HOME}/stories/${id}`;
      const doc = await fetchDoc(this, url);
      const h1 = doc.selectFirst('h1');
      const title = h1 ? h1.text() : '';
      if (!title) {
        throw Jmlis.error('NOT_FOUND', '小说不存在');
      }
      const authorEl = doc.selectFirst(
        'header a[href^="/profile/"], header a[href*="/profiles/view/"], a[href*="/profiles/view/"], a[href^="/profile/"]',
      );
      const author = authorEl
        ? Jmlis.utils.collapseWhitespace(authorEl.attr('aria-label') || authorEl.text())
        : '';
      const descEl = doc.selectFirst('meta[name="description"]');
      const categoryEl = doc
        .select('a[href]')
        .find((n) => n.attr('href') === `/stories/${section}`);
      const category = categoryEl ? Jmlis.utils.collapseWhitespace(categoryEl.text()) : '';
      const tags = [];
      const tagSeen = new Set();
      for (const n of doc.select('a[href*="?tag="]')) {
        const name = Jmlis.utils.collapseWhitespace(n.text());
        if (!name || tagSeen.has(name.toLowerCase())) continue;
        tagSeen.add(name.toLowerCase());
        tags.push(name);
      }
      const timeEl = doc.selectFirst('time');
      const uploaded = timeEl ? (timeEl.attr('datetime') || timeEl.attr('title') || '') : '';
      const out = {
        id,
        title,
        cover: '',
        url,
        language: 'en',
        mediaType: 'novel',
        authors: author ? [author] : [],
        category,
        uploaded,
        chapters: null,
        singleChapterId: id,
        description: descEl ? descEl.attr('content') : '',
        tags,
      };
      if (author) {
        out.authorSearch = { keyword: author };
      }
      return out;
    },

    async textChapter(value, chapterId) {
      const id = idValue(value);
      const cid = chapterId === undefined || chapterId === null ? '' : String(chapterId).trim();
      if (cid && cid !== '_' && idValue(cid) !== id) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }
      const doc = await fetchDoc(this, `${HOME}/stories/${id}`);
      const paragraphs = Jmlis.html.paragraphs(doc, '#story-body');
      if (!paragraphs.length) {
        throw Jmlis.error('PARSE', '小说正文为空或受限');
      }
      const h1 = doc.selectFirst('h1');
      return {
        title: h1 ? h1.text() : id,
        paragraphs,
      };
    },
  });
})();
