(() => {
  'use strict';

  const HOME = 'https://www.book18.org';
  const HOST = 'www.book18.org';
  const WORK_ID_RE = /^(?:[1-9]\d{0,12}|chapters\/[^/?#\r\n]{1,250})$/;
  const DIGITS_RE = /^\d+$/;
  const CAT_ID_RE = /^[1-9]\d{0,6}$/;
  const PATH_ENTRY_RE = /^\/(?:chapters\/[^?#]+|\d+|article\/\d+)$/;
  const CAT_PATH_RE = /^\/category\/([1-9]\d*)$/;
  const AUTHOR_RE = /\s*作\s*者[：:]\s*([^\s()[\]【】（）]+)/;
  const EP_NUMBER = '[0-9０-９零〇一二两兩三四五六七八九十百千]+(?:[.．][0-9０-９]+)*';
  const EP_RANGE = `${EP_NUMBER}(?:[-－—–~～至到]${EP_NUMBER})?`;
  const EPISODE_RE = new RegExp(`^第?${EP_RANGE}[章节節回集篇部卷]?(?:完[结結本]?|全)?(?:[+＋]番外)?$`);
  const EPISODE_SEG_RE = /第[\s0-9０-９零〇一二两兩三四五六七八九十百千.．\-－—–~～至到]+[章节節回集篇部卷]/g;

  function idValue(id) {
    let s;
    try {
      s = decodeURIComponent(String(id == null ? '' : id));
    } catch (_) {
      throw Jmlis.error('NOT_FOUND', '作品编号无效');
    }
    if (!WORK_ID_RE.test(s) || s.includes('://')) {
      throw Jmlis.error('NOT_FOUND', '作品编号无效');
    }
    return s;
  }

  function urlOf(id) {
    const s = idValue(id);
    return HOME + (s.startsWith('chapters/')
      ? '/chapters/' + encodeURIComponent(s.slice(9))
      : '/' + s);
  }

  function safeSiteUrl(node, base) {
    if (!node) return null;
    const raw = node.attr('href');
    if (!raw) return null;
    const u = Jmlis.url.parse(raw, base);
    if (!u || u.protocol !== 'https:' || u.hostname !== HOST) return null;
    return u;
  }

  async function fetchDoc(ctx, url) {
    const res = await ctx.http.get(url);
    ctx.http.ensureOk(res);
    return await Jmlis.html.parse(res.body);
  }

  function titleInfo(raw) {
    const input = Jmlis.utils.collapseWhitespace(raw || '');
    if (!input) return { title: '', authors: [] };
    const author = input.match(AUTHOR_RE);
    let title = author
      ? input.slice(0, author.index).replace(/[（(【[]\s*$/, '').trim()
      : input;
    title = title
      .replace(/\s*([(（\[【])([^()（）\[\]【】]+)([)）\]】])/g, (match, open, inner, close) => {
        if ('(（[【'.indexOf(open) !== ')）]】'.indexOf(close)) return match;
        const compact = inner.replace(/\s+/g, '');
        return EPISODE_RE.test(compact) ? open + compact + close : match;
      })
      .replace(EPISODE_SEG_RE, (match) => {
        const compact = match.replace(/\s+/g, '');
        return EPISODE_RE.test(compact) ? compact : match;
      })
      .trim();
    return {
      title: title || input,
      authors: author ? [author[1]] : [],
    };
  }

  function parseEntries(doc, base) {
    const out = [];
    const seen = new Set();
    for (const a of doc.select('.list-group-item a[href]')) {
      const u = safeSiteUrl(a, base);
      if (!u || !PATH_ENTRY_RE.test(u.pathname)) continue;
      let id;
      try {
        id = idValue(u.pathname.replace(/^\/article\//, '/').slice(1));
      } catch (_) {
        continue;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      const info = titleInfo(a.text());
      out.push({
        id,
        title: info.title,
        authors: info.authors,
        subtitle: '',
        category: '',
        tags: [],
        uploaded: '',
        cover: '',
        language: 'zh',
        mediaKind: 'novel',
      });
    }
    return out;
  }

  async function fetchList(ctx, req, path, params) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const query = {};
    if (params && typeof params === 'object') {
      for (const k of Object.keys(params)) {
        if (params[k] !== undefined && params[k] !== null) {
          query[k] = String(params[k]);
        }
      }
    }
    query.page = String(page);
    const qs = Jmlis.url.buildQuery(query);
    const targetUrl = `${HOME}${path}${qs ? '?' + qs : ''}`;
    const doc = await fetchDoc(ctx, targetUrl);
    const hasNext = doc.selectFirst('.next:not(.disabled) a[href]') !== null;
    return {
      items: parseEntries(doc, targetUrl),
      page,
      hasNext,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'book18',
    name: '色文网',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'zh',
    color: '#D99A36',
    description: '中文长篇与短篇小说，支持推荐、搜索、目录和正文阅读',
    homepage: HOME,
    domains: [HOST],
    network: { mode: 'native', vpnHint: true },
    browseLayout: 'list',
    linkPatterns: ['book18\\.org/(chapters/[^/?#\\s]+|[0-9]+)'],
    idPattern: '^(?:[1-9]\\d*|chapters/[^/?#\\r\\n]+)$',
    defaultFeed: 'recommend',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'list', pagination: 'paged' },
      { key: 'popular', label: '热门', layout: 'list', pagination: 'paged' },
      { key: 'latest', label: '最新', layout: 'list', pagination: 'paged' },
      { key: 'short', label: '短篇', layout: 'list', pagination: 'paged' },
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
    searchHint: '搜索小说书名或作者',

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') {
        return [];
      }
      const doc = await fetchDoc(this, HOME);
      const options = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const a of doc.select('a[href]')) {
        const u = safeSiteUrl(a, HOME);
        if (!u) continue;
        const m = CAT_PATH_RE.exec(u.pathname);
        if (!m || seen.has(m[1])) continue;
        const label = Jmlis.utils.collapseWhitespace(a.text()).replace(/\s*\([\d,]+\)\s*$/, '').trim();
        if (!label) continue;
        seen.add(m[1]);
        options.push({ value: m[1], label });
      }
      if (!seen.size) throw Jmlis.error('PARSE', '未找到分类');
      return options;
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '').trim();
        if (category && !CAT_ID_RE.test(category)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        return fetchList(this, req, category ? `/category/${category}` : '/', {});
      }
      if (key === 'short') {
        return fetchList(this, req, '/article/index', {});
      }
      if (key === 'recommend' || key === 'popular' || key === 'latest') {
        const sort = key === 'recommend' ? 'score' : (key === 'popular' ? 'views' : 'modified');
        return fetchList(this, req, '/', { sort });
      }
      throw Jmlis.error('CONFIG', '未知列表');
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      return fetchList(this, req, '/', { q: keyword });
    },

    async detail(value) {
      const id = idValue(value);
      const url = urlOf(id);
      const doc = await fetchDoc(this, url);
      const h1 = doc.selectFirst('h1');
      const info = titleInfo((h1 ? h1.text() : '') || id);
      const chapterItems = id.startsWith('chapters/')
        ? parseEntries(doc, url).filter((e) => DIGITS_RE.test(e.id))
        : null;
      const chapters = chapterItems
        ? chapterItems.map((e) => ({ id: e.id, title: e.title }))
        : null;
      if (chapters && !chapters.length) {
        throw Jmlis.error('PARSE', '小说目录为空或受限');
      }
      let authors = info.authors;
      if (!authors.length && chapterItems) {
        const withAuthor = chapterItems.find((e) => e.authors && e.authors.length);
        authors = withAuthor ? withAuthor.authors : [];
      }
      return {
        id,
        title: info.title,
        authors,
        cover: '',
        url,
        language: 'zh',
        mediaKind: 'novel',
        chapters,
        singleChapterId: chapters ? null : id,
        tags: [],
      };
    },

    async textChapter(value, chapterId) {
      const id = idValue(value);
      const cid = chapterId === undefined || chapterId === null ? '' : String(chapterId).trim();
      if (id.startsWith('chapters/') && !cid) {
        throw Jmlis.error('CONFIG', '请选择章节');
      }
      if (cid && cid !== '_' && !DIGITS_RE.test(cid)) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }
      if (!id.startsWith('chapters/') && cid && cid !== '_' && cid !== id) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }
      const targetId = (cid && cid !== '_') ? cid : id;
      const doc = await fetchDoc(this, urlOf(targetId));
      const paragraphs = Jmlis.html.paragraphs(doc, '#content.reader');
      if (!paragraphs.length) {
        throw Jmlis.error('PARSE', '小说正文为空或受限');
      }
      const h1 = doc.selectFirst('h1');
      const title = h1 ? titleInfo(h1.text()).title : '';
      return { title, paragraphs };
    },
  });
})();
