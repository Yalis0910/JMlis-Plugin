(() => {
  const HOME = 'https://www.cool18.com';
  const BOARD = `${HOME}/bbs4/index.php`;
  const ID_RE = /^[1-9]\d{0,12}$/;
  const CATEGORY_RE = /^[\u3400-\u9fffA-Za-z0-9_+\-·]{1,20}$/;
  const AUTHOR_RE = /\s*作\s*者[：:]\s*([^\s()[\]【】（）]+)/;
  const EPISODE_RE = /第?\s*[0-9０-９一二三四五六七八九十百千万〇零两]+(?:\s*[-~～至到]\s*[0-9０-９一二三四五六七八九十百千万〇零两]+)?\s*[章节回话集部卷篇]?(?:\s*(?:完结|完結|番外|上|中|下))?/;
  const LOGIN_HINT_RE = /金币|登录后|login to|购买/i;
  const COMMENT_LOGIN_RE = /登录后|login to|购买/i;
  const REPLY_PREFIX_RE = /^[\s.·•]*(?:Re:|回复|点赞)/i;
  const COMMENT_PAGE_SIZE = 20;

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
  };

  function decodeEntities(raw) {
    return String(raw == null ? '' : raw).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith('#x')) {
        const code = parseInt(lower.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (lower.startsWith('#')) {
        const code = parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
    });
  }

  function idValue(raw) {
    const id = String(raw || '').trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '作品编号无效');
    return id;
  }

  function threadUrl(id) {
    return `${BOARD}?app=forum&act=threadview&tid=${id}`;
  }

  function titleInfo(raw) {
    const text = Jmlis.utils.collapseWhitespace(raw || '');
    if (!text) return { title: '', authors: [] };
    const authorMatch = text.match(AUTHOR_RE);
    const authors = authorMatch ? [authorMatch[1].trim()] : [];
    let title = authorMatch ? text.slice(0, authorMatch.index).replace(/[（([\【]+$/, '').trim() : text;
    title = title.replace(/([（([\【])([^（）()[\]【】]+)([）)\]\】])/g, (full, open, inner, close) => {
      if (EPISODE_RE.test(inner)) return `${open}${inner.replace(/\s+/g, '')}${close}`;
      return full;
    });
    title = title.replace(/(第[0-9０-９一二三四五六七八九十百千万〇零两\s\-~～至到]+[章节回话集部卷篇](?:\s*(?:完结|完結|番外))?)/g, (seg) => seg.replace(/\s+/g, ''));
    return { title: title || text, authors };
  }

  async function fetchDoc(ctx, url) {
    const res = await ctx.http.get(url);
    ctx.http.ensureOk(res);
    return Jmlis.html.parse(res.body);
  }

  function parseEntries(doc, isSearch) {
    const selector = isSearch
      ? '.thread-list a[href*="threadview"]'
      : '.post-item a[href], .title-col a[href], li a[href*="threadview"]';
    const seen = new Set();
    const items = [];
    for (const a of doc.select(selector)) {
      const href = String(a.attr('href') || '').trim();
      if (!href) continue;
      let u;
      try { u = new URL(href, BOARD); } catch (_) { continue; }
      if (u.hostname !== 'www.cool18.com' || u.pathname !== '/bbs4/index.php') continue;
      const tid = String(u.searchParams.get('tid') || '').trim();
      if (!ID_RE.test(tid) || seen.has(tid)) continue;

      const rawText = Jmlis.utils.collapseWhitespace(a.text());
      if (!rawText) continue;
      if (REPLY_PREFIX_RE.test(rawText)) continue;

      seen.add(tid);
      const cleaned = rawText
        .replace(/^[.\s·•]+/, '')
        .replace(/\s*[-—–]\s*[^-—–]*\(\d+\s*bytes?\)[^]*$/i, '')
        .replace(/\s*\(\d+\s*bytes?\).*$/i, '')
        .trim();
      const info = titleInfo(cleaned || rawText);
      items.push({
        id: tid,
        title: info.title,
        authors: info.authors,
        subtitle: '',
        category: '',
        tags: [],
        uploaded: '',
        cover: '',
        language: 'zh',
        mediaType: 'novel',
      });
    }
    return items;
  }

  async function fetchList(ctx, req, params) {
    const page = Math.max(1, Number((req && req.page) || 1));
    const query = { ...(params || {}) };
    if (page > 1) query.p = String(page);
    const qs = Jmlis.url.buildQuery(query);
    const doc = await fetchDoc(ctx, `${BOARD}?${qs}`);
    const isSearch = query.act === 'threadsearch';
    if (isSearch && !doc.selectFirst('.thread-list')) {
      throw Jmlis.error('PARSE', '站点返回了无效结果');
    }
    const items = parseEntries(doc, isSearch);
    const hasRows = !isSearch || doc.selectFirst('.thread-list a[href*="threadview"]') !== null;
    const hasNextLink = doc.select('a[href]').some((a) => a.text().includes('下一页'));
    return {
      items,
      page,
      hasNext: Boolean(hasRows && hasNextLink),
    };
  }

  function stripHtmlToText(rawHtml) {
    const text = String(rawHtml || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(?:p|div|li|blockquote)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    return decodeEntities(text)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => Jmlis.utils.collapseWhitespace(line))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function preservePreText(raw) {
    return decodeEntities(String(raw == null ? '' : raw))
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+$/g, ''))
      .join('\n')
      .replace(/\n{4,}/g, '\n\n\n')
      .replace(/^\n+|\n+$/g, '');
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'cool18',
    name: '禁忌书屋',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'zh',
    color: '#A83E40',
    description: '禁忌书屋小说版，支持精华、热门、最新、分类、搜索与正文阅读',
    homepage: BOARD,
    domains: ['www.cool18.com'],
    network: { mode: 'native', vpnHint: true },
    browseLayout: 'list',
    account: {
      type: 'cookies',
      loginUrl: BOARD,
      cookieUrl: `${HOME}/`,
      requiredCookies: [],
    },
    linkPatterns: ['cool18\\.com/bbs4/index\\.php\\?[^\\s#]*?tid=([0-9]+)'],
    idPattern: '^[1-9]\\d{0,12}$',
    defaultFeed: 'recommend',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    feeds: [
      { key: 'recommend', label: '精华', layout: 'list', pagination: 'paged' },
      { key: 'popular', label: '热门', layout: 'list', pagination: 'paged' },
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
    searchHint: '搜索小说书名或作者',

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') {
        return [];
      }
      const doc = await fetchDoc(this, BOARD);
      const out = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const a of doc.select('a[href]')) {
        let u;
        try { u = new URL(a.attr('href'), BOARD); } catch (_) { continue; }
        if (u.origin !== HOME || u.pathname !== '/bbs4/index.php') continue;
        if (u.searchParams.get('act') !== 'threadsearch') continue;
        const type = String(u.searchParams.get('type') || '').trim();
        if (!type || !CATEGORY_RE.test(type) || seen.has(type)) continue;
        seen.add(type);
        out.push({ value: type, label: type });
      }
      if (out.length <= 1) {
        throw Jmlis.error('PARSE', '未找到分类');
      }
      return out;
    },

    async feed(feedKey, req = {}) {
      if (feedKey === 'recommend') {
        return fetchList(this, req, { app: 'forum', act: 'gold' });
      }
      if (feedKey === 'popular') {
        return fetchList(this, req, { app: 'forum', act: 'hot' });
      }
      if (feedKey === 'latest') {
        return fetchList(this, req, { app: 'forum' });
      }
      if (feedKey === 'categories') {
        const cat = String((req.options && req.options.category) || '').trim();
        if (!cat) {
          return fetchList(this, req, { app: 'forum', act: 'gold' });
        }
        if (!CATEGORY_RE.test(cat)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        return fetchList(this, req, {
          action: 'search',
          act: 'threadsearch',
          app: 'forum',
          type: cat,
          submit: '查询',
        });
      }
      throw Jmlis.error('CONFIG', '未知列表');
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      return fetchList(this, req, {
        action: 'search',
        bbsdr: 'bbs4',
        act: 'threadsearch',
        app: 'forum',
        keywords: keyword,
        submit: '查询',
      });
    },

    async detail(value) {
      const id = idValue(value);
      const url = threadUrl(id);
      const doc = await fetchDoc(this, url);
      const titleEl = doc.selectFirst('.main-title');
      const rawTitle = titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '';
      if (!rawTitle) {
        throw Jmlis.error('NOT_FOUND', '小说不存在或受限');
      }
      const info = titleInfo(rawTitle);
      return {
        id,
        title: info.title,
        authors: info.authors,
        cover: '',
        url,
        language: 'zh',
        mediaType: 'novel',
        chapters: null,
        singleChapterId: id,
        tags: [],
      };
    },

    async textChapter(value, chapterId) {
      const id = idValue(value);
      const cid = chapterId === undefined || chapterId === null ? '' : String(chapterId).trim();
      if (cid && cid !== '_' && cid !== id) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }
      const doc = await fetchDoc(this, threadUrl(id));
      const paragraphs = Jmlis.html.paragraphs(doc, '#content-section');
      const totalLen = paragraphs.reduce((acc, p) => acc + p.length, 0);
      if (!paragraphs.length || totalLen < 200) {
        const postEl = doc.selectFirst('.post-content');
        const postText = postEl ? postEl.text() : '';
        if (LOGIN_HINT_RE.test(postText)) {
          throw Jmlis.error('LOGIN_REQUIRED', '小说正文需要账号或站点权限');
        }
        throw Jmlis.error('PARSE', '小说正文为空或受限');
      }
      const titleEl = doc.selectFirst('.main-title');
      const title = titleEl ? titleInfo(titleEl.text()).title : id;
      return { title, paragraphs };
    },

    async comments(value, req = {}) {
      const id = idValue(value);
      const parentId = req.parentId ? idValue(req.parentId) : id;
      const page = Math.max(1, Math.floor(Number(req.page) || 1));

      const rows = await this.http.json(`${BOARD}?app=forum&act=achildlist&tid=${id}`);
      if (!Array.isArray(rows)) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }

      const byId = new Map();
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const tid = String(row.tid || '').trim();
        const uptid = String(row.uptid || '').trim();
        const rootid = String(row.rootid || '').trim();
        if (!ID_RE.test(tid) || !ID_RE.test(uptid) || rootid !== id || typeof row.subject !== 'string') {
          continue;
        }
        if (tid !== id) byId.set(tid, row);
      }

      if (parentId !== id && !byId.has(parentId)) {
        return { items: [], page, hasNext: false };
      }

      const children = new Map();
      for (const [tid, row] of byId.entries()) {
        const uptid = String(row.uptid).trim();
        if (uptid !== id && !byId.has(uptid)) continue;
        const seen = new Set([tid]);
        let cursor = uptid;
        let validChain = true;
        while (cursor !== id) {
          if (seen.has(cursor) || !byId.has(cursor)) {
            validChain = false;
            break;
          }
          seen.add(cursor);
          cursor = String(byId.get(cursor).uptid).trim();
        }
        if (!validChain) continue;
        if (!children.has(uptid)) children.set(uptid, []);
        children.get(uptid).push(row);
      }

      const selected = children.get(parentId) || [];
      const offset = (page - 1) * COMMENT_PAGE_SIZE;
      const slice = selected.slice(offset, offset + COMMENT_PAGE_SIZE);

      const resolved = await Jmlis.utils.mapLimit(slice, 3, async (row) => {
        const cid = String(row.tid).trim();
        let body = stripHtmlToText(row.subject);
        if (Number(row.size) > 0) {
          try {
            const pdoc = await fetchDoc(this, threadUrl(cid));
            const pre = pdoc.selectFirst('#content-section > pre');
            if (!pre) {
              const postEl = pdoc.selectFirst('.post-content');
              const hint = postEl && COMMENT_LOGIN_RE.test(postEl.text())
                ? '（此回复需登录后查看完整内容）'
                : '（该回复完整内容暂不可用）';
              body = body ? `${body}\n${hint}` : hint;
            } else {
              const extra = preservePreText(pre.rawText());
              if (extra) body = body ? `${body}\n${extra}` : extra;
            }
          } catch (err) {
            const hint = err && err.code === 'LOGIN_REQUIRED'
              ? '（此回复需登录后查看完整内容）'
              : '（该回复完整内容加载失败）';
            body = body ? `${body}\n${hint}` : hint;
          }
        }
        if (!body) return null;

        const sec = Number(row.dateline);
        const date = Number.isFinite(sec) && sec > 0 && sec < 8640000000000
          ? new Date(sec * 1000).toISOString()
          : String(row.dateline || '');
        const replyCount = (children.get(cid) || []).length;
        return {
          id: cid,
          author: { name: decodeEntities(String(row.username || '')) },
          body,
          date,
          replyCount,
          repliesAvailable: replyCount > 0,
        };
      });

      return {
        items: resolved.filter(Boolean),
        page,
        hasNext: offset + COMMENT_PAGE_SIZE < selected.length,
      };
    },

    async logout() {
      await this.cookies.clear();
      return { ok: true };
    },

    async checkAccount() {
      const res = await this.http.get(`${HOME}/home/index.php`);
      this.http.ensureOk(res);
      const html = String(res.body || '');
      if (/action=["']index\.php\?action=login["']|<title>\s*用户登录\s*<\/title>/i.test(html)) {
        return { loggedIn: false };
      }
      const userMatch = html.match(/username=([^&"'\s]+)/i);
      let username = '已登录';
      if (userMatch && userMatch[1]) {
        try {
          username = decodeURIComponent(userMatch[1]).trim() || '已登录';
        } catch (_) {}
      }
      return { loggedIn: true, username };
    },
  });
})();
