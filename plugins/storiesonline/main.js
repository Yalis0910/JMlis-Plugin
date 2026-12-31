(() => {
  'use strict';

  const HOME = 'https://storiesonline.net';
  const ID_RE = /^[sn]\/[1-9]\d{0,12}\/[a-z0-9-]{1,220}(?:\/[0-9]\d{0,5})?$/;
  const LIST_PATH_RE = /^\/([sn]\/\d+\/[a-z0-9-]+)$/;
  const CAT_PATH_RE = /^\/stories\/bytag\/([a-z0-9-]+)\/?$/;
  const CAT_KEY_RE = /^[a-z0-9-]{1,100}$/;
  const NEXT_RE = /^(?:Next|Next Page|Next 50|>)[ >»]*$/i;
  const LOGIN_HINT_RE = /To read (?:the complete|this) story you need|log(?:ged)? in to (?:read|continue)|premier membership|daily.*limit/i;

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
      u.hostname !== 'storiesonline.net' ||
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

  function htmlToPlainText(rawHtml) {
    const stripped = String(rawHtml || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    return Jmlis.utils.collapseWhitespace(decodeEntities(stripped));
  }

  function extractField(row, label) {
    if (!row) return '';
    const target = `${label.toLowerCase()}:`;
    for (const misc of row.select('.misc')) {
      const html = String(misc.innerHtml() || '');
      const parts = html.split(/(?=<b\b[^>]*>)/i);
      for (const part of parts) {
        const m = part.match(/^<b\b[^>]*>([\s\S]*?)<\/b>([\s\S]*)$/i);
        if (!m) continue;
        if (htmlToPlainText(m[1]).toLowerCase() !== target) continue;
        const beforeBr = (m[2] || '').split(/<br\b[^>]*>/i)[0] || '';
        const val = htmlToPlainText(beforeBr).replace(/\s*\|\s*$/, '').trim();
        if (val) return val;
      }
    }
    return '';
  }

  function extractSummary(row) {
    const el = row ? row.selectFirst('.sdesc, .res-desc') : null;
    if (!el) return '';
    let html = String(el.innerHtml() || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<a\b[^>]*href=["'][^"']*\/library\/get_review\.php[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, ' ');
    let prev;
    do {
      prev = html;
      html = html.replace(/<div\b[^>]*>(?:(?!<div\b)[\s\S])*?<\/div>/gi, ' ');
    } while (html !== prev);
    return htmlToPlainText(html).replace(/\s*\/\s*\(\s*\)\s*$/, '').trim();
  }

  async function fetchDoc(ctx, url, postForm) {
    safe(url);
    const res = postForm
      ? await ctx.http.post(url, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: Jmlis.url.buildQuery(postForm),
      })
      : await ctx.http.get(url);
    ctx.http.ensureOk(res);
    safe(res.url || url);
    return await Jmlis.html.parse(res.body);
  }

  function entries(doc) {
    const items = [];
    const seen = new Set();

    for (const row of doc.select('.res-item, .entry')) {
      const a = row.selectFirst('h3.sname a[href], .res-item > a[href]') || row.selectFirst('a[href]');
      if (!a) continue;
      const u = safeOrNull(a.attr('href'), HOME);
      if (!u) continue;
      const m = u.pathname.match(LIST_PATH_RE);
      if (!m || seen.has(m[1])) continue;
      seen.add(m[1]);

      const authorEl = row.selectFirst('a[href^="/a/"]');
      const author = authorEl ? authorEl.text() : '';
      const category = extractField(row, 'Genre');
      const tagsRaw = extractField(row, 'Tags');
      const tags = tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : [];
      const uploaded =
        extractField(row, 'Updated') ||
        extractField(row, 'Concluded') ||
        extractField(row, 'Posted');

      items.push({
        id: m[1],
        title: a.text(),
        subtitle: extractSummary(row),
        authors: author ? [author] : [],
        category,
        tags,
        uploaded,
        cover: '',
        language: 'en',
        mediaType: 'novel',
      });
    }

    for (const a of doc.select('h3.sname a[href]')) {
      const u = safeOrNull(a.attr('href'), HOME);
      if (!u) continue;
      const m = u.pathname.match(LIST_PATH_RE);
      if (!m || seen.has(m[1])) continue;
      seen.add(m[1]);
      items.push({
        id: m[1],
        title: a.text(),
        subtitle: '',
        authors: [],
        category: '',
        tags: [],
        uploaded: '',
        cover: '',
        language: 'en',
        mediaType: 'novel',
      });
    }

    return items;
  }

  async function fetchList(ctx, req, rawUrl, postForm) {
    const page = Math.max(1, Number(req && req.page) || 1);
    let url = safe(rawUrl).href;
    if (req && req.cursor) {
      const c = safe(req.cursor);
      const base = safe(rawUrl).pathname;
      const isListOrLib = /^\/list\/|^\/library\//.test(c.pathname);
      const isValidTagPage =
        base.startsWith('/stories/bytag/') &&
        (c.pathname === base ||
          (c.pathname.startsWith(`${base}/`) && /^[1-9]\d*$/.test(c.pathname.slice(base.length + 1))));
      if (!isListOrLib && !isValidTagPage) {
        throw Jmlis.error('CONFIG', '分页链接无效');
      }
      url = c.href;
    }

    const doc = await fetchDoc(ctx, url, postForm);
    const nextLink = doc.select('a[href]').find((a) => NEXT_RE.test(a.text()));
    const nextUrl = nextLink ? safe(nextLink.attr('href'), url).href : null;

    return {
      items: entries(doc),
      page,
      hasNext: Boolean(nextUrl),
      cursor: nextUrl,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'storiesonline',
    name: 'StoriesOnline',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'en',
    color: '#49647D',
    description: '英文长短篇与连载小说，支持推荐、排行、分类、搜索与章节目录；部分正文需要登录',
    homepage: HOME,
    domains: ['storiesonline.net', 'login.wlpc.com'],
    network: { mode: 'native', vpnHint: true },
    browseLayout: 'list',
    account: {
      type: 'cookies',
      loginUrl: `${HOME}/sol-secure/login.php`,
      cookieUrl: `${HOME}/`,
      requiredCookies: [],
    },
    linkPatterns: ['storiesonline\\.net/([sn]/[0-9]+/[a-z0-9-]+)'],
    idPattern: '^[sn]/[0-9]+/[a-z0-9-]+$',
    defaultFeed: 'recommend',
    layout: 'list',
    pagination: 'paged',
    detailLayout: 'standard',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'list', pagination: 'paged' },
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
      const doc = await fetchDoc(this, `${HOME}/library/categories.php`);
      const options = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const a of doc.select('form#cat a[href]')) {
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
        if (category && !CAT_KEY_RE.test(category)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        return fetchList(
          this,
          req,
          HOME + (category ? `/stories/bytag/${category}` : '/list/9/stories_most_recommended_by_authors'),
        );
      }
      if (key !== 'recommend' && key !== 'rank') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      return fetchList(
        this,
        req,
        HOME +
          (key === 'recommend'
            ? '/list/9/stories_most_recommended_by_authors'
            : '/list/4/top_50_stories_by_rating_in_the_last_30_days'),
      );
    },

    async search(req = {}) {
      if (req.cursor) {
        return fetchList(this, req, `${HOME}/library/searchQuick.php`);
      }
      const doc = await fetchDoc(this, `${HOME}/`);
      const formEl = doc.selectFirst('form[action*="searchQuick"]');
      if (!formEl) {
        throw Jmlis.error('PARSE', '站点搜索入口不可用');
      }
      const form = {};
      for (const input of formEl.select('input[name]')) {
        form[input.attr('name')] = input.attr('value') || '';
      }
      form.q = String(req.keyword || '');
      return fetchList(this, req, `${HOME}/library/searchQuick.php`, form);
    },

    async detail(value) {
      const id = idValue(value);
      const url = `${HOME}/${id}`;
      const doc = await fetchDoc(this, url);
      const h1 = doc.selectFirst('h1');
      const title = h1 ? h1.text() : '';
      if (!title) {
        throw Jmlis.error('NOT_FOUND', '小说不存在');
      }
      const chapters = [];
      const seen = new Set();
      for (const a of doc.select('a[href]')) {
        const u = safeOrNull(a.attr('href'), url);
        if (!u) continue;
        const cid = u.pathname.slice(1);
        if (
          cid.startsWith(`${id}/`) &&
          /^\d+$/.test(cid.slice(id.length + 1)) &&
          !seen.has(cid)
        ) {
          seen.add(cid);
          chapters.push({ id: cid, title: a.text() });
        }
      }
      const authorMeta = doc.selectFirst('meta[name="author"]');
      const authors = [];
      const authorSeen = new Set();
      const metaAuthor = authorMeta ? Jmlis.utils.collapseWhitespace(authorMeta.attr('content')) : '';
      if (metaAuthor) {
        authorSeen.add(metaAuthor.toLowerCase());
        authors.push(metaAuthor);
      }
      for (const a of doc.select('a[href^="/a/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || authorSeen.has(name.toLowerCase())) continue;
        authorSeen.add(name.toLowerCase());
        authors.push(name);
      }
      const descMeta = doc.selectFirst('meta[name="description"]');
      const description =
        (descMeta ? Jmlis.utils.collapseWhitespace(descMeta.attr('content')) : '') ||
        extractSummary(doc);
      const category = extractField(doc, 'Genre');
      const uploaded =
        extractField(doc, 'Updated') ||
        extractField(doc, 'Concluded') ||
        extractField(doc, 'Posted');
      const tags = [];
      const tagSeen = new Set();
      const tagsRaw = extractField(doc, 'Tags');
      if (tagsRaw) {
        for (const t of tagsRaw.split(',')) {
          const name = Jmlis.utils.collapseWhitespace(t);
          if (!name || tagSeen.has(name.toLowerCase())) continue;
          tagSeen.add(name.toLowerCase());
          tags.push(name);
        }
      }
      for (const a of doc.select('a[href*="/stories/bytag/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || tagSeen.has(name.toLowerCase())) continue;
        tagSeen.add(name.toLowerCase());
        tags.push(name);
      }
      const out = {
        id,
        title,
        cover: '',
        url,
        language: 'en',
        mediaType: 'novel',
        authors,
        chapters: chapters.length ? chapters : null,
        singleChapterId: chapters.length ? null : id,
        description,
        category,
        uploaded,
        tags,
      };
      if (authors.length) {
        out.authorSearch = { keyword: authors[0] };
      }
      return out;
    },

    async textChapter(value, chapterId) {
      const id = idValue(value);
      const cid = chapterId && chapterId !== '_' ? idValue(chapterId) : id;
      if (cid !== id && !cid.startsWith(`${id}/`)) {
        throw Jmlis.error('NOT_FOUND', '章节编号无效');
      }
      const doc = await fetchDoc(this, `${HOME}/${cid}`);
      const notices = doc
        .select('.notice, .fadeout, #login-required')
        .map((n) => n.text())
        .join(' ');
      if (LOGIN_HINT_RE.test(notices)) {
        throw Jmlis.error('LOGIN_REQUIRED', '小说正文需要账号或站点权限');
      }
      const paragraphs = Jmlis.html.paragraphs(doc, 'article');
      if (!paragraphs.length) {
        throw Jmlis.error('LOGIN_REQUIRED', '小说正文为空或受限');
      }
      const titleEl = doc.selectFirst('h2, h1');
      return {
        title: titleEl ? titleEl.text() : cid,
        paragraphs,
      };
    },

    async checkAccount() {
      const doc = await fetchDoc(this, `${HOME}/`);
      const logoutLink = doc.selectFirst('a[href*="logout.php"], a[href*="act=logout"], a[title="Log Out"], a[title="Logout"]');
      if (logoutLink) {
        const userEl = doc.selectFirst('a[href*="/sol-secure/user/profile"], a[href*="/user/"], .username');
        const username = userEl ? Jmlis.utils.collapseWhitespace(userEl.text()) : '';
        return username ? { loggedIn: true, username } : { loggedIn: true };
      }
      return { loggedIn: false };
    },

    async logout() {
      try {
        await this.http.get(`${HOME}/sol-secure/logout.php`);
      } catch (_) {}
      try {
        const raw = await this.cookies.get(`${HOME}/`);
        const names = raw && typeof raw === 'object'
          ? Object.keys(raw)
          : String(raw || '').split(';').map((p) => p.split('=')[0].trim()).filter(Boolean);
        for (const name of names) {
          try { await this.cookies.remove(`${HOME}/`, name); } catch (_) {}
        }
      } catch (_) {}
      try {
        await this.cookies.clear();
      } catch (_) {}
      return { ok: true };
    },
  });
})();
