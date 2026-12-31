(() => {
  'use strict';

  const BASE = 'https://gelbooru.com';
  const PAGE_SIZE = 42;

  const ratingValues = [
    { value: '', label: '全部' },
    { value: 'general', label: 'General' },
    { value: 'sensitive', label: 'Sensitive' },
    { value: 'questionable', label: 'Questionable' },
    { value: 'explicit', label: 'Explicit' },
  ];

  function validId(v) {
    const id = String(v == null ? '' : v).trim();
    if (!/^\d{1,12}$/.test(id)) throw Jmlis.error('NOT_FOUND', '图片编号无效');
    return id;
  }

  function isIpHost(host) {
    const h = String(host || '').toLowerCase();
    if (!h) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h.indexOf(':') >= 0 || /^\[.*\]$/.test(h)) return true;
    return false;
  }

  function siteUrl(v) {
    if (typeof v !== 'string' || !v.trim()) return null;
    const u = Jmlis.url.parse(v.trim(), BASE + '/');
    if (!u) return null;
    if (u.protocol !== 'https:') return null;
    if (u.port && u.port !== '443') return null;
    if (isIpHost(u.hostname)) return null;
    if (u.hostname !== 'gelbooru.com' && !u.hostname.endsWith('.gelbooru.com')) return null;
    return u;
  }

  function safeHttpsUrl(v, baseUrl) {
    if (typeof v !== 'string' || !v.trim()) return '';
    const u = Jmlis.url.parse(v.trim(), baseUrl || BASE + '/');
    if (!u || u.protocol !== 'https:') return '';
    if (u.port && u.port !== '443') return '';
    if (isIpHost(u.hostname)) return '';
    return u.href;
  }

  const TAG_NAMESPACE_MAP = [
    ['artist', '画师', 'tag-type-artist'],
    ['copyright', '作品', 'tag-type-copyright'],
    ['character', '角色', 'tag-type-character'],
    ['metadata', '元数据', 'tag-type-metadata'],
    ['tag', '标签', 'tag-type-general'],
  ];

  function parseTagSidebar(doc) {
    const root = doc.selectFirst('#tag-sidebar, .tag-list');
    const groups = { artist: [], copyright: [], character: [], metadata: [], tag: [] };
    const seen = new Set();
    const statLines = [];
    let uploaded = '';
    let score = null;
    let source = '';

    if (root) {
      for (const li of root.select('li')) {
        const cls = String(li.attr('class') || '');
        let ns = null;
        for (const [key, , clsName] of TAG_NAMESPACE_MAP) {
          if (new RegExp('\\b' + clsName + '\\b').test(cls)) {
            ns = key;
            break;
          }
        }
        if (ns) {
          const links = li.select('a[href]');
          let tagLink = null;
          for (const a of links) {
            const href = String(a.attr('href') || '');
            const text = Jmlis.utils.collapseWhitespace(a.text());
            if (!text || text === '?' || text === '+' || text === '-') continue;
            if (/tags=/.test(href)) {
              tagLink = a;
              break;
            }
          }
          if (!tagLink) continue;
          const label = Jmlis.utils.collapseWhitespace(tagLink.text());
          let keyword = '';
          const hrefUrl = Jmlis.url.parse(String(tagLink.attr('href') || ''), BASE + '/');
          if (hrefUrl && hrefUrl.searchParams.get('tags')) {
            keyword = String(hrefUrl.searchParams.get('tags')).trim();
          }
          if (!keyword) keyword = label.replace(/\s+/g, '_');
          const dedup = ns + ':' + keyword;
          if (!seen.has(dedup)) {
            seen.add(dedup);
            groups[ns].push({ name: label, keyword });
          }
          continue;
        }
        const text = Jmlis.utils.collapseWhitespace(li.text());
        if (!text) continue;
        const postedM = /^Posted:\s*(.+)$/i.exec(text);
        if (postedM && !uploaded) {
          uploaded = postedM[1].trim();
          statLines.push(text);
          continue;
        }
        const scoreM = /^Score:\s*(-?\d+)/i.exec(text);
        if (scoreM && score === null) {
          score = Number(scoreM[1]);
          statLines.push(text);
          continue;
        }
        const sourceM = /^Source:\s*(.+)$/i.exec(text);
        if (sourceM) {
          const a = li.selectFirst('a[href]');
          source = a ? String(a.attr('href') || sourceM[1]).trim() : sourceM[1].trim();
          statLines.push('Source: ' + source);
          continue;
        }
        if (/^(?:Size|Rating|Id|Uploader):/i.test(text)) {
          statLines.push(text);
        }
      }
    }

    const tags = [];
    for (const [ns, label] of TAG_NAMESPACE_MAP) {
      if (groups[ns].length) {
        tags.push({ namespace: ns, label, tags: groups[ns] });
      }
    }
    const authors = groups.artist.map((t) => t.name);
    const authorSearch = groups.artist.length ? { keyword: groups.artist[0].keyword } : undefined;
    return { tags, authors, authorSearch, uploaded, score, description: statLines.join('\n') };
  }

  function extractCommentDate(bodyNode) {
    if (!bodyNode || typeof bodyNode === 'string') return '';
    const infoNode = findFirstNodeInAst(bodyNode, (n) => hasClass(n, 'info'));
    const infoText = infoNode ? Jmlis.utils.collapseWhitespace(astText(infoNode)) : '';
    const mInfo = /(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)/.exec(infoText);
    if (mInfo) return mInfo[1];
    const fullText = Jmlis.utils.collapseWhitespace(astText(bodyNode));
    const mFull = /Posted on\s+(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)/i.exec(fullText);
    if (mFull) return mFull[1];
    return '';
  }

  function absUrl(v, baseUrl) {
    if (typeof v !== 'string' || !v.trim()) return '';
    const u = Jmlis.url.parse(v.trim(), baseUrl || BASE + '/');
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return '';
    return u.href;
  }

  function decodeHtmlEntities(s) {
    return String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);/g, (_, n) => {
        const cp = Number(n);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
      });
  }

  function htmlToCommentText(rawHtml) {
    let s = String(rawHtml || '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    s = decodeHtmlEntities(s);
    return s
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function hasClass(node, cls) {
    if (!node || typeof node === 'string' || !node.a) return false;
    const raw = ' ' + String(node.a['class'] || '').replace(/\s+/g, ' ').trim() + ' ';
    return raw.indexOf(' ' + cls + ' ') >= 0;
  }

  function hasScoreId(node) {
    return Boolean(node && typeof node !== 'string' && node.a && /^sc\d+$/.test(String(node.a.id || '')));
  }

  function containsInfoChild(node) {
    if (!node || typeof node === 'string' || !node.c) return false;
    for (const child of node.c) {
      if (child && typeof child !== 'string' && (hasClass(child, 'info') || hasScoreId(child))) return true;
    }
    return false;
  }

  function escapeText(text) {
    return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function serializeAstWithoutInfoParents(node) {
    if (!node) return '';
    if (typeof node === 'string') return escapeText(node);
    const ch = node.c || [];
    const parts = [];
    for (const child of ch) {
      if (typeof child === 'string') {
        parts.push(escapeText(child));
        continue;
      }
      if (containsInfoChild(child) || hasClass(child, 'info') || hasScoreId(child)) continue;
      const tag = String(child.t || '');
      if (tag === 'br') {
        parts.push('<br>');
      } else if (tag === 'p' || tag === 'div' || tag === 'li' || tag === 'blockquote') {
        parts.push(serializeAstWithoutInfoParents(child) + '\n');
      } else {
        parts.push(serializeAstWithoutInfoParents(child));
      }
    }
    return parts.join('');
  }

  function findCommentEntries(rootAst) {
    const entries = [];
    const stack = [];
    function walk(node) {
      if (!node || typeof node === 'string') return;
      if (hasClass(node, 'commentBody')) {
        const parent = stack.length ? stack[stack.length - 1] : null;
        entries.push({ bodyNode: node, parentNode: parent });
        return;
      }
      const ch = node.c;
      if (!ch || !ch.length) return;
      stack.push(node);
      for (const child of ch) walk(child);
      stack.pop();
    }
    walk(rootAst);
    return entries;
  }

  function findFirstAttrInAst(node, matchFn, attrName) {
    if (!node || typeof node === 'string') return '';
    if (matchFn(node) && node.a && node.a[attrName] !== undefined) {
      return String(node.a[attrName]);
    }
    const ch = node.c || [];
    for (const child of ch) {
      const found = findFirstAttrInAst(child, matchFn, attrName);
      if (found) return found;
    }
    return '';
  }

  function findFirstNodeInAst(node, matchFn) {
    if (!node || typeof node === 'string') return null;
    if (matchFn(node)) return node;
    const ch = node.c || [];
    for (const child of ch) {
      const found = findFirstNodeInAst(child, matchFn);
      if (found) return found;
    }
    return null;
  }

  function astText(node) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    const tag = node.t || '';
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' || tag === 'svg') return '';
    const ch = node.c || [];
    let out = '';
    for (const child of ch) out += astText(child);
    return out;
  }

  function findAvatarSrc(parentNode) {
    if (!parentNode || typeof parentNode === 'string') return '';
    const avatarBox = findFirstNodeInAst(parentNode, (n) => hasClass(n, 'commentAvatar'));
    if (!avatarBox) return '';
    return findFirstAttrInAst(avatarBox, (n) => n.t === 'img', 'src');
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'gelbooru',
    name: 'Gelbooru',
    version: '1.1.1',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'illustration',
    language: 'en',
    color: '#657b83',
    description: '成人美图与短视频画廊，支持评分排序、标签分组、搜索与原图/视频',
    homepage: BASE + '/',
    domains: ['gelbooru.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: BASE + '/' },
    linkPatterns: [
      'gelbooru\\.com/index\\.php\\?[^#]*?page=post[^#]*?s=view[^#]*?id=(\\d+)',
    ],
    idPattern: '^\\d{1,12}$',
    defaultFeed: 'popular',
    layout: 'masonry',
    pagination: 'infinite',
    detailLayout: 'gallery',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'popular',
        label: '热门',
        layout: 'masonry',
        pagination: 'infinite',
        detailLayout: 'gallery',
        options: [
          { key: 'rating', label: '站点分级', default: '', options: ratingValues },
          {
            key: 'sort',
            label: '排序',
            default: 'score',
            options: [
              { value: 'score', label: '评分' },
              { value: 'date', label: '最新' },
            ],
          },
        ],
      },
      {
        key: 'latest',
        label: '最新',
        layout: 'masonry',
        pagination: 'infinite',
        detailLayout: 'gallery',
        options: [
          { key: 'rating', label: '站点分级', default: '', options: ratingValues },
        ],
      },
    ],
    searchFilters: [
      { key: 'rating', label: '站点分级', default: '', options: ratingValues },
      {
        key: 'sort',
        label: '排序',
        default: '',
        options: [
          { value: '', label: '默认' },
          { value: 'score', label: '评分' },
          { value: 'date', label: '最新' },
        ],
      },
    ],

    async searchSuggestions(keyword) {
      const match = /^(.*\s)?(-?)([^\s:]+)$/.exec(String(keyword || ''));
      if (!match) return [];
      const rows = await this.http.json(BASE + '/index.php', {
        params: { page: 'autocomplete2', term: match[3], type: 'tag_query', limit: 10 },
      });
      if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '媒体数据无效');
      return rows
        .filter((row) => row && typeof row.value === 'string')
        .slice(0, 10)
        .map((row) => ({
          keyword: (match[1] || '') + match[2] + row.value,
          label: String(row.label || row.value),
          subtitle: '',
        }));
    },

    async fetchPage(req = {}, keyword) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const pid = (page - 1) * PAGE_SIZE;
      const options = keyword === undefined ? (req.options || {}) : (req.filters || {});
      const rating = String(options.rating || '');
      const sort = String(options.sort ?? (keyword === undefined ? 'score' : ''));
      if (!['', 'general', 'sensitive', 'questionable', 'explicit'].includes(rating) || !['', 'score', 'date'].includes(sort)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      let words = String(keyword || '').trim().split(/\s+/).filter(Boolean);
      if (rating) words = words.filter((w) => !/^-?rating:/i.test(w));
      if (sort) words = words.filter((w) => !/^-?sort:/i.test(w));
      if (rating) words.push('rating:' + rating);
      if (sort) words.push(sort === 'score' ? 'sort:score:desc' : 'sort:id:desc');
      const score = req.common && req.common.score;
      if (score && (score.min !== undefined || score.max !== undefined)) {
        words = words.filter((word) => !/^-?score:/i.test(word));
        if (score.min !== undefined) words.push('score:>=' + score.min);
        if (score.max !== undefined) words.push('score:<=' + score.max);
      }
      const u = BASE + '/index.php?page=post&s=list&tags=' + encodeURIComponent(words.join(' ')) + '&pid=' + pid;
      const r = this.http.ensureOk(await this.http.get(u));
      return { doc: await Jmlis.html.parse(r.body), url: u, page };
    },

    cards(doc) {
      const out = [];
      const seen = new Set();
      for (const a of doc.select('a[href*="page=post"][href*="s=view"][href*="id="]')) {
        const u = siteUrl(a.attr('href'));
        const id = u ? u.searchParams.get('id') : '';
        const img = a.selectFirst('img');
        if (!id || !img || seen.has(id)) continue;
        const src = img.attr('src') || img.attr('data-src') || '';
        const cover = siteUrl(src);
        if (!cover) continue;
        seen.add(id);
        const w = Number(img.attr('width'));
        const h = Number(img.attr('height'));
        out.push({
          id,
          title: img.attr('alt') || ('Gelbooru #' + id),
          cover: cover.href,
          coverAspect: w && h ? w / h : 1,
          url: BASE + '/index.php?page=post&s=view&id=' + id,
        });
      }
      return out;
    },

    more(doc, page, count) {
      const pager = doc.selectFirst('#paginator');
      if (!pager) return count >= PAGE_SIZE;
      return pager.select('a[href]').some((a) => {
        const u = siteUrl(a.attr('href'));
        return (
          u &&
          u.searchParams.get('page') === 'post' &&
          u.searchParams.get('s') === 'list' &&
          Number(u.searchParams.get('pid')) === page * PAGE_SIZE
        );
      });
    },

    async feed(key, req = {}) {
      if (key !== 'popular' && key !== 'latest') throw Jmlis.error('CONFIG', '未知列表');
      const feedReq = key === 'latest'
        ? { ...req, options: { ...(req.options || {}), sort: 'date' } }
        : req;
      const { doc, page } = await this.fetchPage(feedReq);
      const items = this.cards(doc);
      const hasNext = this.more(doc, page, items.length);
      return { items, page, hasNext, ...(hasNext ? { cursor: String(page + 1) } : {}) };
    },

    async search(req = {}) {
      const text = String(req.keyword || '').trim();
      const phrase = /^[a-z0-9][a-z0-9-]*(?:\s+[a-z0-9][a-z0-9-]*)+$/i.test(text) &&
        !/\b(?:or|and|not)\b/i.test(text)
        ? text.replace(/\s+/g, '_')
        : '';
      let joined = Boolean(phrase && Number(req.page) > 1 && req.cursor === 'joined:' + Number(req.page));
      const load = async (keyword) => {
        const { doc, page } = await this.fetchPage(req, keyword);
        const items = this.cards(doc);
        const bodyEl = doc.selectFirst('body');
        const bodyText = bodyEl ? bodyEl.text() : '';
        if (!items.length && !/Nobody here|No (?:posts|results) found/i.test(bodyText)) {
          throw Jmlis.error('PARSE', '媒体数据无效');
        }
        return { items, page, hasNext: this.more(doc, page, items.length) };
      };
      let result = await load(joined ? phrase : text);
      if (phrase && result.page === 1 && !result.items.length) {
        result = await load(phrase);
        joined = true;
      }
      if (joined && result.hasNext) result.cursor = 'joined:' + (result.page + 1);
      return result;
    },

    _ensureCache() {
      if (!this._detailCache) this._detailCache = Jmlis.utils.lruMap(20);
      return this._detailCache;
    },

    async _loadDetail(value) {
      const id = validId(value);
      const cache = this._ensureCache();
      const cached = cache.get(id);
      if (cached && Date.now() - cached.at < 60 * 1000) {
        return cached;
      }

      const u = BASE + '/index.php?page=post&s=view&id=' + id;
      const r = this.http.ensureOk(await this.http.get(u));
      const doc = await Jmlis.html.parse(r.body);
      const image = doc.selectFirst('#image');
      const videoSource = doc.selectFirst('video source[src], video[src]');
      let original = '';
      for (const a of doc.select('a[href]')) {
        if (/original image/i.test(a.text())) {
          original = a.attr('href');
          break;
        }
      }
      const origUrl = siteUrl(original);
      const videoSrcUrl = videoSource ? (siteUrl(videoSource.attr('src')) || safeHttpsUrl(videoSource.attr('src'), u)) : '';
      const videoUrlStr = typeof videoSrcUrl === 'string' ? videoSrcUrl : (videoSrcUrl ? videoSrcUrl.href : '');
      const origIsVideo = origUrl && /\.(?:mp4|webm)(?:[?#]|$)/i.test(origUrl.pathname);
      const finalVideoUrl = videoUrlStr || (origIsVideo ? origUrl.href : '');
      const isVideo = Boolean(finalVideoUrl);
      const videoFormat = /\.webm(?:[?#]|$)/i.test(finalVideoUrl) ? 'webm' : 'mp4';

      const videoEl = doc.selectFirst('video');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const coverUrl =
        (image ? (siteUrl(image.attr('src')) || siteUrl(image.attr('data-src'))) : null) ||
        (!origIsVideo ? origUrl : null) ||
        (videoEl ? siteUrl(videoEl.attr('poster')) : null) ||
        (ogImg ? siteUrl(ogImg.attr('content')) : null);

      const titleEl = doc.selectFirst('title');
      const pageTitle = titleEl ? titleEl.text() : '';
      const title = pageTitle.split(' - Image View')[0].split(' - Video View')[0].trim() ||
        (image ? image.attr('alt') : '') ||
        ('Gelbooru #' + id);

      if (!coverUrl && !isVideo) throw Jmlis.error('NOT_FOUND', '图片不存在');

      const meta = parseTagSidebar(doc);
      const scoreSpan = doc.selectFirst('#psc' + id);
      const scoreVal = meta.score !== null
        ? meta.score
        : (scoreSpan ? Number(Jmlis.utils.collapseWhitespace(scoreSpan.text())) : NaN);
      const hasScore = Number.isFinite(scoreVal);

      const detail = {
        id,
        title,
        mediaType: isVideo ? 'video' : 'comic',
        cover: coverUrl ? coverUrl.href : '',
        url: u,
        pages: isVideo ? undefined : 1,
        authors: meta.authors,
        author: meta.authors.length
          ? { name: meta.authors[0], search: meta.authorSearch }
          : undefined,
        authorSearch: meta.authorSearch,
        uploaded: meta.uploaded || undefined,
        likes: hasScore ? String(scoreVal) : undefined,
        stats: hasScore ? { likes: scoreVal } : undefined,
        description: meta.description,
        tags: meta.tags,
        singleChapterId: '_',
        chapters: [{ id: '_', title: isVideo ? '视频' : '原图', mediaType: isVideo ? 'video' : 'comic' }],
      };

      const entry = {
        at: Date.now(),
        detail,
        originalUrl: (!origIsVideo && origUrl) ? origUrl.href : (coverUrl ? coverUrl.href : ''),
        videoUrl: finalVideoUrl,
        videoFormat,
        isVideo,
      };
      cache.set(id, entry);
      return entry;
    },

    async detail(value) {
      return (await this._loadDetail(value)).detail;
    },

    async chapter(value) {
      const entry = await this._loadDetail(value);
      if (entry.isVideo) {
        if (!entry.detail.cover) throw Jmlis.error('UNSUPPORTED', '该作品为视频，请使用播放器观看');
        return { pages: [{ url: entry.detail.cover }] };
      }
      return { pages: [{ url: entry.originalUrl || entry.detail.cover, width: undefined, height: undefined }] };
    },

    async videos(value) {
      const entry = await this._loadDetail(value);
      if (!entry.isVideo || !entry.videoUrl) {
        return [];
      }
      return [
        {
          quality: '原画',
          label: '原画',
          url: entry.videoUrl,
          format: entry.videoFormat,
          preferred: true,
          headers: { Referer: BASE + '/' },
        },
      ];
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId || page > 1) return { items: [], page, hasNext: false };
      const url = BASE + '/index.php?page=post&s=view&id=' + id;
      const doc = await Jmlis.html.parse(await this.http.text(url));
      if (!doc.selectFirst('#image, video, #post-view, #container, .commentBody')) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }

      const entries = findCommentEntries(doc.__raw);
      const items = entries
        .map(({ bodyNode, parentNode }) => {
          const scoreNode = findFirstNodeInAst(bodyNode, (n) => n.a && /^sc\d+$/.test(String(n.a.id || '')));
          const scoreId = scoreNode && scoreNode.a ? String(scoreNode.a.id || '') : '';
          const cidMatch = scoreId.match(/^sc(\d+)$/);
          const cid = cidMatch ? cidMatch[1] : '';
          if (!cid) throw Jmlis.error('PARSE', '评论数据无效');

          const authorNode = findFirstNodeInAst(bodyNode, (n) => n.t === 'a' && n.a && n.a.href !== undefined);
          const authorHref = authorNode && authorNode.a ? String(authorNode.a.href || '') : '';
          const authorName = authorNode ? Jmlis.utils.collapseWhitespace(astText(authorNode)) : '';
          const avatarSrc = findAvatarSrc(parentNode);
          const date = extractCommentDate(bodyNode);

          const stripped = serializeAstWithoutInfoParents(bodyNode);
          const bodyHtml = stripped.replace(/^[\s\S]*?<br\s*\/?\s*>\s*<br\s*\/?\s*>/i, '');
          const body = htmlToCommentText(bodyHtml);

          return {
            id: cid,
            author: {
              name: authorName,
              url: absUrl(authorHref, url) || undefined,
              avatar: safeHttpsUrl(avatarSrc, url) || undefined,
            },
            body,
            date,
            likes: scoreNode ? (Number(Jmlis.utils.collapseWhitespace(astText(scoreNode))) || 0) : 0,
            replyCount: 0,
            repliesAvailable: false,
            replies: [],
          };
        })
        .filter((c) => c.body.length > 0);

      return { items, page, hasNext: false };
    },
  });
})();
