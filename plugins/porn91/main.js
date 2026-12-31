(() => {
  const BASE = 'https://91porn.com';
  const ORIGIN = 'https://91porn.com';
  const DOMAIN = '91porn.com';
  const ID_RE = /^[a-zA-Z0-9]{5,64}$/;
  const CATEGORY_SLUG_RE = /^[a-z0-9_-]{1,32}$/i;
  const CATEGORY_VALUE_RE = /^category=[a-z0-9_-]{1,32}&viewtype=basic(?:&m=-?\d+)?$/i;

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

  function exactSiteUrl(u) {
    return Boolean(
      u &&
      u.protocol === 'https:' &&
      String(u.hostname || '').toLowerCase() === DOMAIN &&
      !u.port &&
      !u.username &&
      !u.password &&
      !u.hash
    );
  }

  function parseSiteUrl(raw, base = BASE) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!exactSiteUrl(u)) return null;
    return u;
  }

  function mediaEntry(value) {
    const s = safeHttps(value, BASE);
    if (!s) return null;
    const u = Jmlis.url.parse(s, BASE);
    if (!u || !/\.(?:mp4|m3u8)$/i.test(u.pathname)) return null;
    return {
      url: u.href,
      format: /\.m3u8$/i.test(u.pathname) ? 'hls' : 'mp4',
    };
  }

  function parseQualityLabel(sourceEl, url) {
    const raw = [
      sourceEl ? sourceEl.attr('label') : '',
      sourceEl ? sourceEl.attr('res') : '',
      sourceEl ? sourceEl.attr('size') : '',
      url || '',
    ].join(' ');
    const m = /(?:^|[^\d])(2160|1440|1080|720|540|480|360|240)p?(?:[^\d]|$)/i.exec(raw);
    if (m) return { quality: `${m[1]}p`, label: `${m[1]}P` };
    if (/\.m3u8(?:[?#]|$)/i.test(String(url || ''))) return { quality: 'auto', label: 'HLS' };
    return { quality: 'auto', label: '原画' };
  }

  function validId(id) {
    const value = String(id || '').trim();
    if (!ID_RE.test(value)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return value;
  }

  function parseQueryPairs(search) {
    const pairs = [];
    const s = String(search || '').replace(/^\?/, '');
    if (!s) return pairs;
    for (const part of s.split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      let k = eq >= 0 ? part.slice(0, eq) : part;
      let v = eq >= 0 ? part.slice(eq + 1) : '';
      try { k = decodeURIComponent(k.replace(/\+/g, ' ')); } catch (_) {}
      try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (_) {}
      pairs.push([k, v]);
    }
    return pairs;
  }

  function sameListing(u, base, kind) {
    if (!u || !exactSiteUrl(u) || u.pathname !== base.pathname) return false;
    const keys = kind === 'search' ? ['search_type', 'search_id'] : ['category', 'm'];
    const uPairs = parseQueryPairs(u.search);
    return keys.every((k) => {
      const count = uPairs.filter(([pk]) => pk === k).length;
      return count <= 1 && u.searchParams.get(k) === base.searchParams.get(k);
    });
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

  function extractCommentBody(contentRaw, commentId, pageUrl) {
    const quotes = [];
    const out = [];
    const blockTags = { p: true, div: true, li: true, br: true };
    function shouldSkipLink(node) {
      if (node.t !== 'a') return false;
      const href = astAttr(node, 'href');
      if (/javascript:|comment_reply/i.test(href)) return true;
      const parsed = Jmlis.url.parse(href, pageUrl);
      if (
        parsed &&
        parsed.origin === BASE &&
        parsed.pathname === '/report.php' &&
        parsed.searchParams.get('COMID') === commentId
      ) {
        return true;
      }
      return false;
    }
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
      if (astHasClass(n, 'comment_quote')) {
        const qText = astText(n, false);
        if (qText) quotes.push(qText);
        return;
      }
      if (shouldSkipLink(n)) return;
      if (tag === 'br') {
        out.push('\n');
        return;
      }
      const isBlock = Boolean(blockTags[tag]);
      if (isBlock && out.length && out[out.length - 1] !== '\n') out.push('\n');
      const ch = n.c;
      if (ch) {
        for (let i = 0; i < ch.length; i++) walk(ch[i]);
      }
      if (isBlock && out.length && out[out.length - 1] !== '\n') out.push('\n');
    }
    walk(contentRaw);
    const main = out
      .join('')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const parts = quotes.map((q) => `> ${q}`);
    if (main) parts.push(main);
    return parts.join('\n').trim();
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();

    function walk(node, card) {
      if (!node || typeof node === 'string') return;
      const isCard = astHasClass(node, 'well') || astHasClass(node, 'thumbnail') || astHasClass(node, 'video-item');
      const nextCard = isCard ? node : card;

      if (node.t === 'a') {
        const href = astAttr(node, 'href');
        if (href && href.includes('view_video.php')) {
          const link = parseSiteUrl(href, BASE);
          const id = link ? link.searchParams.get('viewkey') : '';
          if (link && link.pathname === '/view_video.php' && ID_RE.test(id || '') && !seen.has(id)) {
            const container = nextCard || node;
            const img = astFindFirst(node, (n) => n.t === 'img') ||
              astFindFirst(container, (n) => n.t === 'img');
            const titleNode = astFindFirst(container, (n) => astHasClass(n, 'video-title'));
            const title = (titleNode ? astText(titleNode, false) : '') ||
              astAttr(node, 'title') ||
              (img ? astAttr(img, 'title') : '') ||
              (img ? astAttr(img, 'alt') : '') ||
              astText(node, false);

            let cover = '';
            if (img) {
              for (const k of ['data-src', 'data-original', 'data-lazy-src', 'src']) {
                const candidate = safeHttps(astAttr(img, k), BASE);
                if (candidate) {
                  cover = candidate;
                  break;
                }
              }
            }

            // 插入的推广卡会复用真实影片链接，但封面属于另一影片；必须在去重前排除。
            const playThumbNode = astFindFirst(container, (n) => astAttr(n, 'id').startsWith('playvthumb_'));
            const videoIdMatch = /playvthumb_(\d+)/.exec(playThumbNode ? astAttr(playThumbNode, 'id') : '');
            const coverIdMatch = /\/thumb\/(\d+)\./.exec(cover || '');
            const isPromoMismatch = Boolean(
              videoIdMatch && coverIdMatch && videoIdMatch[1] !== coverIdMatch[1]
            );

            if (!isPromoMismatch && title && title.trim() && cover) {
              seen.add(id);
              const durNode = astFindFirst(container, (n) => astHasClass(n, 'duration'));
              items.push({
                id,
                title: title.trim(),
                cover,
                coverAspect: 16 / 9,
                url: `${BASE}/view_video.php?viewkey=${id}`,
                duration: durNode ? astText(durNode, false) : '',
              });
            }
          }
        }
      }

      const ch = node.c;
      if (!ch) return;
      for (let i = 0; i < ch.length; i++) walk(ch[i], nextCard);
    }

    walk(doc.__raw, null);
    return items;
  }

  async function getPage(ctx, url) {
    const res = await ctx.http.get(url, { timeout: 30000 });
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `成人视频请求失败 (HTTP ${res.status})`, { statusCode: res.status });
    }
    const finalRaw = String(res.url || url);
    const finalUrlObj = Jmlis.url.parse(finalRaw, url);
    if (!exactSiteUrl(finalUrlObj)) {
      throw Jmlis.error('BLOCKED', '站点需要在浏览器中确认后访问');
    }
    const body = String(res.body || '');
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    const doc = await Jmlis.html.parse(body);
    if (
      !doc.selectFirst('a[href*="view_video.php"], #videodetails') &&
      (
        /at least 18 years|请确认您已满|請確認您已滿|cf-chl-|challenge-platform\/h\/[bg]\/orchestrate/i.test(body) ||
        doc.selectFirst('form#challenge-form, .g-recaptcha, .cf-turnstile')
      )
    ) {
      throw Jmlis.error('CONFIRM_REQUIRED', '站点需要在浏览器中确认后访问', { url });
    }
    return { html: body, doc, url: finalUrlObj.href };
  }

  async function listing(ctx, url, req = {}, kind = 'feed') {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const base = Jmlis.url.parse(url, BASE);
    const target = Jmlis.url.parse(url, BASE);
    if (!base || !target) throw Jmlis.error('CONFIG', '视频列表地址无效');
    if (page > 1) target.searchParams.set('page', String(page));
    if (req.cursor) {
      const next = parseSiteUrl(req.cursor, BASE);
      if (!sameListing(next, base, kind) || next.searchParams.get('page') !== String(page)) {
        throw Jmlis.error('CONFIG', '分页链接无效');
      }
    }
    const { doc, url: finalUrl } = await getPage(ctx, target.href);
    const actual = Jmlis.url.parse(finalUrl, BASE);
    if (!actual || /\/login(?:\.php)?\/?$/i.test(actual.pathname)) {
      throw Jmlis.error('LOGIN_REQUIRED', '需要登录');
    }
    if (!sameListing(actual, base, kind) || Number(actual.searchParams.get('page') || 1) !== page) {
      throw Jmlis.error('PARSE', '视频列表地址无效');
    }
    const items = parseCards(doc);
    if (!items.length) {
      const bodyEl = doc.selectFirst('body');
      const text = bodyEl ? bodyEl.text() : '';
      if (/搜索.{0,12}(?:太快|频繁|頻繁)|请稍后再试|too many requests|try again later/i.test(text)) {
        throw Jmlis.error('BLOCKED', '请求过于频繁，请稍后重试');
      }
      if (/请先登[录陆]|請先登入|please (?:log|sign) in to search/i.test(text)) {
        throw Jmlis.error('LOGIN_REQUIRED', '需要登录');
      }
      if (
        kind === 'search' &&
        /没有(?:找到|搜索到|搜到|相关视频|结果)|沒有(?:找到|搜尋到|相關影片|結果)|未找到|无搜索结果|no (?:matching )?(?:videos|results) (?:were )?found|(?:找到|共)\s*0\s*(?:个|条|部)/i.test(text)
      ) {
        return { items, page, hasNext: false };
      }
      throw Jmlis.error('PARSE', '站点返回了无效结果');
    }
    let cursor = null;
    for (const a of doc.select('a[href]')) {
      const u = parseSiteUrl(a.attr('href'), finalUrl);
      if (!u || u.pathname !== base.pathname || u.searchParams.get('page') !== String(page + 1)) continue;
      const uPairs = parseQueryPairs(u.search);
      const onlyPage = uPairs.every(([k]) => k === 'page');
      if (sameListing(u, base, kind) || onlyPage) {
        target.searchParams.set('page', String(page + 1));
        cursor = target.href;
        break;
      }
    }
    return { items, page, hasNext: Boolean(cursor), cursor };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'porn91',
    name: '91视频',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'zh',
    color: '#D81B60',
    description: '成人视频社区，支持推荐、分类、搜索、评论与原生/网页播放',
    homepage: BASE,
    domains: [DOMAIN],
    network: { mode: 'browser', vpnHint: true },
    account: {
      type: 'cookies',
      loginUrl: `${BASE}/login.php`,
      cookieUrl: `${BASE}/`,
    },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['91porn\\.com/view_video\\.php\\?(?:[^#]*&)?viewkey=([a-zA-Z0-9]{5,64})(?:&|#|$)'],
    idPattern: '^[a-zA-Z0-9]{5,64}$',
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
            default: 'category=rf&viewtype=basic',
            dynamic: true,
            options: [],
          },
        ],
      },
    ],
    searchHint: '搜索作品名或标签',

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') {
        return [];
      }
      const { doc } = await getPage(this, `${BASE}/v.php?category=rf&viewtype=basic`);
      const seen = new Set();
      const values = [];
      for (const a of doc.select('.navbar a[href], nav a[href]')) {
        const u = parseSiteUrl(a.attr('href'), BASE);
        const label = Jmlis.utils.collapseWhitespace(a.text());
        const cat = u ? (u.searchParams.get('category') || '') : '';
        if (!u || u.pathname !== '/v.php' || !CATEGORY_SLUG_RE.test(cat) || !label) continue;
        const params = { category: cat, viewtype: 'basic' };
        const mVal = u.searchParams.get('m');
        if (mVal && /^-?\d+$/.test(mVal)) params.m = mVal;
        const value = Jmlis.url.buildQuery(params);
        if (!seen.has(value)) {
          seen.add(value);
          values.push({ value, label });
        }
      }
      if (!values.length) throw Jmlis.error('PARSE', '分类列表解析失败');
      return values;
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const value = String((req.options && req.options.category) || 'category=rf&viewtype=basic');
        if (!CATEGORY_VALUE_RE.test(value)) throw Jmlis.error('CONFIG', '筛选参数无效');
        return listing(this, `${BASE}/v.php?${value}`, req, 'feed');
      }
      if (key !== 'recommend') throw Jmlis.error('CONFIG', '未知视频列表');
      return listing(this, `${BASE}/v.php?category=rf&viewtype=basic`, req, 'feed');
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      return listing(
        this,
        `${BASE}/search_result.php?search_type=search_videos&search_id=${encodeURIComponent(keyword)}`,
        req,
        'search'
      );
    },

    async detail(value) {
      const id = validId(value);
      const url = `${BASE}/view_video.php?viewkey=${id}`;
      const { html, doc } = await getPage(this, url);
      const meta = (key) => {
        const el = doc.selectFirst(`meta[property="og:${key}"]`);
        return el ? el.attr('content').trim() : '';
      };
      const titleEl = doc.selectFirst('#videodetails > h4, #videodetails h4, #videodetails h1');
      const title = Jmlis.utils.collapseWhitespace(
        (titleEl ? titleEl.text() : '') || (doc.selectFirst('video') ? meta('title') : '')
      );
      const videoPosterEl = doc.selectFirst('video[poster]');
      const cover = safeHttps(
        (videoPosterEl ? videoPosterEl.attr('poster') : '') ||
        (doc.selectFirst('#videodetails') ? meta('image') : ''),
        BASE
      );
      if (!title || !cover) throw Jmlis.error('PARSE', '成人视频详情解析失败');
      const descEl = doc.selectFirst('#v_desc');
      const authorLinkEl = doc.selectFirst('#videodetails-content a[href*="UID="]');
      const authorTitleEl = authorLinkEl ? (authorLinkEl.selectFirst('.title') || authorLinkEl) : null;
      const author = authorTitleEl ? Jmlis.utils.collapseWhitespace(authorTitleEl.text()) : '';
      const authorUrl = authorLinkEl ? parseSiteUrl(authorLinkEl.attr('href'), BASE) : null;
      const authorUid = authorUrl ? (authorUrl.searchParams.get('UID') || '').trim() : '';

      const detailsContainer = doc.selectFirst('#videodetails-content, #videodetails');
      const detailsText = detailsContainer ? detailsContainer.text() : '';
      const durMatch = /(?:时长|長度|长度|Duration)\s*[:：]?\s*(\d+:\d+(?::\d+)?)/i.exec(detailsText);
      const duration = durMatch ? durMatch[1] : '';
      const dateMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(detailsText);
      const uploaded = dateMatch ? dateMatch[1] : '';
      const viewsMatch = /(?:查看|观看|觀看|热度|熱度|Views?)\s*[:：]?\s*([\d,.]+[kKmMwW万萬]?)/i.exec(detailsText);
      const views = viewsMatch ? Jmlis.utils.parseCount(viewsMatch[1]) : undefined;
      const likesMatch = /(?:点赞|點讚|收藏|喜欢|喜歡|Favorites?|Likes?)\s*[:：]?\s*([\d,.]+[kKmMwW万萬]?)/i.exec(detailsText);
      const likes = likesMatch ? String(likesMatch[1]).replace(/,/g, '') : undefined;

      const tags = [];
      const seenTags = new Set();
      const addTag = (raw) => {
        const name = Jmlis.utils.collapseWhitespace(String(raw || ''));
        if (name && name.length <= 64 && !seenTags.has(name)) {
          seenTags.add(name);
          tags.push({ name, keyword: name });
        }
      };
      for (const a of doc.select('#videodetails-content a[href*="search_id="], #videodetails-content a[href*="search_type="], .video-info-span a[href*="search_id="]')) {
        addTag(a.text());
      }
      if (!tags.length) {
        const kwMeta = doc.selectFirst('meta[name="keywords"]');
        if (kwMeta) {
          for (const part of String(kwMeta.attr('content') || '').split(',')) addTag(part);
        }
      }

      const stats = {};
      if (Number.isFinite(views) && views >= 0) stats.views = views;
      if (likes !== undefined) stats.likes = likes;
      const detailObj = {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url,
        description: descEl ? descEl.text() : '',
        authors: author ? [author] : [],
        uploader: author,
        duration,
        uploaded,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
        singleChapterId: id,
        related: parseCards(doc).filter((item) => item.id !== id),
      };
      if (Number.isFinite(views) && views >= 0) detailObj.views = views;
      if (likes !== undefined) detailObj.likes = likes;
      if (Object.keys(stats).length) detailObj.stats = stats;
      if (author) {
        detailObj.authorSearch = { keyword: author };
        const profile = { name: author, search: { keyword: author } };
        if (authorUid) profile.handle = authorUid;
        detailObj.author = profile;
      }
      if (!detailObj.duration) {
        const fallbackDur = /<span[^>]*class=["'][^"']*duration[^"']*["'][^>]*>([^<]+)<\/span>/i.exec(html);
        if (fallbackDur) detailObj.duration = Jmlis.utils.collapseWhitespace(fallbackDur[1]);
      }
      return detailObj;
    },

    async comments(value, req = {}) {
      const work = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId != null && String(req.parentId).trim() !== '') {
        return { items: [], page, hasNext: false };
      }
      const url = `${BASE}/view_video.php?viewkey=${work}`;
      const detail = await getPage(this, url);
      const vidMatch = /show_comments2\.php\?VID=(\d+)/.exec(detail.html);
      let vid = vidMatch ? vidMatch[1] : '';
      if (!vid) {
        for (const el of detail.doc.select('[id="VID"]')) {
          const t = el.text();
          if (/^\d+$/.test(t)) {
            vid = t;
            break;
          }
        }
      }
      const maxPageMatch = /max_page\s*:\s*(\d+)/.exec(detail.html);
      const maxPage = maxPageMatch ? Number(maxPageMatch[1]) : NaN;
      const totalMatch = /(?:共\s*([\d,]+)\s*(?:条|個|个)?\s*(?:评论|評論|留言))|(([\d,]+)\s*comments?\b)/i.exec(detail.html);
      const parsedTotal = totalMatch
        ? Number((totalMatch[1] || totalMatch[3] || '').replace(/,/g, ''))
        : NaN;
      const total = Number.isFinite(parsedTotal) && parsedTotal >= 0 ? parsedTotal : undefined;
      if (!vid) return { items: [], page, hasNext: false, total };

      const res = this.http.ensureOk(await this.http.get(`${BASE}/show_comments2.php`, {
        params: { VID: vid, start: page, comment_per_page: 20 },
        headers: { Referer: url },
        timeout: 30000,
      }));
      const doc = await Jmlis.html.parse(String(res.body || ''));
      const items = [];
      const seen = new Set();
      for (const row of doc.select('.comment-divider')) {
        const content = row.selectFirst('.comment-body[id]');
        if (!content) continue;
        const idMatch = /^comment_format_(\d+)$/.exec(content.attr('id'));
        if (!idMatch || seen.has(idMatch[1])) continue;
        const cid = idMatch[1];
        const body = extractCommentBody(content.__raw, cid, url);
        if (!body) continue;
        const authorEl = row.selectFirst('td > a');
        const rowText = row.text();
        const dateEl = row.selectFirst('.comment-date, .comment_time, .time, .date, span.small');
        const dateText = dateEl ? Jmlis.utils.collapseWhitespace(dateEl.text()) : '';
        const dateMatch = /(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?|\d+\s*(?:秒|分钟|分鐘|小时|小時|天|周|週|月|年|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s*(?:前|ago))/i.exec(dateText || rowText);
        const likeEl = row.selectFirst('.comment_vote, .comment-vote, .likes, .vote-count, a[href*="vote"]');
        const likeVal = likeEl ? (parseInt(String(likeEl.text()).replace(/[^\d]/g, ''), 10) || 0) : 0;
        seen.add(cid);
        items.push({
          id: cid,
          author: {
            name: (authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '') || '匿名',
            avatar: '',
          },
          body,
          date: dateMatch ? Jmlis.utils.collapseWhitespace(dateMatch[1]) : '',
          likes: Math.max(0, likeVal),
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        });
      }
      if (doc.selectFirst('.comment-body') && !items.length) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      if (!items.length && !(Number.isFinite(maxPage) && page > maxPage)) {
        return { items: [], page, hasNext: false, total };
      }
      let previous = [];
      if (req.cursor) {
        let state;
        try { state = JSON.parse(String(req.cursor)); } catch (_) {}
        if (!state || state.work !== work || state.page !== page || !Array.isArray(state.ids)) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
        previous = state.ids;
      }
      const fresh = items.filter((item) => !previous.includes(item.id));
      const hasNext = fresh.length > 0 && Number.isFinite(maxPage) && page < maxPage;
      return {
        items: fresh,
        page,
        hasNext,
        total,
        cursor: hasNext ? JSON.stringify({ work, page: page + 1, ids: [...previous, ...fresh.map((x) => x.id)] }) : null,
      };
    },

    async videos(value) {
      const referer = `${BASE}/view_video.php?viewkey=${validId(value)}`;
      const { html, doc } = await getPage(this, referer);
      const out = [];
      const seen = new Set();
      const pushCandidate = (rawUrl, sourceEl) => {
        const entry = mediaEntry(rawUrl);
        if (!entry || seen.has(entry.url)) return;
        seen.add(entry.url);
        const qInfo = parseQualityLabel(sourceEl, entry.url);
        out.push({
          quality: qInfo.quality,
          label: qInfo.label,
          format: entry.format,
          url: entry.url,
          headers: { Referer: referer },
        });
      };

      const strencodeRe = /document\.write\(\s*strencode2\(\s*["']((?:%[0-9a-f]{2})+)["']\s*\)\s*\)/gi;
      let sm;
      while ((sm = strencodeRe.exec(html)) !== null) {
        if (sm[1].length > 32768) continue;
        const decoded = sm[1].replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        const decodedDoc = await Jmlis.html.parse(decoded);
        for (const el of decodedDoc.select('source[src]')) {
          pushCandidate(el.attr('src'), el);
        }
        for (const el of decodedDoc.select('video[src]')) {
          pushCandidate(el.attr('src'), el);
        }
      }

      for (const el of doc.select('video source[src], source[src]')) {
        pushCandidate(el.attr('src'), el);
      }
      for (const el of doc.select('video[src]')) {
        pushCandidate(el.attr('src'), el);
      }

      if (!out.length) {
        throw Jmlis.error('UNSUPPORTED', '此影片没有可用的播放地址');
      }
      out[0].preferred = true;
      return out;
    },

    async webVideo(value) {
      return {
        url: `${BASE}/view_video.php?viewkey=${validId(value)}`,
        navigationDomains: [DOMAIN],
      };
    },

    async checkAccount() {
      try {
        const cookieStr = (this.cookies && await this.cookies.get(`${BASE}/`)) || '';
        if (!cookieStr || !String(cookieStr).trim()) {
          return { loggedIn: false };
        }
        const { doc } = await getPage(this, `${BASE}/`);
        const logoutEl = doc.selectFirst('a[href*="logout.php"]');
        if (!logoutEl) return { loggedIn: false };
        const profileEl = doc.selectFirst('a[href*="my_profile"], a[href*="uprofile.php"]');
        const username = profileEl ? Jmlis.utils.collapseWhitespace(profileEl.text()) : '';
        return { loggedIn: true, username: username || undefined };
      } catch (_) {
        return { loggedIn: false };
      }
    },

    async logout() {
      if (this.cookies && typeof this.cookies.clear === 'function') {
        await this.cookies.clear();
      }
      return { ok: true };
    },
  });
})();
