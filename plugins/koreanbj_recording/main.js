(() => {
  const BASE = 'https://ww1.koreanbj.club';
  const ID_RE = /^[A-Za-z0-9%._~-]{1,220}$/;
  const EMBED_HOST = 'io12379storege.xyz';

  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_LOOKUP = {};
  for (let i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charAt(i)] = i;

  function base64DecodeLatin1(input) {
    const clean = String(input || '').replace(/[^A-Za-z0-9+/=]/g, '');
    const len = clean.length;
    if (!len) return '';
    let out = '';
    for (let i = 0; i < len; i += 4) {
      const c1 = clean.charAt(i);
      const c2 = clean.charAt(i + 1);
      const c3 = clean.charAt(i + 2);
      const c4 = clean.charAt(i + 3);
      const e1 = B64_LOOKUP[c1];
      const e2 = B64_LOOKUP[c2];
      const e3 = c3 === '=' || !c3 ? 64 : B64_LOOKUP[c3];
      const e4 = c4 === '=' || !c4 ? 64 : B64_LOOKUP[c4];
      if (e1 === undefined || e2 === undefined) throw new Error('Invalid base64');
      out += String.fromCharCode((e1 << 2) | (e2 >> 4));
      if (e3 !== 64 && e3 !== undefined) {
        out += String.fromCharCode(((e2 & 15) << 4) | (e3 >> 2));
      }
      if (e4 !== 64 && e4 !== undefined) {
        out += String.fromCharCode(((e3 & 3) << 6) | e4);
      }
    }
    return out;
  }

  function decodeUtf8FromLatin1(latin1) {
    try {
      const escaped = Array.from(latin1, (ch) => {
        const code = ch.charCodeAt(0) & 0xff;
        return '%' + code.toString(16).padStart(2, '0');
      }).join('');
      return decodeURIComponent(escaped);
    } catch (_) {
      return latin1;
    }
  }

  function isPublicHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') || h.includes(':')) return false;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    return h.includes('.');
  }

  function validId(value) {
    const id = String(value || '');
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '录播不存在');
    return id;
  }

  function safeSiteUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const u = Jmlis.url.parse(raw, BASE + '/');
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port ||
        !/(^|\.)koreanbj\.club$/i.test(u.hostname)) {
      return null;
    }
    return u;
  }

  function publicHttpsUrl(value, base) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const u = Jmlis.url.parse(raw, base || (BASE + '/'));
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) {
      return null;
    }
    if (!isPublicHostname(u.hostname)) return null;
    return u;
  }

  function rawScriptText(node) {
    if (!node) return '';
    const raw = node.__raw;
    if (raw && Array.isArray(raw.c)) {
      let out = '';
      for (let i = 0; i < raw.c.length; i++) {
        if (typeof raw.c[i] === 'string') out += raw.c[i];
      }
      return out;
    }
    return '';
  }

  function formatDuration(raw) {
    const s = Jmlis.utils.collapseWhitespace(raw || '');
    if (!s) return '';
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(s);
    if (m && (m[1] || m[2] || m[3])) {
      const h = Number(m[1] || 0);
      const min = Number(m[2] || 0);
      const sec = Number(m[3] || 0);
      const mm = String(min).padStart(2, '0');
      const ss = String(sec).padStart(2, '0');
      return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
    }
    return /^\d{1,3}:\d{2}(?::\d{2})?$/.test(s) ? s : '';
  }

  function parseCount(text) {
    const raw = String(text || '').trim();
    if (!raw) return 0;
    const n = Jmlis.utils.parseCount(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function normalizeQuality(label, fallback) {
    const m = String(label || '').match(/(\d{3,4})\s*p?/i);
    return m ? m[1] : fallback;
  }

  function hasClass(node, cls) {
    if (!node || typeof node === 'string' || !node.a) return false;
    return (' ' + String(node.a['class'] || '').replace(/\s+/g, ' ').trim() + ' ').includes(' ' + cls + ' ');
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

  function astText(node, preserveLines) {
    const out = [];
    const blockTags = { p: true, div: true, li: true, blockquote: true, pre: true };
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
      if (preserveLines && tag === 'br') {
        out.push('\n');
        return;
      }
      const isBlock = preserveLines && blockTags[tag];
      if (isBlock) out.push('\n');
      const ch = n.c;
      if (ch) {
        for (let i = 0; i < ch.length; i++) walk(ch[i]);
      }
      if (isBlock) out.push('\n');
    }
    walk(node);
    if (!preserveLines) return Jmlis.utils.collapseWhitespace(out.join(''));
    return out
      .join('')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function pagePath(path, page) {
    if (page <= 1) return path;
    const u = Jmlis.url.parse(path, BASE + '/');
    if (!u) return path;
    u.searchParams.delete('paged');
    const p = u.pathname.replace(/\/$/, '') + '/page/' + page + '/';
    return p + u.search;
  }

  function parseCard(article) {
    const anchor = article && article.selectFirst('a[href*="/video/"]');
    const image = article && article.selectFirst('.post-thumbnail img');
    if (!anchor || !image) return null;
    const url = safeSiteUrl(anchor.attr('href'));
    const cover = publicHttpsUrl(image.attr('data-src') || image.attr('data-original') || image.attr('src'));
    const match = url && url.pathname.match(/^\/video\/([^/]+)\/?$/);
    const titleEl = article.selectFirst('.entry-header');
    const title = Jmlis.utils.collapseWhitespace(anchor.attr('title') || (titleEl ? titleEl.text() : ''));
    if (!url || !cover || !match || !title || /placeholder\.png$/i.test(cover.pathname)) return null;
    const durEl = article.selectFirst('.duration');
    const duration = durEl ? formatDuration(durEl.text()) : '';
    const viewsEl = article.selectFirst('.views');
    const views = viewsEl ? parseCount(viewsEl.text()) : 0;
    const item = {
      id: match[1],
      title,
      cover: cover.href,
      coverAspect: 16 / 9,
      url: url.href,
      mediaType: 'video',
    };
    if (duration) item.duration = duration;
    if (views > 0) item.views = views;
    return item;
  }

  async function fetchText(ctx, path) {
    const res = await ctx.http.get(BASE + path, {
      timeout: 20000,
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: BASE + '/' },
    });
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '录播请求失败', { statusCode: res.status });
    }
    if (!res.body || res.body.length > 4 * 1024 * 1024) {
      throw Jmlis.error('PARSE', '录播数据无效');
    }
    return res.body;
  }

  async function fetchList(ctx, path, page) {
    const doc = await Jmlis.html.parse(await fetchText(ctx, pagePath(path, page)));
    const items = doc.select('article.loop-video').map(parseCard).filter(Boolean);
    const titleEl = doc.selectFirst('title');
    const sitePage = Boolean(doc.selectFirst('#searchform, .videos-list, article.loop-video')) &&
      /korean\s*bj/i.test(titleEl ? titleEl.text() : '');
    if (sitePage && path.startsWith('/?s=') && doc.selectFirst('#searchform') &&
        doc.selectFirst('body.search-no-results, .no-results')) {
      const noRes = doc.selectFirst('.no-results') || doc.selectFirst('body');
      if (noRes && /nothing found|no results|검색 결과가 없/i.test(noRes.text())) {
        return { items: [], page, hasNext: false };
      }
    }
    if (!sitePage || (!items.length && page === 1)) {
      throw Jmlis.error('PARSE', '录播数据无效');
    }
    const hasNext = Boolean(doc.selectFirst('link[rel="next"], .pagination a.next, a.next.page-numbers'));
    return { items, page, hasNext: hasNext && items.length > 0 };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'koreanbj_recording',
    name: 'KoreanBJ.club 录播',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'recording',
    language: 'ko',
    color: '#8d2738',
    description: '韩国主播录播，支持热门、分页、搜索与原生播放',
    homepage: 'https://ww1.koreanbj.club/',
    domains: ['koreanbj.club', 'io12379storege.xyz'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: 'https://ww1.koreanbj.club/' },
    idPattern: '^[A-Za-z0-9%._~-]{1,220}$',
    linkPatterns: ['koreanbj\\.club/video/([^/?#]+)'],
    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'popular', label: '热门', layout: 'grid', pagination: 'paged' },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'paged' },
    ],
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'latest',
        options: [
          { value: 'latest', label: '最新' },
          { value: 'most-viewed', label: '最多观看' },
          { value: 'longest', label: '时长' },
        ],
      },
    ],

    async feed(key, req = {}) {
      if (key !== 'popular' && key !== 'latest') {
        throw Jmlis.error('CONFIG', '录播数据无效');
      }
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const path = key === 'popular' ? '/?filter=most-viewed' : '/?filter=latest';
      return fetchList(this, path, page);
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim().slice(0, 80);
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const sort = String((req && req.filters && req.filters.sort) || 'latest');
      if (sort !== 'latest' && sort !== 'most-viewed' && sort !== 'longest') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const params = new URLSearchParams({ s: keyword, filter: sort });
      return fetchList(this, '/?' + params.toString(), page);
    },

    async detail(value) {
      const id = validId(value);
      const url = BASE + '/video/' + id + '/';
      const doc = await Jmlis.html.parse(await fetchText(this, '/video/' + id + '/'));
      const h1 = doc.selectFirst('h1');
      const title = Jmlis.utils.collapseWhitespace(h1 ? h1.text() : '');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const cover = publicHttpsUrl(ogImg ? ogImg.attr('content') : '');
      if (!title || !cover) throw Jmlis.error('NOT_FOUND', '录播不存在');
      const durEl = doc.selectFirst('[itemprop="duration"], .duration');
      const duration = formatDuration(durEl ? (durEl.attr('content') || durEl.text()) : '');
      const viewsEl = doc.selectFirst('#video-views .count, .video-views, .views, [itemprop="interactionCount"]');
      const views = viewsEl ? parseCount(viewsEl.attr('content') || viewsEl.text()) : 0;
      const descEl = doc.selectFirst('.video-description, [itemprop="description"], meta[property="og:description"]');
      const description = descEl
        ? Jmlis.utils.collapseWhitespace(descEl.attr('content') || descEl.text() || '')
        : '';
      const uploadEl = doc.selectFirst('meta[itemprop="uploadDate"], .video-date time, time[datetime], .video-date');
      const uploaded = uploadEl
        ? Jmlis.utils.collapseWhitespace(uploadEl.attr('content') || uploadEl.attr('datetime') || uploadEl.text() || '')
        : '';
      const authorSeen = new Set();
      const authors = [];
      for (const a of doc.select('.video-actors a, .video-author a, .actors a, .performers a, a[rel="author"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || authorSeen.has(name.toLowerCase())) continue;
        authorSeen.add(name.toLowerCase());
        authors.push(name);
      }
      const seenTags = new Set();
      const tags = [];
      for (const node of doc.select('.tags-list a')) {
        const name = Jmlis.utils.collapseWhitespace(node.text());
        if (!name || seenTags.has(name)) continue;
        seenTags.add(name);
        tags.push({ name, keyword: name });
      }
      const relatedSeen = new Set([id]);
      const related = [];
      for (const card of doc.select('.related-videos article.loop-video, .under-video-block article.loop-video, article.loop-video')) {
        const item = parseCard(card);
        if (item && !relatedSeen.has(item.id)) {
          relatedSeen.add(item.id);
          related.push(item);
        }
      }
      const result = {
        id,
        title,
        url,
        cover: cover.href,
        coverAspect: 16 / 9,
        mediaType: 'video',
        description,
        authors,
        related,
        chapters: null,
      };
      if (authors.length) {
        result.author = { name: authors[0], search: { keyword: authors[0] } };
        result.authorSearch = { keyword: authors[0] };
      }
      if (views > 0) {
        result.views = views;
        result.stats = { views };
      }
      if (uploaded) result.uploaded = uploaded;
      if (duration) result.duration = duration;
      if (tags.length) result.tags = [{ namespace: 'tag', label: '标签', tags }];
      return result;
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (req && req.sort && req.sort !== 'default') {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      if (page > 1) return { items: [], page, hasNext: false };
      const doc = await Jmlis.html.parse(await fetchText(this, '/video/' + id + '/'));
      const area = doc.selectFirst('#comments');
      if (!area || !area.__raw) return { items: [], page, hasNext: false };

      const map = new Map();
      const rootItems = [];

      function walkComments(node, parentCommentId) {
        if (!node || typeof node === 'string') return;
        let nextParent = parentCommentId;
        if (node.t === 'li' && hasClass(node, 'comment') && node.a && node.a.id) {
          const m = /^comment-(\d+)$/.exec(String(node.a.id));
          if (m) {
            const cid = m[1];
            const article = (node.c || []).find((c) => c && typeof c === 'object' && c.t === 'article');
            if (article && !map.has(cid)) {
              const contentNode = astFindFirst(article, (n) => hasClass(n, 'comment-content'));
              const body = contentNode ? astText(contentNode, true) : '';
              if (body) {
                const fnNode = astFindFirst(article, (n) => hasClass(n, 'fn'));
                const avatarNode = astFindFirst(article, (n) => n.t === 'img' && hasClass(n, 'avatar'))
                  || (() => {
                    const wrap = astFindFirst(article, (n) => hasClass(n, 'avatar'));
                    return wrap ? astFindFirst(wrap, (n) => n.t === 'img') : null;
                  })();
                const timeNode = astFindFirst(article, (n) => n.t === 'time');
                const avatarUrl = avatarNode && avatarNode.a ? publicHttpsUrl(avatarNode.a.src || '') : null;
                const entry = {
                  id: cid,
                  author: {
                    name: fnNode ? astText(fnNode, false) : '',
                    avatar: avatarUrl ? avatarUrl.href : '',
                  },
                  body,
                  date: timeNode && timeNode.a ? String(timeNode.a.datetime || '') : '',
                  likes: 0,
                  replyCount: 0,
                  repliesAvailable: false,
                  replies: [],
                };
                if (parentCommentId) entry.parentId = parentCommentId;
                map.set(cid, entry);
              }
            }
            nextParent = cid;
          }
        }
        const ch = node.c;
        if (!ch) return;
        for (let i = 0; i < ch.length; i++) {
          walkComments(ch[i], nextParent);
        }
      }

      walkComments(area.__raw, '');
      for (const item of map.values()) {
        const parent = item.parentId ? map.get(item.parentId) : null;
        if (parent) parent.replies.push(item);
        else rootItems.push(item);
      }
      for (const item of map.values()) {
        item.replyCount = item.replies.length;
        item.repliesAvailable = item.replies.length > 0;
      }
      if (!rootItems.length) return { items: [], page, hasNext: false };
      const requestedParent = req && req.parentId ? String(req.parentId) : '';
      return {
        items: requestedParent ? ((map.get(requestedParent) && map.get(requestedParent).replies) || []) : rootItems,
        page,
        hasNext: false,
      };
    },

    async videos(value) {
      const id = validId(value);
      const detailUrl = BASE + '/video/' + id + '/';
      const detail = await Jmlis.html.parse(await fetchText(this, '/video/' + id + '/'));

      for (const source of detail.select('video#player source[src]')) {
        const media = publicHttpsUrl(source.attr('src'), detailUrl);
        if (media && /^\/videos\/[0-9]+\.mp4$/i.test(media.pathname)) {
          return [{ url: media.href, format: 'mp4', label: '原画', preferred: true, headers: { Referer: detailUrl } }];
        }
      }

      let embed = null;
      const candidates = [
        ...detail.select('iframe[src]').map((n) => n.attr('src')),
        ...detail.select('meta[itemprop="contentURL"]').map((n) => n.attr('content')),
      ];
      for (const raw of candidates) {
        const cand = publicHttpsUrl(raw, BASE + '/');
        if (!cand) continue;
        if ((cand.hostname === 'ww1.koreanbj.club' && cand.pathname === '/embed/player-6w.php' && cand.searchParams.has('token')) ||
            (cand.pathname === '/embed/kbj.php' && cand.searchParams.has('url'))) {
          embed = cand;
          break;
        }
      }
      if (!embed) {
        for (const script of detail.select('script:not([src])')) {
          const m = rawScriptText(script).match(/\.setAttribute\(\s*['"]src['"]\s*,\s*['"](https:\/\/io12379storege\.xyz\/e\/[a-z0-9]+\/)['"]\s*\)/i);
          if (m) {
            embed = publicHttpsUrl(m[1]);
            if (embed) break;
          }
        }
      }
      if (!embed) throw Jmlis.error('UNSUPPORTED', '录播暂无可用播放地址');

      const res = await this.http.get(embed.href, {
        timeout: 20000,
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: detailUrl },
      });
      if (res.status < 200 || res.status >= 300 || !res.body || res.body.length > 1024 * 1024) {
        throw Jmlis.error('HTTP', '录播请求失败', { statusCode: res.status });
      }
      const player = await Jmlis.html.parse(res.body);

      if (embed.hostname === EMBED_HOST) {
        let config;
        try {
          const jsonEl = player.selectFirst('script[type="application/json"]');
          const envelope = JSON.parse(rawScriptText(jsonEl));
          if (!Array.isArray(envelope) || envelope.length !== 1 || typeof envelope[0] !== 'string' || envelope[0].length > 128 * 1024) {
            throw new Error('bad envelope');
          }
          const encoded = envelope[0]
            .replace(/[a-zA-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + (ch.toLowerCase() <= 'm' ? 13 : -13)))
            .replace(/@\$|\^\^|~@|%\?|\*~|!!|#&/g, '');
          const layer1 = base64DecodeLatin1(encoded);
          const shifted = Array.from(layer1, (ch) => String.fromCharCode((ch.charCodeAt(0) - 3) & 0xff)).reverse().join('');
          config = JSON.parse(decodeUtf8FromLatin1(base64DecodeLatin1(shifted)));
        } catch (_) {
          throw Jmlis.error('PARSE', '录播数据无效');
        }
        const media = publicHttpsUrl(config && config.source, embed.href);
        if (!media || !/\.m3u8$/i.test(media.pathname)) {
          throw Jmlis.error('UNSUPPORTED', '录播暂无可用播放地址');
        }
        return [{ url: media.href, quality: '0', format: 'hls', label: '原画', preferred: true, headers: { Referer: embed.href } }];
      }

      const scripts = player.select('script:not([src])')
        .map(rawScriptText)
        .filter((s) => /jwplayer\s*\(\s*["']player["']\s*\)\s*\.\s*setup\s*\(/.test(s))
        .join('\n');
      const out = [];
      const seen = new Set();
      const pushMedia = (rawFile, rawLabel, rawType) => {
        const media = publicHttpsUrl(String(rawFile || '').replace(/\\\//g, '/'), embed.href);
        if (!media || seen.has(media.href)) return;
        const typeLow = String(rawType || '').toLowerCase();
        const isMp4 = /^\/self\/data\/[A-Za-z0-9_-]+\.mp4$/i.test(media.pathname) || /\.mp4$/i.test(media.pathname) || typeLow === 'mp4';
        const isHls = /\.(?:m3u8|txt)$/i.test(media.pathname) || typeLow === 'hls' || typeLow === 'm3u8';
        if (!isMp4 && !isHls) return;
        seen.add(media.href);
        const label = String(rawLabel || '').trim() || '原画';
        out.push({
          url: media.href,
          quality: normalizeQuality(label, '0'),
          format: isHls ? 'hls' : 'mp4',
          label,
          headers: { Referer: detailUrl },
        });
      };
      const sourcesMatch = scripts.match(/\bsources\s*:\s*(\[[\s\S]*?\])/);
      if (sourcesMatch) {
        const arrText = sourcesMatch[1];
        let parsedSources = null;
        try {
          parsedSources = JSON.parse(arrText);
        } catch (_) {}
        if (Array.isArray(parsedSources)) {
          for (const s of parsedSources) {
            if (s && s.file) pushMedia(s.file, s.label, s.type);
          }
        } else {
          const objRe = /\{([^{}]+)\}/g;
          let om;
          while ((om = objRe.exec(arrText))) {
            const chunk = om[1];
            const fm = /\bfile\s*:\s*['"]([^'"]+)['"]/i.exec(chunk);
            if (!fm) continue;
            const lm = /\blabel\s*:\s*['"]([^'"]+)['"]/i.exec(chunk);
            const tm = /\btype\s*:\s*['"]([^'"]+)['"]/i.exec(chunk);
            pushMedia(fm[1], lm ? lm[1] : '', tm ? tm[1] : '');
          }
        }
      }
      if (!out.length) {
        const fileMatch = scripts.match(/\bfile\s*:\s*["']((?:https?:\\?\/\\?\/)[^"']+)["']/i);
        if (fileMatch) pushMedia(fileMatch[1], '原画', '');
      }
      if (!out.length) throw Jmlis.error('UNSUPPORTED', '录播暂无可用播放地址');
      out.sort((a, b) => {
        const qa = /^\d+$/.test(a.quality) ? Number(a.quality) : 0;
        const qb = /^\d+$/.test(b.quality) ? Number(b.quality) : 0;
        return qb - qa;
      });
      out[0].preferred = true;
      return out;
    },

    async webVideo(value) {
      return {
        url: BASE + '/video/' + validId(value) + '/',
        navigationDomains: ['koreanbj.club', 'io12379storege.xyz'],
      };
    },
  });
})();
