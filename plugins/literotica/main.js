(() => {
  'use strict';

  const HOME = 'https://www.literotica.com';
  const SEARCH = 'https://search.literotica.com';
  const API = 'https://literotica.com/api/3';
  const ALLOWED_HOSTS = new Set(['www.literotica.com', 'search.literotica.com']);
  const ID_RE = /^[a-z0-9][a-z0-9-]{0,220}$/;
  const SLUG_PATH_RE = /^\/s\/([a-z0-9-]+)$/;
  const CAT_PATH_RE = /^\/c\/([a-z0-9-]+)$/;
  const CAT_KEY_RE = /^[a-z0-9-]{1,80}$/;
  const EXCLUDED_CAT_RE = /audio|poetry|non-english|adult-how-to|reviews-and-essays/;
  const EXCLUDED_ROW_RE = /Non-English|Audio|How To|Reviews & Essays/;
  const SKIP_TITLE_RE = /^(?:Page \d+|Next|Previous)$/i;
  const NEXT_LABEL_RE = /next/i;
  const PAGE_SIZE = 35;
  const MAX_SIMILAR = 50;
  const MAX_SIMILAR_BYTES = 1024 * 1024;
  const MAX_CHAPTER_PAGES = 100;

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
    return String(str || '')
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);/g, (_, dec) => {
        const cp = parseInt(dec, 10);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
      })
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');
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

  async function fetchDoc(ctx, url) {
    safe(url);
    const res = await ctx.http.get(url);
    ctx.http.ensureOk(res);
    safe(res.url || url);
    return await Jmlis.html.parse(res.body);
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
      if (existing && existing.skip) continue;

      const rowText = row.text();
      if (EXCLUDED_ROW_RE.test(rowText)) {
        metaMap.set(slug, { skip: true });
        continue;
      }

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
          skip: false,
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
      if (meta && meta.skip) continue;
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
        mediaKind: 'novel',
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
        x.type !== 'story' ||
        x.language !== 1 ||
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
        mediaKind: 'novel',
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
    let items = [];
    const maxAttempts = isSearch ? 3 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      doc = await fetchDoc(ctx, targetUrl);
      items = entries(doc);
      if (!isSearch || items.length) break;
      const rawScriptText = (node) => {
        const out = [];
        const walk = (raw) => {
          if (!raw) return;
          if (typeof raw === 'string') {
            out.push(raw);
            return;
          }
          if (Array.isArray(raw.c)) {
            for (let i = 0; i < raw.c.length; i++) walk(raw.c[i]);
          }
        };
        walk(node && node.__raw);
        return out.join('');
      };
      const state = doc
        .select('script')
        .map(rawScriptText)
        .find((txt) => txt.includes('"search":{'));
      if (!state) {
        if (attempt >= 1) break;
        continue;
      }
      const slice = state.slice(state.indexOf('"search":{'));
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

  async function fetchCategoryList(ctx, req, category) {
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
        if (ids.length !== 1 || ids[0] < 1) {
          throw Jmlis.error('PARSE', '分类列表解析失败');
        }
        categoryId = ids[0];
        categoryIdCache.set(category, categoryId);
      }
    }

    const paramsPayload = {
      page,
      pageSize: PAGE_SIZE,
      language: 1,
    };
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

    const items = data.submissions
      .filter((x) => x && x.type === 'story' && x.language === 1)
      .map((x) => {
        const catInfo = x.category_info && typeof x.category_info === 'object' ? x.category_info : null;
        if (categoryId && (x.category !== categoryId || !catInfo || catInfo.pageUrl !== category)) {
          throw Jmlis.error('PARSE', '分类列表解析失败');
        }
        const catUrl = catInfo && catInfo.pageUrl ? String(catInfo.pageUrl) : '';
        return {
          id: idValue(x.url),
          title: String(x.title || ''),
          subtitle: String(x.description || ''),
          cover: '',
          mediaKind: 'novel',
          language: 'en',
          authors: x.authorname ? [String(x.authorname)] : [],
          uploaded: String(x.date_approve || ''),
          category: catUrl,
          tags: catUrl ? [catUrl] : [],
        };
      });

    const total = data.meta.submissions_count;
    return {
      items,
      page,
      total,
      hasNext: page * PAGE_SIZE < total,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'literotica',
    name: 'Literotica',
    version: '1.1.0',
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
    linkPatterns: ['literotica\\.com/s/([a-z0-9-]+)'],
    idPattern: '^[a-z0-9][a-z0-9-]+$',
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
        if (!m || !label || EXCLUDED_CAT_RE.test(m[1]) || seen.has(m[1])) continue;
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
        if (category && (!CAT_KEY_RE.test(category) || EXCLUDED_CAT_RE.test(category))) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        return fetchCategoryList(this, req, category);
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
      const id = idValue(value);
      const url = `${HOME}/s/${id}`;
      const doc = await fetchDoc(this, url);
      const h1 = doc.selectFirst('h1');
      const title = h1 ? h1.text() : '';
      if (!title) {
        throw Jmlis.error('NOT_FOUND', '小说不存在');
      }
      const authorEl = doc.selectFirst('a[rel="author"], a[href*="/authors/"]');
      const author = authorEl ? authorEl.text() : '';
      const descEl = doc.selectFirst('meta[name="description"]');
      return {
        id,
        title,
        cover: '',
        url,
        mediaKind: 'novel',
        language: 'en',
        chapters: null,
        singleChapterId: id,
        authors: author ? [author] : [],
        description: descEl ? descEl.attr('content') : '',
        tags: [],
      };
    },

    async textChapter(value, chapterId) {
      const id = idValue(value);
      const cid = chapterId === undefined || chapterId === null ? '' : String(chapterId).trim();
      if (cid && cid !== '_' && idValue(cid) !== id) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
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
      if (!doc.selectFirst('[class*="comments__container_"]')) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const items = [];
      for (const row of doc.select('[class*="comments__item_"]')) {
        const anchor = row.selectFirst('[data-comment-id]');
        const cid = anchor ? anchor.attr('data-comment-id').trim() : '';
        const content = row.selectFirst('[class*="comments__content_"]');
        if (!cid || !content) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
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
