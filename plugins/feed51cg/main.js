(() => {
  'use strict';

  const SITE = {
    key: 'feed51cg',
    name: '51吃瓜网',
    homepage: 'https://51cg1.com',
    home: 'https://51cg1.com',
    domain: '51cg1.com',
    archive: false,
    articleTags: false,
    release: '',
    hostPattern: /^(?:www\.)?51cg[0-9]+\.com$/i,
    linkPattern: '(?:www\\.)?51cg[0-9]+\\.com',
  };

  // UTF-8 bytes of the site's public AES-CBC image key/iv encoded as Base64
  const IMAGE_DECRYPT_KEY_B64 = 'ZjVkOTY1ZGY3NTMzNjI3MA==';
  const IMAGE_DECRYPT_IV_B64 = 'OTdiNjAzOTRhYmMyZmJlMQ==';

  const CATALOG_TTL_MS = 120000;
  const BODY_SELECTOR = '.post-content[itemprop="articleBody"]';
  const IGNORED_TAGS = new Set(['script', 'style', 'iframe', 'nav', 'form', 'template', 'noscript', 'svg']);
  const IGNORED_CLASSES = new Set([
    'post-actions', 'post-near', 'hot-news-section', 'content-tabs',
    'tags', 'article-download', 'article-ads-btn', 'txt-apps',
  ]);
  const SKIP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
  const PARAGRAPH_RE = /^(?:p|blockquote|h[1-6]|li|figcaption)$/i;
  const ARTICLE_ID_RE = /^[1-9]\d{0,14}$/;
  const VIDEO_ID_RE = /^[1-9]\d{0,20}(?:_\d{1,8})?$/;
  const ARCHIVE_PATH_RE = /^\/archives\/([1-9]\d{0,14})(?:\.html|\/)$/i;
  const PLACEHOLDER_IMG_RE = /\/(?:zw|placeholder)\.(?:png|gif)/i;

  const TAG_PAGE_OPTIONS = Array.from({ length: 20 }, (_, i) => ({
    value: String(i + 1),
    label: `第 ${i + 1} 页`,
  }));

  const catalogCache = new Map();

  function hasOwn(obj, key) {
    return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function hasClass(raw, cls) {
    const val = raw && raw.a && raw.a['class'];
    if (!val) return false;
    return (` ${String(val).replace(/\s+/g, ' ').trim()} `).indexOf(` ${cls} `) >= 0;
  }

  function isBadHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || !h.includes('.') || h.includes(' ') || h.includes('/')) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h.startsWith('[')) return true;
    return false;
  }

  function parsePublicHttpsUrl(raw, base, allowedDomain) {
    const str = String(raw == null ? '' : raw).trim();
    if (!str || /[\x00-\x1f\x7f\\]/.test(str)) return null;
    const u = Jmlis.url.parse(str, base);
    if (!u || u.protocol !== 'https:') return null;
    if (u.username || u.password || u.port) return null;
    if (isBadHostname(u.hostname)) return null;
    if (allowedDomain) {
      const d = String(allowedDomain).toLowerCase();
      const h = u.hostname.toLowerCase();
      if (h !== d && !h.endsWith('.' + d)) return null;
    }
    u.hash = '';
    return u;
  }

  function imageUrl(value, base) {
    if (!value) return '';
    const parsed = parsePublicHttpsUrl(String(value).trim(), base);
    return parsed ? parsed.href : '';
  }

  function idValue(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ARTICLE_ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '内容不存在');
    return id;
  }

  function validTagPath(pathname) {
    if (typeof pathname !== 'string' || !/^\/tag\/[^/]+\/$/.test(pathname)) return false;
    try {
      const name = decodeURIComponent(pathname.slice(5, -1));
      return Boolean(name) && name.length <= 200 && !/[\/\\\x00-\x1f\x7f]/.test(name);
    } catch (_) {
      return false;
    }
  }

  function articlePath(id) {
    return '/archives/' + id + '/';
  }

  function pageValue(value) {
    const raw = value === undefined ? 1 : value;
    const page = Number(raw);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw Jmlis.error('CONFIG', '访问受限');
    }
    return page;
  }

  function itemId(href, base) {
    if (!href) return '';
    const u = Jmlis.url.parse(String(href).trim(), base);
    if (!u || u.origin !== base) return '';
    if (!parsePublicHttpsUrl(u.href, base)) return '';
    const m = ARCHIVE_PATH_RE.exec(u.pathname);
    return m ? m[1] : '';
  }

  function imageFromAttrs(attrs, base) {
    if (!attrs) return '';
    const preferred = ['x-bg-loader-url', 'z-bg-loader-url', 'z-image-loader-url', 'data-src', 'data-original', 'src'];
    for (const name of preferred) {
      const value = hasOwn(attrs, name) ? String(attrs[name] || '') : '';
      if (value && !PLACEHOLDER_IMG_RE.test(value)) {
        const url = imageUrl(value, base);
        if (url) return url;
      }
    }
    const keys = Object.keys(attrs);
    for (const key of keys) {
      const value = String(attrs[key] || '');
      if (/^data-/i.test(key) && /^https:\/\//i.test(value)) {
        const url = imageUrl(value, base);
        if (url) return url;
      }
    }
    return '';
  }

  function imageFromNode(node, base) {
    if (!node || !node.__raw) return '';
    return imageFromAttrs(node.__raw.a, base);
  }

  function rawScriptText(node) {
    const out = [];
    function walk(raw) {
      if (!raw) return;
      if (typeof raw === 'string') {
        out.push(raw);
        return;
      }
      if (Array.isArray(raw.c)) {
        for (let i = 0; i < raw.c.length; i++) walk(raw.c[i]);
      }
    }
    walk(node && node.__raw);
    return out.join('');
  }

  function coverOfCard(card, base) {
    for (const node of card.select('[x-bg-loader-url], [z-bg-loader-url], [z-image-loader-url], img')) {
      const direct = imageFromNode(node, base);
      if (direct) return direct;
    }
    for (const script of card.select('script')) {
      const match = /loadBannerDirect\(\s*['"]([^'"]+)['"]/.exec(rawScriptText(script));
      if (match) return imageUrl(match[1], base);
    }
    return '';
  }

  function coverImagesOfCard(card, base) {
    const found = new Set();
    for (const node of card.select('[x-bg-loader-url], [z-bg-loader-url], [z-image-loader-url], img')) {
      const url = imageFromNode(node, base);
      if (url) found.add(url);
      if (found.size >= 6) break;
    }
    return Array.from(found);
  }

  function textSkippingClass(raw, skipClass) {
    const parts = [];
    function walk(node) {
      if (!node) return;
      if (typeof node === 'string') {
        parts.push(node);
        return;
      }
      if (node.t && SKIP_TEXT_TAGS.has(node.t)) return;
      if (skipClass && hasClass(node, skipClass)) return;
      const ch = node.c || [];
      for (let i = 0; i < ch.length; i++) walk(ch[i]);
    }
    walk(raw);
    return Jmlis.utils.collapseWhitespace(parts.join(''));
  }

  function isIgnoredRaw(raw) {
    if (!raw || !raw.t) return false;
    if (IGNORED_TAGS.has(raw.t)) return true;
    const cls = raw.a && raw.a['class'];
    if (!cls) return false;
    const parts = String(cls).trim().split(/\s+/);
    for (const part of parts) {
      if (IGNORED_CLASSES.has(part)) return true;
    }
    return false;
  }

  function isPlayerRaw(raw) {
    if (!raw || !raw.t) return false;
    if (hasClass(raw, 'dplayer')) return true;
    const attrs = raw.a || {};
    return hasOwn(attrs, 'data-video_id') && (hasOwn(attrs, 'config') || hasOwn(attrs, 'data-config'));
  }

  function countHttpsLinks(raw) {
    let count = 0;
    function walk(node) {
      if (!node || typeof node === 'string') return;
      if (node.t === 'a' && node.a && /^https:\/\//i.test(String(node.a.href || ''))) {
        count++;
      }
      const ch = node.c || [];
      for (let i = 0; i < ch.length; i++) walk(ch[i]);
    }
    walk(raw);
    return count;
  }

  function parsePlayer(raw, base) {
    const attrs = raw.a || {};
    const id = String(attrs['data-video_id'] || '');
    if (!VIDEO_ID_RE.test(id)) throw Jmlis.error('PARSE', '加载失败');
    let data;
    try {
      data = JSON.parse(attrs['data-config'] || attrs['config'] || '{}');
    } catch (_) {}
    const videoObj = data && data.video ? data.video : null;
    const url = imageUrl(videoObj && videoObj.url, base);
    const parsedUrl = url ? Jmlis.url.parse(url) : null;
    const pathname = parsedUrl ? parsedUrl.pathname : '';
    const format = /\.m3u8$/i.test(pathname) ? 'hls' : (/\.mp4$/i.test(pathname) ? 'mp4' : '');
    const preview = imageUrl(
      (videoObj && (videoObj.pic || videoObj.poster)) ||
      (data && (data.pic || data.poster)) ||
      attrs['poster'] ||
      attrs['data-poster'] ||
      '',
      base
    );
    return { id, url, format, preview };
  }

  function parseArticleBody(doc, base) {
    const root = doc.selectFirst(BODY_SELECTOR);
    if (!root || !root.__raw) throw Jmlis.error('PARSE', '加载失败');
    const rootRaw = root.__raw;
    const blocks = [];
    const videosMap = new Map();
    const videoOrder = [];
    const images = [];
    let ended = false;
    let pending = '';

    function flush() {
      const value = pending.replace(/\s+/g, ' ').trim();
      if (value) blocks.push({ type: 'text', text: value });
      pending = '';
    }

    function walk(node, inText, parentIsRoot, inFigure) {
      if (ended || node == null) return;
      if (typeof node === 'string') {
        if (inText) pending += node;
        return;
      }
      if (!node.t || node.t === '#root') return;
      const attrs = node.a || {};
      if (hasOwn(attrs, 'data-reading-content-end')) {
        ended = true;
        return;
      }
      if (isIgnoredRaw(node)) return;
      const tag = node.t.toLowerCase();
      if (tag === 'blockquote' && countHttpsLinks(node) > 1) return;
      if (isPlayerRaw(node)) {
        flush();
        const video = parsePlayer(node, base);
        if (!videosMap.has(video.id)) videoOrder.push(video.id);
        videosMap.set(video.id, video);
        blocks.push({ type: 'video', id: video.id, preview: video.preview });
        return;
      }
      if (tag === 'img') {
        if (!inText && !parentIsRoot && !inFigure) return;
        flush();
        const url = imageFromAttrs(attrs, base);
        if (url) {
          blocks.push({ type: 'image', url });
          images.push(url);
        }
        return;
      }
      if (inText && tag === 'br') {
        pending += ' ';
        return;
      }
      const isParagraph = PARAGRAPH_RE.test(tag);
      const nextInFigure = inFigure || tag === 'figure';
      if (isParagraph) flush();
      const children = node.c || [];
      for (let i = 0; i < children.length; i++) {
        walk(children[i], inText || isParagraph, false, nextInFigure);
        if (ended) break;
      }
      if (isParagraph) flush();
    }

    const topChildren = rootRaw.c || [];
    for (let i = 0; i < topChildren.length; i++) {
      if (typeof topChildren[i] === 'string') continue;
      walk(topChildren[i], false, true, false);
      if (ended) break;
    }

    const videoList = videoOrder.map((vid) => videosMap.get(vid)).filter(Boolean);
    return { root, blocks, images, videos: videosMap, videoList };
  }

  function parseCards(doc, base, page) {
    const items = [];
    const seen = new Set();
    for (const article of doc.select('article')) {
      const card = article.selectFirst('.post-card');
      if (!card) continue;
      const link = article.selectFirst('a[href*="/archives/"]');
      const id = itemId(link ? link.attr('href') : '', base);
      const titleNode = card.selectFirst('[itemprop="headline"], .post-card-bottom-title, h2');
      if (!id || !titleNode || !titleNode.__raw || seen.has(id)) continue;
      const title = textSkippingClass(titleNode.__raw, 'wrap');
      if (!title) continue;
      seen.add(id);
      const dateEl = card.selectFirst('[itemprop="datePublished"]');
      const publishedAt = dateEl ? String(dateEl.attr('content') || '') : '';
      const cover = coverOfCard(card, base);
      const coverImgs = coverImagesOfCard(card, base);
      const media = (coverImgs.length ? coverImgs : (cover ? [cover] : [])).map((u) => ({
        type: 'image',
        url: u,
        preview: u,
      }));
      items.push({
        id,
        title,
        cover,
        coverImages: coverImgs,
        mediaType: 'comic',
        detailLayout: 'article',
        uploaded: publishedAt,
        publishedAt: publishedAt || undefined,
        media,
      });
    }
    if (items.length === 0 && !doc.selectFirst('#archive, .page-nav')) {
      throw Jmlis.error('PARSE', '加载失败');
    }
    const hasNext = Boolean(doc.selectFirst('link[rel="next"], .page-navigator .next a'));
    return { items, page, hasNext };
  }

  function normalizeSelectedValues(raw) {
    if (raw == null || raw === '') return [];
    if (typeof raw === 'string') return raw.trim() ? [raw.trim()] : [];
    if (Array.isArray(raw)) {
      if (raw.some((v) => typeof v !== 'string')) throw Jmlis.error('CONFIG', '访问受限');
      return raw.map((v) => v.trim()).filter(Boolean);
    }
    throw Jmlis.error('CONFIG', '访问受限');
  }

  async function fetchDocument(ctx, path) {
    const origin = SITE.home;
    const url = Jmlis.url.resolve(origin, path);
    const response = await ctx.http.get(url, { timeout: 20000 });
    ctx.http.ensureOk(response);
    const doc = await Jmlis.html.parse(response.body);
    return { doc, origin };
  }

  async function fetchCatalog(ctx, kind, page) {
    const p = page || 1;
    const cacheKey = `${kind}:${p}`;
    const cached = catalogCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CATALOG_TTL_MS) {
      return cached.values;
    }
    const tagsPath = p === 1 ? '/tags.html' : `/tags/${p}/`;
    const { doc, origin: base } = await fetchDocument(ctx, kind === 'category' ? '/' : tagsPath);
    const selector = kind === 'category' ? 'nav a[href*="/category/"]' : 'a[href*="/tag/"]';
    const pattern = kind === 'category' ? /^\/category\/[a-z0-9_-]+\/$/i : /^\/tag\/[^/]+\/$/i;
    const found = new Map();
    for (const node of doc.select(selector)) {
      const href = node.attr('href');
      if (!href) continue;
      const u = Jmlis.url.parse(href, base);
      if (!u || u.origin !== base || u.search || u.hash) continue;
      if (!pattern.test(u.pathname)) continue;
      const label = node.text() || Jmlis.utils.collapseWhitespace(node.attr('title') || '');
      if (label && label.length <= 256 && !/[\x00-\x1f\x7f]/.test(label)) {
        found.set(u.pathname, label);
      }
    }
    const values = Array.from(found, ([value, label]) => ({ value, label }));
    if (!values.length || values.length > 500) throw Jmlis.error('PARSE', '加载失败');
    catalogCache.set(cacheKey, { at: Date.now(), values });
    return values;
  }

  Jmlis.register({
    apiVersion: 1,
    key: SITE.key,
    name: SITE.name,
    version: '1.2.0',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'feed',
    language: 'zh',
    color: '#488A7B',
    description: '吃瓜图文，支持分类、标签、搜索与视频',
    homepage: SITE.homepage,
    domains: [SITE.domain],
    network: { mode: 'native', vpnHint: true },
    imageDecrypt: {
      type: 'aes-cbc',
      keyBase64: IMAGE_DECRYPT_KEY_B64,
      ivBase64: IMAGE_DECRYPT_IV_B64,
    },
    media: { mode: 'native', scope: 'session', origin: SITE.home },
    linkPatterns: [SITE.linkPattern + '/archives/([1-9]\\d{0,14})(?:\\.html|/)(?:[?#]|$)'],
    idPattern: '^([1-9]\\d{0,14})$',
    defaultFeed: 'recommend',
    layout: 'timeline',
    pagination: 'infinite',
    detailLayout: 'article',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommend', label: '推荐', layout: 'timeline', pagination: 'infinite', detailLayout: 'article' },
      {
        key: 'category',
        label: '分类',
        layout: 'timeline',
        pagination: 'infinite',
        detailLayout: 'article',
        options: [
          { key: 'category', label: '分类', default: '', dynamic: true, options: [] },
        ],
      },
      {
        key: 'tag',
        label: '标签',
        layout: 'timeline',
        pagination: 'infinite',
        detailLayout: 'article',
        options: [
          { key: 'tagPage', label: '标签页', default: '1', options: TAG_PAGE_OPTIONS },
          { key: 'tag', label: '标签', default: '', dynamic: true, dependsOn: ['tagPage'], options: [] },
        ],
      },
    ],
    searchHint: '搜索51吃瓜网图文或视频',

    async filterOptions(req) {
      const request = req && typeof req === 'object' ? req : {};
      const values = request.values && typeof request.values === 'object' ? request.values : {};
      if (request.scope !== 'feed' || !['category', 'tag'].includes(request.filter) || request.feed !== request.filter) {
        throw Jmlis.error('CONFIG', '访问受限');
      }
      const choices = await fetchCatalog(this, request.filter, request.filter === 'tag' ? pageValue(values.tagPage) : 1);
      return [{ value: '', label: '全部' }, ...choices];
    },

    async feed(key, req = {}) {
      const opts = req && typeof req === 'object' ? req : {};
      const page = pageValue(opts.page);
      const options = opts.options && typeof opts.options === 'object' ? opts.options : {};
      const cursor = opts.cursor;

      if (key === 'category' || key === 'tag') {
        const selected = normalizeSelectedValues(options[key]);
        if (selected.length > 0) {
          const choices = await fetchCatalog(this, key, key === 'tag' ? pageValue(options.tagPage) : 1);
          if (selected.some((v) => !choices.some((c) => c.value === v))) {
            throw Jmlis.error('CONFIG', '访问受限');
          }
          const paths = Array.from(new Set(selected));
          if (paths.length === 1) {
            const targetPath = paths[0] + (page === 1 ? '' : `${page}/`);
            const { doc, origin } = await fetchDocument(this, targetPath);
            return parseCards(doc, origin, page);
          }
          let state = { paths, pages: paths.map(() => 1), seen: [] };
          if (cursor) {
            try {
              state = JSON.parse(cursor);
            } catch (_) {
              throw Jmlis.error('CONFIG', '访问受限');
            }
            if (JSON.stringify(state.paths) !== JSON.stringify(paths) ||
                !Array.isArray(state.pages) || state.pages.length !== paths.length ||
                state.pages.some((p) => !Number.isSafeInteger(p) || p < 0 || p > 10000) ||
                !Array.isArray(state.seen) || state.seen.some((id) => !ARTICLE_ID_RE.test(id))) {
              throw Jmlis.error('CONFIG', '访问受限');
            }
          } else if (page !== 1) {
            throw Jmlis.error('CONFIG', '访问受限');
          }
          const seen = new Set(state.seen);
          const positivePages = state.pages.filter((p) => p > 0);
          if (!positivePages.length) return { items: [], page, hasNext: false };
          const nextPage = Math.min(...positivePages);
          const branch = state.pages.findIndex((p) => p > 0 && p === nextPage);
          if (branch < 0) return { items: [], page, hasNext: false };
          const branchPage = state.pages[branch];
          const branchPath = paths[branch] + (branchPage === 1 ? '' : `${branchPage}/`);
          const { doc, origin } = await fetchDocument(this, branchPath);
          const result = parseCards(doc, origin, page);
          const items = [];
          for (const item of result.items) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              items.push(item);
            }
          }
          state.pages[branch] = result.hasNext ? branchPage + 1 : 0;
          state.seen = Array.from(seen);
          const hasNext = state.pages.some((p) => p > 0);
          return { items, page, hasNext, cursor: hasNext ? JSON.stringify(state) : undefined };
        }
      } else if (key !== 'recommend') {
        throw Jmlis.error('CONFIG', '访问受限');
      }

      const path = page === 1 ? '/' : `/page/${page}/`;
      const { doc, origin } = await fetchDocument(this, path);
      return parseCards(doc, origin, page);
    },

    async search(req = {}) {
      const opts = req && typeof req === 'object' ? req : {};
      const page = pageValue(opts.page);
      const keyword = String(opts.keyword || '').trim();
      if (!keyword || keyword.length > 200) throw Jmlis.error('CONFIG', '访问受限');
      const mediaType = String(opts.mediaType || '').trim().toLowerCase();
      if (mediaType && mediaType !== 'comic' && mediaType !== 'video') {
        return { items: [], page, hasNext: false };
      }
      const path = `/search/${encodeURIComponent(keyword)}/${page === 1 ? '' : `${page}/`}`;
      const { doc, origin } = await fetchDocument(this, path);
      return parseCards(doc, origin, page);
    },

    async detail(workId) {
      const id = idValue(workId);
      const path = articlePath(id);
      const { doc, origin: base } = await fetchDocument(this, path);
      const h1 = doc.selectFirst('h1.post-title');
      const headlineMeta = doc.selectFirst('article.post meta[itemprop="headline"]');
      const title = (h1 ? h1.text() : '') || (headlineMeta ? String(headlineMeta.attr('content') || '').trim() : '');
      const parsed = parseArticleBody(doc, base);
      if (!title || !parsed.blocks.length) throw Jmlis.error('PARSE', '加载失败');

      const tagItems = [];
      const seenPaths = new Set();
      const seenNames = new Set();
      for (const node of parsed.root.select('.tags a[href*="/tag/"]')) {
        const href = node.attr('href');
        const name = node.text();
        if (!href || !name || name.length > 256 || /[\x00-\x1f\x7f]/.test(name)) continue;
        const tag = Jmlis.url.parse(href, base);
        if (!tag || tag.protocol !== 'https:' || tag.origin !== base ||
            tag.username || tag.password || tag.port || tag.search || tag.hash ||
            !validTagPath(tag.pathname)) {
          continue;
        }
        const nameKey = name.toLowerCase();
        if (seenPaths.has(tag.pathname) || seenNames.has(nameKey)) continue;
        seenPaths.add(tag.pathname);
        seenNames.add(nameKey);
        tagItems.push({ name, keyword: name });
      }

      const isNoiseText = (txt) => {
        const s = String(txt || '').trim();
        if (!s) return true;
        if (/^(?:正文内容|热门大赛|发现更多热门内容|热门吃瓜|相关推荐|精彩推荐|猜你喜欢)$/.test(s)) return true;
        if (/^下载(?:每日大赛|51吃瓜|黑料(?:网|不打烊)?)\s*APP/i.test(s)) return true;
        return false;
      };
      const cleanedBlocks = parsed.blocks.filter((b) => b.type !== 'text' || !isNoiseText(b.text));
      const textBlocks = cleanedBlocks.filter((b) => b.type === 'text');
      const description = textBlocks.length
        ? textBlocks.map((b) => b.text).join('\n\n')
        : parsed.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');

      const chapters = [];
      if (parsed.images.length > 0) {
        chapters.push({
          id: 'images',
          title: parsed.images.length > 1 ? `图集（${parsed.images.length}P）` : '图集',
          mediaType: 'comic',
        });
      }
      for (let i = 0; i < parsed.videoList.length; i++) {
        const v = parsed.videoList[i];
        chapters.push({
          id: `video:${v.id}`,
          title: parsed.videoList.length > 1 ? `视频 ${i + 1}` : '视频',
          mediaType: 'video',
        });
      }

      const metaImage = doc.selectFirst('meta[itemprop="image"]');
      const standardCover = metaImage ? imageUrl(metaImage.attr('content'), base) : '';
      const firstVideoPreview = parsed.videoList.length ? parsed.videoList[0].preview : '';
      const cover = standardCover || parsed.images[0] || firstVideoPreview || '';
      const metaDate = doc.selectFirst('meta[itemprop="datePublished"]');
      const uploaded = metaDate ? String(metaDate.attr('content') || '') : '';
      const workMediaType = parsed.images.length > 0
        ? 'comic'
        : (parsed.videoList.length > 0 ? 'video' : 'comic');

      const detailBlocks = (cleanedBlocks.length ? cleanedBlocks : parsed.blocks).map((b) => {
        if (b.type === 'text') return { type: 'text', text: b.text };
        if (b.type === 'image') return { type: 'image', url: b.url, preview: b.url };
        return {
          type: 'video',
          preview: b.preview || cover || undefined,
          chapterId: `video:${b.id}`,
        };
      });
      const detailMedia = [];
      for (const v of parsed.videoList) {
        detailMedia.push({
          type: 'video',
          preview: v.preview || cover || undefined,
          chapterId: `video:${v.id}`,
        });
      }
      for (const imgUrl of parsed.images) {
        detailMedia.push({ type: 'image', url: imgUrl, preview: imgUrl });
      }
      const result = {
        id,
        mediaType: workMediaType,
        detailLayout: 'article',
        title,
        cover,
        url: base + path,
        content: description,
        description,
        uploaded,
        publishedAt: uploaded || undefined,
        media: detailMedia,
        blocks: detailBlocks,
        tags: tagItems.length ? [{ label: '标签', tags: tagItems }] : [],
        chapters,
      };
      if (parsed.images.length > 0) result.pages = parsed.images.length;
      if (chapters.length === 1) result.singleChapterId = chapters[0].id;
      return result;
    },

    async chapter(workId) {
      const id = idValue(workId);
      const { doc, origin: base } = await fetchDocument(this, articlePath(id));
      const parsed = parseArticleBody(doc, base);
      if (!parsed.images.length) {
        throw Jmlis.error('NOT_FOUND', '该文章不包含图片');
      }
      return {
        pages: parsed.images.map((url) => ({ url })),
      };
    },

    async videos(workId, chapterId) {
      const id = idValue(workId);
      const { doc, origin: base } = await fetchDocument(this, articlePath(id));
      const parsed = parseArticleBody(doc, base);
      let episode = String(chapterId == null ? '' : chapterId).trim();
      if (episode.startsWith('video:')) episode = episode.slice(6);

      let video = null;
      if (!episode || episode === '_' || episode === id) {
        video = parsed.videoList.find((v) => Boolean(v.format)) || null;
      } else {
        if (!VIDEO_ID_RE.test(episode)) throw Jmlis.error('NOT_FOUND', '内容不存在');
        video = parsed.videos.get(episode) || null;
      }

      if (!video || !video.format || !video.url) {
        throw Jmlis.error('UNSUPPORTED', '该媒体暂不支持，请在原站打开');
      }
      const source = {
        quality: 0,
        label: '原画',
        url: video.url,
        format: video.format,
        preferred: true,
      };
      if (base === SITE.home) {
        source.headers = { Referer: SITE.home + articlePath(id) };
      }
      return [source];
    },
  });
})();
