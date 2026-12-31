(() => {
  'use strict';

  const HOME = 'https://www.literotica.com';
  const SEARCH = 'https://search.literotica.com';
  const API = 'https://literotica.com/api/3';
  const ALLOWED_HOSTS = new Set(['www.literotica.com', 'search.literotica.com']);
  const ID_RE = /^[a-z0-9][a-z0-9-]{0,220}$/;
  const SERIES_ID_RE = /^series\/se\/([a-z0-9-]+)$/;
  const SLUG_PATH_RE = /^\/s\/([a-z0-9-]+)$/;
  const CAT_PATH_RE = /^\/c\/([a-z0-9-]+)$/;
  const CAT_KEY_RE = /^[a-z0-9-]{1,80}$/;
  const SKIP_TITLE_RE = /^(?:Page \d+|Next|Previous)$/i;
  const NEXT_LABEL_RE = /next/i;
  const PAGE_SIZE = 35;
  const MAX_SIMILAR = 50;
  const MAX_SIMILAR_BYTES = 1024 * 1024;
  const MAX_CHAPTER_PAGES = 100;

  const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    hellip: '…',
    mdash: '—',
    ndash: '–',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    copy: '©',
    reg: '®',
    middot: '·',
    trade: '™',
    bull: '•',
  };

  const categoryIdCache = Jmlis.utils.lruMap(128);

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
      !ALLOWED_HOSTS.has(u.hostname) ||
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

  function safeCommentUrl(rawUrl, base) {
    if (!rawUrl) return '';
    const u = Jmlis.url.parse(rawUrl, base);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return '';
    if (u.username || u.password) return '';
    return u.href;
  }

  function decodeEntities(str) {
    return String(str == null ? '' : str).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith('#x')) {
        const cp = parseInt(lower.slice(2), 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      if (lower.startsWith('#')) {
        const cp = parseInt(lower.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
    });
  }

  function htmlToCommentText(rawHtml) {
    let s = String(rawHtml || '');
    s = s
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
    const lines = s
      .split(/\r?\n/)
      .map((line) => Jmlis.utils.collapseWhitespace(line));
    const out = [];
    for (const line of lines) {
      if (line) {
        out.push(line);
      } else if (out.length && out[out.length - 1] !== '') {
        out.push('');
      }
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n').trim();
  }

  async function fetchDocWithHtml(ctx, url) {
    safe(url);
    const res = await ctx.http.get(url);
    ctx.http.ensureOk(res);
    safe(res.url || url);
    const html = String(res.body || '');
    const doc = await Jmlis.html.parse(html);
    return { doc, html };
  }

  async function fetchDoc(ctx, url) {
    return (await fetchDocWithHtml(ctx, url)).doc;
  }

  function extractRowMeta(doc) {
    const metaMap = new Map();
    const candidates = doc.select('[typeof="CreativeWork"], article, li, [class*="_item_"]');
    for (const row of candidates) {
      const slugs = new Set();
      for (const a of row.select('a[href]')) {
        const u = safeOrNull(a.attr('href'), HOME);
        if (!u) continue;
        const m = u.pathname.match(SLUG_PATH_RE);
        if (m) slugs.add(m[1]);
      }
      if (slugs.size !== 1) continue;
      const slug = [...slugs][0];
      const existing = metaMap.get(slug);

      const authorNode = row.selectFirst('[property~="author"], a[href*="/authors/"]');
      let author = '';
      if (authorNode) {
        const metaName = authorNode.selectFirst('meta[property="name"]');
        author = (metaName ? metaName.attr('content') : '') || authorNode.text().replace(/^by\s+/i, '');
      }
      const catNode = row.selectFirst('a[href*="/c/"] span, a[href*="/c/"]');
      const category = catNode ? catNode.text() : '';
      const headlineNode = row.selectFirst('[property="headline"]');
      const subtitle = headlineNode ? headlineNode.text() : '';
      const dateNode = row.selectFirst('[property="datePublished"]');
      const uploaded = dateNode ? dateNode.attr('content') : '';

      if (!existing) {
        metaMap.set(slug, {
          subtitle,
          authors: author ? [author] : [],
          category,
          uploaded,
        });
      } else {
        if (!existing.subtitle && subtitle) existing.subtitle = subtitle;
        if (!existing.authors.length && author) existing.authors = [author];
        if (!existing.category && category) existing.category = category;
        if (!existing.uploaded && uploaded) existing.uploaded = uploaded;
      }
    }
    return metaMap;
  }

  function entries(doc) {
    const metaMap = extractRowMeta(doc);
    const out = [];
    const seen = new Set();
    for (const a of doc.select('a[href]')) {
      const u = safeOrNull(a.attr('href'), HOME);
      if (!u) continue;
      const m = u.pathname.match(SLUG_PATH_RE);
      if (!m || seen.has(m[1])) continue;
      const slug = m[1];
      const meta = metaMap.get(slug);
      const title = a.text();
      if (!title || SKIP_TITLE_RE.test(title)) continue;
      seen.add(slug);
      const category = meta ? meta.category : '';
      out.push({
        id: slug,
        title,
        subtitle: meta ? meta.subtitle : '',
        authors: meta ? meta.authors : [],
        category,
        tags: category ? [category] : [],
        uploaded: meta ? meta.uploaded : '',
        cover: '',
        language: 'en',
        mediaType: 'novel',
      });
    }
    return out;
  }

  async function fetchSimilar(ctx, id) {
    const res = await ctx.http.get(`${API}/stories/${encodeURIComponent(id)}/similar`);
    ctx.http.ensureOk(res);
    const body = String(res.body || '');
    if (body.length > MAX_SIMILAR_BYTES) {
      throw Jmlis.error('PARSE', '站点返回了无效结果');
    }
    let data;
    try {
      data = JSON.parse(body);
    } catch (_) {
      throw Jmlis.error('PARSE', '站点返回了无效结果');
    }
    if (!Array.isArray(data)) {
      throw Jmlis.error('PARSE', '站点返回了无效结果');
    }
    const out = [];
    const seen = new Set([id]);
    for (const x of data.slice(0, MAX_SIMILAR)) {
      const slug = x ? String(x.url || '') : '';
      if (
        !x ||
        !ID_RE.test(slug) ||
        !x.title ||
        seen.has(slug)
      ) {
        continue;
      }
      seen.add(slug);
      const tags = (Array.isArray(x.tags) ? x.tags : [])
        .filter((tag) => tag && typeof tag.tag === 'string' && !tag.is_banned)
        .map((tag) => tag.tag);
      out.push({
        id: slug,
        title: String(x.title),
        cover: '',
        language: 'en',
        mediaType: 'novel',
        authors: x.authorname ? [String(x.authorname)] : [],
        subtitle: String(x.description || ''),
        category: '',
        tags,
        uploaded: typeof x.date_approve === 'string' ? x.date_approve : '',
      });
    }
    return out;
  }

  async function fetchList(ctx, req, rawUrl, isSearch) {
    const base = safe(rawUrl);
    const page = Math.max(1, Number(req && req.page) || 1);
    let targetUrl = base.href;
    if (req && req.cursor) {
      const c = safe(req.cursor);
      if (c.hostname !== base.hostname || c.pathname !== base.pathname) {
        throw Jmlis.error('CONFIG', '分页链接无效');
      }
      targetUrl = c.href;
    }

    let doc;
    let html = '';
    let items = [];
    const maxAttempts = isSearch ? 3 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const fetched = await fetchDocWithHtml(ctx, targetUrl);
      doc = fetched.doc;
      html = fetched.html;
      items = entries(doc);
      if (!isSearch || items.length) break;
      const stateIdx = html.indexOf('"search":{');
      if (stateIdx < 0) {
        if (attempt >= 1) break;
        continue;
      }
      const slice = html.slice(stateIdx, stateIdx + 4096);
      // 站点偶尔返回未执行查询的空初始状态；不能直接当作真实无结果。
      if (/"query"\s*:\s*""/.test(slice)) continue;
      if (/"(?:total|total_count|submissions_count|count|hits)"\s*:\s*0\b/.test(slice)) break;
    }

    const nextLink = doc.select('a[href]').find((a) => {
      const href = a.attr('href');
      if (!href || !/page=/.test(href)) return false;
      const label = a.attr('aria-label') || a.attr('title') || a.text();
      return NEXT_LABEL_RE.test(label);
    });
    const nextUrl = nextLink ? safeOrNull(nextLink.attr('href'), targetUrl) : null;

    return {
      items,
      page,
      hasNext: Boolean(nextUrl),
      cursor: nextUrl ? nextUrl.href : null,
    };
  }

  async function fetchCategoryList(ctx, req, category, language) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    let categoryId;
    if (category) {
      categoryId = categoryIdCache.get(category);
      if (!categoryId) {
        const html = await ctx.http.text(`${HOME}/c/${category}`);
        const found = new Set();
        const re = /categoryid=(\d+)/g;
        let match;
        while ((match = re.exec(html)) !== null) {
          found.add(Number(match[1]));
        }
        const ids = [...found];
        if (ids.length === 1 && ids[0] >= 1) {
          categoryId = ids[0];
          categoryIdCache.set(category, categoryId);
        }
      }
    }

    const paramsPayload = {
      page,
      pageSize: PAGE_SIZE,
    };
    const langNum = Number(language);
    if (language && Number.isSafeInteger(langNum) && langNum > 0) {
      paramsPayload.language = langNum;
    }
    if (categoryId) paramsPayload.category = categoryId;

    const data = await ctx.http.json(`${API}/stories/new`, {
      params: { params: JSON.stringify(paramsPayload) },
    });
    if (
      !data ||
      !Array.isArray(data.submissions) ||
      !data.meta ||
      !Number.isSafeInteger(data.meta.submissions_count)
    ) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }

    const items = [];
    for (const x of data.submissions) {
      if (!x || !x.url) continue;
      let slug;
      try { slug = idValue(x.url); } catch (_) { continue; }
      const catInfo = x.category_info && typeof x.category_info === 'object' ? x.category_info : null;
      const catUrl = catInfo && catInfo.pageUrl ? String(catInfo.pageUrl) : '';
      items.push({
        id: slug,
        title: String(x.title || ''),
        subtitle: String(x.description || ''),
        cover: '',
        mediaType: 'novel',
        language: 'en',
        authors: x.authorname ? [String(x.authorname)] : [],
        uploaded: String(x.date_approve || ''),
        category: catUrl,
        tags: catUrl ? [catUrl] : [],
      });
    }

    const total = data.meta.submissions_count;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    return {
      items,
      page,
      totalPages,
      hasNext: page < totalPages,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'literotica',
    name: 'Literotica',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'en',
    color: '#AE3942',
    description: '英文小说与系列故事，支持排行、分类、搜索、评论、相关推荐与完整正文分页',
    homepage: `${HOME}/stories`,
    domains: ['www.literotica.com', 'search.literotica.com', 'literotica.com'],
    network: { mode: 'browser', vpnHint: true },
    browseLayout: 'list',
    linkPatterns: [
      'literotica\\.com/s/([a-z0-9-]+)',
      'literotica\\.com/(series/se/[a-z0-9-]+)',
    ],
    idPattern: '^(?:[a-z0-9][a-z0-9-]+|series/se/[a-z0-9-]+)$',
    defaultFeed: 'rank',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    feeds: [
      { key: 'rank', label: '排行', layout: 'list', pagination: 'paged' },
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
            key: 'language',
            label: '语言',
            default: '',
            options: [
              { value: '', label: '全部' },
              { value: '1', label: 'English' },
            ],
          },
        ],
      },
    ],
    searchHint: '搜索英文小说或作者',

    async filterOptions(req = {}) {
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
        const language = String((req.options && req.options.language) || '').trim();
        if (category && !CAT_KEY_RE.test(category)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        return fetchCategoryList(this, req, category, language);
      }
      if (key !== 'rank') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      return fetchList(this, req, `${HOME}/top/stories`, false);
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      const page = Math.max(1, Number(req.page) || 1);
      if (!keyword) {
        return { items: [], page, hasNext: false, cursor: null };
      }
      return fetchList(this, req, `${SEARCH}/?query=${encodeURIComponent(keyword)}`, true);
    },

    async detail(value) {
      const rawValue = String(value == null ? '' : value).trim();
      const seriesMatch = SERIES_ID_RE.exec(rawValue);
      if (seriesMatch) {
        const seriesUrl = `${HOME}/series/se/${seriesMatch[1]}`;
        const doc = await fetchDoc(this, seriesUrl);
        const h1 = doc.selectFirst('h1');
        const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
        if (!title) throw Jmlis.error('NOT_FOUND', '系列不存在');
        const authorEl = doc.selectFirst('a[rel="author"], a[href*="/authors/"]');
        const author = authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '';
        const descEl = doc.selectFirst('meta[name="description"]');
        const chapters = [];
        const seenSlugs = new Set();
        for (const a of doc.select('a[href]')) {
          const u = safeOrNull(a.attr('href'), seriesUrl);
          if (!u) continue;
          const m = u.pathname.match(SLUG_PATH_RE);
          if (!m || seenSlugs.has(m[1])) continue;
          const chTitle = Jmlis.utils.collapseWhitespace(a.text());
          if (!chTitle || SKIP_TITLE_RE.test(chTitle)) continue;
          seenSlugs.add(m[1]);
          chapters.push({ id: m[1], title: chTitle, mediaType: 'novel' });
        }
        return {
          id: rawValue,
          title,
          cover: '',
          url: seriesUrl,
          mediaType: 'novel',
          language: 'en',
          chapters: chapters.length ? chapters : null,
          singleChapterId: null,
          authors: author ? [author] : [],
          authorSearch: author ? { keyword: author } : null,
          description: descEl ? decodeEntities(descEl.attr('content') || '') : '',
          tags: [],
        };
      }

      const id = idValue(rawValue);
      const url = `${HOME}/s/${id}`;
      const { doc, html } = await fetchDocWithHtml(this, url);
      const h1 = doc.selectFirst('h1');
      const title = h1 ? h1.text() : '';
      if (!title) {
        throw Jmlis.error('NOT_FOUND', '小说不存在');
      }
      const authorEl = doc.selectFirst('a[rel="author"], a[href*="/authors/"]');
      const author = authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '';
      const descEl = doc.selectFirst('meta[name="description"]');

      const catSet = new Set();
      for (const a of doc.select('a[href*="/c/"]')) {
        const u = safeOrNull(a.attr('href'), url);
        if (!u || !CAT_PATH_RE.test(u.pathname)) continue;
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (name) catSet.add(name);
      }
      const categories = [...catSet];

      const tagSet = new Set();
      for (const a of doc.select('a[href*="/tags/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (name) tagSet.add(name);
      }
      const tagNames = [...tagSet];
      const tagGroups = [];
      if (categories.length) {
        tagGroups.push({
          namespace: 'category',
          label: '分类',
          tags: categories.map((name) => ({ name, keyword: name })),
        });
      }
      if (tagNames.length) {
        tagGroups.push({
          namespace: 'tag',
          label: '标签',
          tags: tagNames.map((name) => ({ name, keyword: name })),
        });
      }

      const stats = {};
      const viewsMatch = /"(?:views|view_count|reads)"\s*:\s*(\d+)/.exec(html);
      if (viewsMatch) {
        const v = Number(viewsMatch[1]);
        if (Number.isFinite(v) && v >= 0) stats.views = v;
      }
      const commentsMatch = /"(?:comment_count|comments_count)"\s*:\s*(\d+)/.exec(html);
      if (commentsMatch) {
        const c = Number(commentsMatch[1]);
        if (Number.isFinite(c) && c >= 0) stats.comments = c;
      }
      const ratingMatch = /"(?:rate_all|rating)"\s*:\s*([0-9.]+)/.exec(html);
      const likes = ratingMatch ? String(ratingMatch[1]) : undefined;

      let seriesTitle = '';
      const seriesItems = [];
      const seriesLink = doc.selectFirst('a[href*="/series/se/"]');
      if (seriesLink) {
        const su = safeOrNull(seriesLink.attr('href'), url);
        const sm = su ? SERIES_ID_RE.exec(su.pathname.slice(1)) : null;
        if (sm) {
          seriesTitle = Jmlis.utils.collapseWhitespace(seriesLink.text()) || 'Series';
          seriesItems.push({
            id: `series/se/${sm[1]}`,
            title: seriesTitle,
            cover: '',
            mediaType: 'novel',
            language: 'en',
          });
        }
      }

      const out = {
        id,
        title,
        cover: '',
        url,
        mediaType: 'novel',
        language: 'en',
        category: categories[0] || '',
        chapters: null,
        singleChapterId: id,
        authors: author ? [author] : [],
        authorSearch: author ? { keyword: author } : null,
        description: descEl ? decodeEntities(descEl.attr('content') || '') : '',
        tags: tagGroups,
      };
      if (Object.keys(stats).length > 0) out.stats = stats;
      if (likes) out.likes = likes;
      if (seriesTitle && seriesItems.length) {
        out.seriesTitle = seriesTitle;
        out.series = seriesItems;
      }
      return out;
    },

    async textChapter(value, chapterId) {
      const rawValue = String(value == null ? '' : value).trim();
      const cid = chapterId === undefined || chapterId === null ? '' : String(chapterId).trim();
      let id;
      if (SERIES_ID_RE.test(rawValue)) {
        if (!cid || cid === '_') throw Jmlis.error('CONFIG', '请选择章节');
        id = idValue(cid);
      } else {
        id = idValue(rawValue);
        if (cid && cid !== '_' && idValue(cid) !== id) {
          throw Jmlis.error('NOT_FOUND', '章节编号无效');
        }
      }
      const baseUrl = `${HOME}/s/${id}`;
      const paragraphs = [];
      let pageUrl = baseUrl;
      let docTitle = '';
      const seen = new Set();

      while (pageUrl) {
        if (seen.has(pageUrl) || seen.size >= MAX_CHAPTER_PAGES) {
          throw Jmlis.error('PARSE', '小说正文分页无效');
        }
        seen.add(pageUrl);
        const doc = await fetchDoc(this, pageUrl);
        if (!docTitle) {
          const h1 = doc.selectFirst('h1');
          docTitle = h1 ? h1.text() : id;
        }
        const bodyEl = doc.selectFirst('[class*="_article__content_"]');
        const part = bodyEl ? Jmlis.html.paragraphs(bodyEl) : [];
        if (!part.length) {
          throw Jmlis.error('PARSE', '小说正文为空或受限');
        }
        paragraphs.push(...part);

        const parsedCur = Jmlis.url.parse(pageUrl);
        const current = Number((parsedCur && parsedCur.searchParams.get('page')) || 1);
        let nextHref = null;
        for (const a of doc.select('nav[aria-label="Pagination"] a[href]')) {
          const u = safeOrNull(a.attr('href'), baseUrl);
          if (!u) continue;
          const p = Number(u.searchParams.get('page') || 1);
          if (u.pathname === `/s/${id}` && p === current + 1) {
            nextHref = u.href;
            break;
          }
        }
        pageUrl = nextHref;
      }

      return { title: docTitle || id, paragraphs };
    },

    async comments(value, req = {}) {
      const id = idValue(value);
      const page = Math.max(1, Number(req.page) || 1);
      if (req.parentId || page > 1) {
        return { items: [], page, hasNext: false };
      }
      const url = `${HOME}/s/${id}/comments`;
      const doc = await fetchDoc(this, url);
      const rows = doc.select('[class*="comments__item_"]');
      if (!doc.selectFirst('[class*="comments__container_"]') && !rows.length) {
        return { items: [], page, hasNext: false };
      }
      const items = [];
      for (const row of rows) {
        const anchor = row.selectFirst('[data-comment-id]');
        const cid = anchor ? anchor.attr('data-comment-id').trim() : '';
        const content = row.selectFirst('[class*="comments__content_"]');
        if (!cid || !content) continue;
        const body = htmlToCommentText(content.innerHtml());
        if (!body) continue;
        const authorEl = row.selectFirst('[class*="comments__title_"]');
        const imgEl = row.selectFirst('img');
        const timeEl = row.selectFirst('[class*="comments__time_"]');
        const avatar = imgEl ? safeCommentUrl(imgEl.attr('src'), url) : '';
        const authorObj = {
          name: authorEl ? authorEl.text() : '',
        };
        if (avatar) authorObj.avatar = avatar;
        items.push({
          id: cid,
          author: authorObj,
          body,
          date: timeEl ? timeEl.text() : '',
          likes: 0,
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        });
      }
      return { items, page, hasNext: false };
    },

    async related(value, req = {}) {
      const id = idValue(value);
      const page = Number((req && req.page) || 1);
      if (!Number.isSafeInteger(page) || page < 1) {
        throw Jmlis.error('CONFIG', '站点返回了无效结果');
      }
      return {
        items: page === 1 ? await fetchSimilar(this, id) : [],
        page,
        hasNext: false,
      };
    },
  });
})();
