(() => {
  'use strict';

  const HOME = 'https://canovel.com';
  const HOST = 'canovel.com';
  const ID_RE = /^[1-9]\d{0,12}$/;
  const CAT_PATH_RE = /^\/article\/category\/(?:[a-zA-Z0-9_-]|%[a-fA-F0-9]{2})+\/?$/;
  const CAT_CACHE_TTL = 120000;
  const MAX_CONTENT_PAGES = 100;
  const MAX_DESC_LEN = 400;

  let directoryCache = null;

  const categoryFilter = {
    key: 'category',
    label: '分类',
    default: '',
    dynamic: true,
    options: [{ value: '', label: '全部' }],
  };

  function categoryPath(value) {
    if (!value) return '';
    const u = Jmlis.url.parse(value, HOME);
    if (!u || u.origin !== HOME || u.username || u.password || u.search || u.hash) return '';
    if (!CAT_PATH_RE.test(u.pathname)) return '';
    try {
      const slug = decodeURIComponent(u.pathname.split('/')[3] || '');
      if (!slug || /[/\\\x00-\x20\x7f]/.test(slug) || slug === '.' || slug === '..') return '';
    } catch (_) {
      return '';
    }
    return u.pathname.replace(/\/$/, '');
  }

  function idValue(id) {
    const s = String(id == null ? '' : id).trim();
    if (!ID_RE.test(s)) throw Jmlis.error('NOT_FOUND', '作品编号无效');
    return s;
  }

  async function fetchDoc(ctx, url) {
    const res = await ctx.http.get(url);
    ctx.http.ensureOk(res);
    return await Jmlis.html.parse(res.body);
  }

  async function getCategories(ctx) {
    if (directoryCache && Date.now() - directoryCache.time < CAT_CACHE_TTL) {
      return directoryCache.values;
    }
    const doc = await fetchDoc(ctx, HOME + '/');
    const values = new Map();
    for (const a of doc.select('a[href]')) {
      const val = categoryPath(a.attr('href'));
      const label = Jmlis.utils.collapseWhitespace(a.text());
      if (val && label && label.length <= 256 && !values.has(val)) {
        values.set(val, label);
      }
    }
    if (!values.size || values.size > 499) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    const list = [];
    for (const [value, label] of values.entries()) {
      list.push({ value, label });
    }
    directoryCache = { time: Date.now(), values: list };
    return list;
  }

  function stripNoiseTags(html, removePostTags) {
    let out = String(html || '');
    out = out.replace(/<(script|style)\b[^>]*\/>/gi, '');
    out = out.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    out = stripBlocksByClass(out, /\b(?:page-links|wp-pagenavi|pagination)\b/i);
    if (removePostTags) {
      out = stripBlocksByClass(out, /\bpost-tags\b/i);
    }
    return out;
  }

  function stripBlocksByClass(html, classRe) {
    const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
    const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
    const parts = [];
    let cursor = 0;
    let skipTag = '';
    let skipDepth = 0;
    let m;
    while ((m = tagRe.exec(html)) !== null) {
      const full = m[0];
      const isClose = full.charAt(1) === '/';
      const tag = m[1].toLowerCase();
      const attrs = m[2] || '';
      const selfClosing = /\/\s*$/.test(attrs) || VOID.test(tag);

      if (skipTag) {
        if (tag === skipTag && !selfClosing) {
          if (isClose) {
            skipDepth--;
            if (skipDepth <= 0) {
              skipTag = '';
              skipDepth = 0;
              cursor = m.index + full.length;
            }
          } else {
            skipDepth++;
          }
        }
        continue;
      }

      if (!isClose) {
        const cm = attrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
        const cls = cm ? (cm[1] !== undefined ? cm[1] : (cm[2] !== undefined ? cm[2] : (cm[3] || ''))) : '';
        if (cls && classRe.test(cls)) {
          parts.push(html.slice(cursor, m.index));
          if (selfClosing) {
            cursor = m.index + full.length;
          } else {
            skipTag = tag;
            skipDepth = 1;
            cursor = html.length;
          }
        }
      }
    }
    if (!skipTag && cursor < html.length) {
      parts.push(html.slice(cursor));
    }
    return parts.join('');
  }

  async function extractEntryParagraphs(entryEl, removePostTags) {
    if (!entryEl) return [];
    const cleaned = stripNoiseTags(entryEl.innerHtml(), removePostTags);
    if (!cleaned.trim()) return [];
    const fragDoc = await Jmlis.html.parse(cleaned);
    return Jmlis.html.paragraphs(fragDoc);
  }

  function extractItemFromLink(a, row, seen, items) {
    const rawHref = a.attr('href');
    if (!rawHref) return;
    const u = Jmlis.url.parse(rawHref, HOME);
    if (!u || u.hostname !== HOST) return;
    const m = u.pathname.match(/^\/article\/(\d+)\/?$/);
    if (!m || !ID_RE.test(m[1]) || seen.has(m[1])) return;
    seen.add(m[1]);
    const authorEl = row ? row.selectFirst('a[rel="author"]') : null;
    const author = authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '';
    const tags = [];
    if (row) {
      for (const n of row.select('.post-category a')) {
        const t = Jmlis.utils.collapseWhitespace(n.text());
        if (t) tags.push(t);
      }
    }
    const subtitleEl = row ? row.selectFirst('.entry-summary, .excerpt') : null;
    const timeEl = row ? row.selectFirst('time') : null;
    items.push({
      id: m[1],
      title: Jmlis.utils.collapseWhitespace(a.text()),
      subtitle: subtitleEl ? Jmlis.utils.collapseWhitespace(subtitleEl.text()) : '',
      authors: author ? [author] : [],
      category: tags[0] || '',
      tags,
      uploaded: timeEl ? timeEl.attr('datetime') : '',
      cover: '',
      language: 'zh',
      mediaKind: 'novel',
    });
  }

  async function fetchList(ctx, req, keyword, category) {
    const cat = String(category || '');
    if (cat) {
      const cats = await getCategories(ctx);
      if (categoryPath(cat) !== cat || !cats.some((opt) => opt.value === cat)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
    }
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const search = String(keyword || '').trim();
    const url = `${HOME}${cat}${page > 1 ? '/page/' + page + '/' : '/'}${search ? '?s=' + encodeURIComponent(search) : ''}`;
    const doc = await fetchDoc(ctx, url);
    const items = [];
    const seen = new Set();

    for (const row of doc.select('.post-inner, article')) {
      const a = row.selectFirst('.post-title a[href]');
      if (a) extractItemFromLink(a, row, seen, items);
    }
    for (const a of doc.select('.post-title a[href]')) {
      extractItemFromLink(a, null, seen, items);
    }

    return {
      items,
      page,
      hasNext: doc.selectFirst('.nextpostslink') !== null,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'canovel',
    name: 'CA情色小说',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'zh',
    color: '#3875A0',
    description: '中文短篇与分篇小说，支持搜索和正文阅读',
    homepage: HOME,
    domains: [HOST],
    network: {
      mode: 'native',
      vpnHint: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    },
    browseLayout: 'list',
    linkPatterns: ['canovel\\.com/article/([0-9]+)'],
    idPattern: '^[1-9]\\d{0,12}$',
    defaultFeed: 'latest',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    feeds: [
      { key: 'latest', label: '最新', layout: 'list', pagination: 'paged' },
      { key: 'categories', label: '分类', options: [categoryFilter], layout: 'list', pagination: 'paged' },
    ],
    searchFilters: [categoryFilter],
    searchHint: '搜索小说关键词',

    async filterOptions(req = {}) {
      if (req.filter !== 'category') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      return [{ value: '', label: '全部' }, ...(await getCategories(this))];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        return fetchList(this, req, '', String((req.options && req.options.category) || ''));
      }
      if (key === 'latest') {
        return fetchList(this, req, '', '');
      }
      throw Jmlis.error('CONFIG', '未知列表');
    },

    async search(req = {}) {
      return fetchList(
        this,
        req,
        String((req && req.keyword) || ''),
        String((req && req.filters && req.filters.category) || '')
      );
    },

    async detail(value) {
      const id = idValue(value);
      const url = `${HOME}/article/${id}`;
      const doc = await fetchDoc(this, url);

      let main = null;
      for (const art of doc.select('article')) {
        if (art.selectFirst('h1.post-title')) {
          main = art;
          break;
        }
      }
      if (!main) main = doc.selectFirst('article');

      const titleEl = main ? main.selectFirst('h1.post-title') : doc.selectFirst('h1.post-title');
      const title = titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '';
      const authorEl = main ? main.selectFirst('a[rel="author"]') : null;
      const author = authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '';

      const labelSet = new Set();
      if (main) {
        for (const a of main.select('.post-tags a, .post-category a')) {
          const name = Jmlis.utils.collapseWhitespace(a.text());
          if (name) labelSet.add(name);
        }
      }
      const labels = Array.from(labelSet);

      const entryEl = main ? main.selectFirst('.entry') : null;
      const paras = await extractEntryParagraphs(entryEl, true);
      const excerpt = paras.find((p) => p.trim()) || '';

      if (!title) throw Jmlis.error('NOT_FOUND', '小说不存在');

      const timeEl = main ? main.selectFirst('time.published') : null;
      const description = excerpt.length > MAX_DESC_LEN
        ? excerpt.slice(0, MAX_DESC_LEN).replace(/[\uD800-\uDBFF]$/, '') + '…'
        : excerpt;

      return {
        id,
        title,
        cover: '',
        url,
        language: 'zh',
        mediaKind: 'novel',
        authors: author ? [author] : [],
        uploaded: timeEl ? timeEl.attr('datetime') : '',
        chapters: null,
        singleChapterId: id,
        tags: labels.length
          ? [{
            namespace: 'tag',
            label: '标签',
            tags: labels.map((name) => ({ name, keyword: name })),
          }]
          : [],
        description,
      };
    },

    async textChapter(value, chapterId) {
      const id = idValue(value);
      const cid = chapterId === undefined || chapterId === null ? '' : String(chapterId).trim();
      if (cid && cid !== '_' && idValue(cid) !== id) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }

      const startUrl = `${HOME}/article/${id}`;
      const pagePathRe = new RegExp(`^/article/${id}(?:/\\d+)?/?$`);
      const paragraphs = [];
      const seen = new Set();
      const pending = [startUrl];
      let title = '';

      while (pending.length) {
        const pageUrl = pending.shift();
        const normKey = pageUrl.split('#')[0];
        if (seen.has(normKey)) continue;
        if (seen.size >= MAX_CONTENT_PAGES) {
          throw Jmlis.error('PARSE', '小说正文分页无效');
        }
        seen.add(normKey);

        const doc = await fetchDoc(this, normKey);
        if (!title) {
          const h1 = doc.selectFirst('h1.post-title');
          title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
        }

        for (const a of doc.select('.page-links a[href], .wp-pagenavi a[href], nav.pagination a[href]')) {
          const u = Jmlis.url.parse(a.attr('href'), normKey);
          if (!u || u.protocol !== 'https:' || u.hostname !== HOST) continue;
          if (!pagePathRe.test(u.pathname)) continue;
          const nextUrl = u.href.split('#')[0];
          if (!seen.has(nextUrl)) pending.push(nextUrl);
        }

        const entryEl = doc.selectFirst('article .entry');
        const part = await extractEntryParagraphs(entryEl, false);
        if (!part.length) {
          throw Jmlis.error('PARSE', '小说正文为空或受限');
        }
        for (const p of part) paragraphs.push(p);
      }

      return { title, paragraphs };
    },
  });
})();
