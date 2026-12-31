(() => {
  'use strict';

  const BASE = 'https://69story.com';
  const HOST = '69story.com';
  const ID_RE = /^\d{1,12}$/;
  const CATEGORY_RE = /^(?:wife|school|family|bdsm-abuse|sex-in-the-city)$/;
  const CATEGORY_PATH_RE = /^\/(wife|school|family|bdsm-abuse|sex-in-the-city)\/?$/;
  const ARTICLE_PATH_RE = /^\/article\/(\d{1,12})-[^/]+\.html$/;
  const TITLE_SUFFIX_RE = /\s*\/\s*[^/]*成人(?:小說|小说|文學|文学)\s*$/;

  function idValue(value) {
    const s = String(value == null ? '' : value).trim();
    if (!ID_RE.test(s)) throw Jmlis.error('NOT_FOUND', '作品编号无效');
    return s;
  }

  function siteUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const u = Jmlis.url.parse(value, BASE);
    if (!u || u.origin !== BASE || u.username || u.password || u.hash) return null;
    return u;
  }

  async function fetchPage(ctx, url) {
    if (!siteUrl(url)) throw Jmlis.error('CONFIG', '站点链接无效');
    const res = await ctx.http.get(url);
    ctx.http.ensureOk(res);
    const finalUrl = res.url || url;
    if (!siteUrl(finalUrl)) {
      throw Jmlis.error('BLOCKED', '站点需要在浏览器中确认后访问');
    }
    const doc = await Jmlis.html.parse(res.body);
    return { doc, url: finalUrl };
  }

  function stripTagBlocks(html, tagName) {
    const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
    const tagRe = new RegExp(`</?${tagName}\\b([^>]*)>`, 'gi');
    const parts = [];
    let cursor = 0;
    let depth = 0;
    let m;
    while ((m = tagRe.exec(html)) !== null) {
      const full = m[0];
      const isClose = full.charAt(1) === '/';
      const attrs = m[1] || '';
      const selfClosing = /\/\s*$/.test(attrs) || VOID.test(tagName);
      if (isClose) {
        if (depth > 0) {
          depth--;
          if (depth === 0) cursor = m.index + full.length;
        }
      } else if (selfClosing) {
        if (depth === 0) {
          parts.push(html.slice(cursor, m.index));
          cursor = m.index + full.length;
        }
      } else {
        if (depth === 0) {
          parts.push(html.slice(cursor, m.index));
          cursor = html.length;
        }
        depth++;
      }
    }
    if (depth === 0 && cursor < html.length) {
      parts.push(html.slice(cursor));
    }
    return parts.join('');
  }

  function stripAdContent(rawHtml) {
    let out = String(rawHtml || '');
    out = out.replace(/<(script|style|iframe|ins)\b[^>]*\/>/gi, '');
    out = out.replace(/<(script|style|iframe|ins)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    out = out.replace(/<div\b[^>]*(?:class|id)\s*=\s*["'][^"']*\b(?:ad|ads|advert|banner|sponsor|recommend|related|share|social|copyright|page-links|pagination)\b[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '');
    return out;
  }

  function parseCards(doc, rowSelector) {
    const items = [];
    const seen = new Set();
    const selector = rowSelector || 'main tr[id^="post-"]';
    for (const row of doc.select(selector)) {
      const a = row.selectFirst('td.entry-content a[rel="bookmark"]');
      if (!a) continue;
      const u = siteUrl(a.attr('href'));
      if (!u) continue;
      const m = ARTICLE_PATH_RE.exec(u.pathname);
      if (!m || seen.has(m[1])) continue;
      const rawTitle = Jmlis.utils.collapseWhitespace(a.text());
      const title = rawTitle.replace(TITLE_SUFFIX_RE, '').trim();
      if (!title) continue;
      const catEl = row.selectFirst('.entry-header small a');
      const category = catEl ? Jmlis.utils.collapseWhitespace(catEl.text()) : '';
      seen.add(m[1]);
      items.push({
        id: m[1],
        title,
        subtitle: '',
        authors: [],
        category,
        tags: [],
        uploaded: '',
        url: u.href,
        cover: '',
        mediaKind: 'novel',
        language: 'zh-Hant',
      });
    }
    return items;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'story69',
    name: '69成人小说网',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'zh-Hant',
    color: '#D56A74',
    description: '中文短篇小说，支持最新与分类阅读；站点无有效搜索',
    homepage: BASE,
    domains: [HOST],
    network: { mode: 'native', vpnHint: true },
    browseLayout: 'list',
    linkPatterns: ['69story\\.com/article/(\\d+)-'],
    idPattern: '^\\d{1,12}$',
    defaultFeed: 'latest',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    feeds: [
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
        ],
      },
    ],

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') {
        return [];
      }
      const { doc } = await fetchPage(this, BASE);
      const options = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const a of doc.select('a[href]')) {
        const u = siteUrl(a.attr('href'));
        if (!u) continue;
        const m = CATEGORY_PATH_RE.exec(u.pathname);
        if (!m || seen.has(m[1])) continue;
        const label = Jmlis.utils.collapseWhitespace(a.text());
        if (!label) continue;
        seen.add(m[1]);
        options.push({ value: m[1], label });
      }
      if (!seen.size) throw Jmlis.error('PARSE', '未找到分类');
      return options;
    },

    async feed(key, req = {}) {
      if (key !== 'latest' && key !== 'categories') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const category = key === 'categories'
        ? String((req.options && req.options.category) || '').trim()
        : '';
      if (category && !CATEGORY_RE.test(category)) {
        throw Jmlis.error('CONFIG', '分类无效');
      }
      const base = category ? `/${category}` : '';
      const targetUrl = `${BASE}${base}${page > 1 ? '/page/' + page + '/' : '/'}`;
      const { doc } = await fetchPage(this, targetUrl);
      const items = parseCards(doc);
      const nextPath = `${base}/page/${page + 1}`;
      let hasNext = false;
      for (const a of doc.select('a[href]')) {
        const u = siteUrl(a.attr('href'));
        if (u && u.pathname.replace(/\/$/, '') === nextPath) {
          hasNext = true;
          break;
        }
      }
      return { items, page, hasNext };
    },

    async detail(value) {
      const id = idValue(value);
      const { doc, url } = await fetchPage(this, `${BASE}/?p=${id}`);
      const article = doc.selectFirst(`article#post-${id}`);
      const h1 = article ? article.selectFirst('h1') : null;
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      if (!article || !title) throw Jmlis.error('NOT_FOUND', '小说不存在');

      const tagSet = new Set();
      for (const a of article.select('a[rel="tag"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (name) tagSet.add(name);
      }
      const tagItems = Array.from(tagSet).map((name) => ({ name }));

      const related = parseCards(doc, '#related-entries tr[id^="post-"]')
        .filter((x) => x.id !== id);

      return {
        id,
        title,
        url,
        cover: '',
        mediaKind: 'novel',
        language: 'zh-Hant',
        chapters: null,
        singleChapterId: id,
        authors: [],
        tags: tagItems.length
          ? [{ namespace: 'tag', label: '標籤', tags: tagItems }]
          : [],
        related,
      };
    },

    async textChapter(value, chapterId) {
      const id = idValue(value);
      const cid = chapterId === undefined || chapterId === null ? '' : String(chapterId).trim();
      if (cid && cid !== '_' && cid !== id) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }
      const { doc } = await fetchPage(this, `${BASE}/?p=${id}`);
      const article = doc.selectFirst(`article#post-${id}`);
      const bodyEl = doc.selectFirst(`article#post-${id} > div.entry-content`);
      if (!bodyEl) throw Jmlis.error('PARSE', '小说正文为空或受限');

      const cleaned = stripAdContent(bodyEl.innerHtml());
      const cleanDoc = await Jmlis.html.parse(cleaned);
      const paragraphs = Jmlis.html.paragraphs(cleanDoc);
      if (!paragraphs.length) throw Jmlis.error('PARSE', '小说正文为空或受限');

      const h1 = article ? article.selectFirst('h1') : null;
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      return { title, paragraphs };
    },
  });
})();
