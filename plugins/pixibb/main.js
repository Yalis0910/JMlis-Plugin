(() => {
  'use strict';

  const SITE = {
    key: 'pixibb',
    name: 'PixiBB',
    domain: 'pixibb.com',
    home: 'https://hub.pixibb.com',
    color: '#02B6E8',
    language: 'en',
    description: 'Cosplay 与写真图集，支持推荐、分类与搜索',
    categories: [],
    excludeCategories: [],
    excludeTags: [3472, 3821],
    aiCategories: [24, 119],
    aiTags: [3535, 3881],
    popular: '/home/',
    popularSelector: '.featured__post-single .post-title a[href]',
    titleNoise: '\\s*\\bSexy (?:Cosplay|Girls?)\\s*$',
  };

  const CONTENT_ORIGIN = 'https://sexy.pixibb.com';
  const COSPLAY_ORIGIN = 'https://cosplay.pixibb.com';
  const HUB_ORIGIN = 'https://hub.pixibb.com';
  const MAX_SUB_PAGES = 200;
  const POST_CACHE_TTL = 5 * 60 * 1000;
  const POST_CACHE_MAX = 40;
  const TAG_CACHE_MAX = 512;

  const PIXI_CATEGORIES = [
    { id: 10, slug: 'cosplay', name: 'Cosplay', archive: 'https://cosplay.pixibb.com/home2/' },
    { id: 112, slug: 'sexy-girls', name: 'Sexy Girls', archive: 'https://sexy.pixibb.com/home1/' },
    { id: 74, slug: 'anime', name: 'Anime' },
    { id: 209, slug: 'toon-girls', name: 'Toon Girls' },
    { id: 24, slug: 'ai-lookbook', name: 'AI Lookbook' },
    { id: 119, slug: 'almost-real', name: 'Almost Real' },
  ];

  const KNOWN_TAGS = new Map([
    ['aigirl', 3535],
    ['ai-enhanced', 3881],
    ['sexy-cosplay', 446],
    ['sexy-girl', 487],
    ['sexy-girls', 162],
    ['patreon', 455],
  ]);

  const FILTERS = [
    {
      key: 'category',
      label: '分类',
      default: '',
      dynamic: true,
      options: [],
    },
  ];

  const postCache = new Map();
  const tagCache = new Map();
  const tagPending = new Map();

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

  function stripHtml(raw) {
    const cleaned = String(raw == null ? '' : raw)
      .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    return Jmlis.utils.collapseWhitespace(decodeEntities(cleaned));
  }

  function htmlToPlainText(raw) {
    const text = String(raw == null ? '' : raw)
      .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|h[1-6]|pre|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    return decodeEntities(text)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isPublicHttpsUrl(raw, base) {
    const input = String(raw == null ? '' : raw).trim();
    if (!input) return null;
    const u = Jmlis.url.parse(input, base || undefined);
    if (!u || u.protocol !== 'https:' || u.username || u.password) return null;
    if (u.port && u.port !== '443') return null;
    const host = String(u.hostname || '').toLowerCase();
    if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') ||
        host.endsWith('.local') || host.endsWith('.internal')) return null;
    if (host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
    return u;
  }

  function hostAllowed(raw, domain = SITE.domain) {
    const u = isPublicHttpsUrl(raw);
    if (!u) return false;
    return u.hostname === domain || u.hostname.endsWith('.' + domain);
  }

  function imageAllowed(raw) {
    return Boolean(isPublicHttpsUrl(raw));
  }

  function idValue(id) {
    let value;
    try { value = decodeURIComponent(String(id)); } catch (_) {
      throw Jmlis.error('NOT_FOUND', '图集编号无效');
    }
    if (!/^[\p{L}\p{N}_-]{1,240}$/u.test(value)) {
      throw Jmlis.error('NOT_FOUND', '图集编号无效');
    }
    return value;
  }

  function numberFilter(value) {
    if (value === undefined || value === null || value === '') return '';
    const s = String(value);
    if (!/^[1-9]\d{0,9}$/.test(s)) {
      throw Jmlis.error('CONFIG', '图片筛选参数无效');
    }
    return s;
  }

  function pageNumber(value) {
    return Math.max(1, Math.floor(Number(value) || 1));
  }

  function cleanTitle(post) {
    const raw = stripHtml(post && post.title && post.title.rendered);
    return raw.replace(SITE.titleNoise ? new RegExp(SITE.titleNoise, 'i') : /$^/, '').trim();
  }

  function terms(post, taxonomy) {
    const groups = (post && post._embedded && post._embedded['wp:term']) || [];
    const out = [];
    for (const g of groups) {
      if (!Array.isArray(g)) continue;
      for (const t of g) {
        if (t && t.taxonomy === taxonomy && Number.isInteger(t.id)) out.push(t);
      }
    }
    return out;
  }

  function isBlockAI(ctx) {
    const val = ctx && ctx.settings ? ctx.settings.blockAI : undefined;
    if (val === undefined || val === null || val === '') return false;
    if (val === true || val === 'on' || val === 'true' || val === '1') return true;
    return false;
  }

  function excludes(ctx) {
    const block = isBlockAI(ctx);
    return {
      categories: block ? [...SITE.excludeCategories, ...SITE.aiCategories] : [...SITE.excludeCategories],
      tags: block ? [...SITE.excludeTags, ...SITE.aiTags] : [...SITE.excludeTags],
    };
  }

  function allowed(ctx, post, filters = {}) {
    if (!post || !Number.isSafeInteger(post.id) || post.id < 1) return false;
    const categories = post.categories || [];
    const tags = post.tags || [];
    const blocked = excludes(ctx);
    if (categories.some((c) => blocked.categories.includes(c))) return false;
    if (tags.some((t) => blocked.tags.includes(t))) return false;
    if (filters.category && !categories.includes(Number(filters.category))) return false;
    if (filters.tag && !tags.includes(Number(filters.tag))) return false;
    return true;
  }

  async function extractImages(post) {
    const html = (post && post.content && post.content.rendered) || '';
    const doc = await Jmlis.html.parse(html);
    const out = [];
    const seen = new Set();
    for (const img of doc.select('img')) {
      const url = decodeEntities(img.attr('data-src') || img.attr('data-lazy-src') || img.attr('src') || '').trim();
      const parsed = isPublicHttpsUrl(url);
      if (!parsed || !/\.(?:jpe?g|png|webp|gif)$/i.test(parsed.pathname)) continue;
      const width = Number(img.attr('width')) || 0;
      const height = Number(img.attr('height')) || 0;
      if ((width && height && Math.max(width, height) < 500) || seen.has(url)) continue;
      seen.add(url);
      const page = { url };
      if (width > 0) page.width = width;
      if (height > 0) page.height = height;
      out.push(page);
    }
    return out;
  }

  function videoFormatOf(url, typeAttr) {
    const lowerUrl = String(url || '').toLowerCase();
    const lowerType = String(typeAttr || '').toLowerCase();
    if (/\.m3u8(?:$|\?)/.test(lowerUrl) || lowerType.includes('mpegurl')) return 'hls';
    if (/\.webm(?:$|\?)/.test(lowerUrl) || lowerType.includes('webm')) return 'webm';
    if (/\.m4v(?:$|\?)/.test(lowerUrl)) return 'mp4';
    if (/\.mov(?:$|\?)/.test(lowerUrl)) return 'mp4';
    return 'mp4';
  }

  async function extractVideos(post) {
    const html = (post && post.content && post.content.rendered) || '';
    if (!/<(?:video|source)\b/i.test(html)) return [];
    const doc = await Jmlis.html.parse(html);
    const out = [];
    const seen = new Set();
    const base = (post && post.link) || SITE.home;

    const pushSource = (rawUrl, typeAttr, el, posterUrl) => {
      const url = decodeEntities(rawUrl || '').trim();
      const parsed = isPublicHttpsUrl(url, base);
      if (!parsed) return;
      const isVideoUrl = /\.(?:mp4|m3u8|webm|mov|m4v)(?:$|\?)/i.test(parsed.pathname);
      const isVideoMime = /^video\//i.test(String(typeAttr || '').trim());
      if (!isVideoUrl && !isVideoMime) return;
      if (seen.has(parsed.href)) return;
      seen.add(parsed.href);
      const qualityRaw = (el && (el.attr('data-quality') || el.attr('size') || el.attr('res') || el.attr('label') || el.attr('title'))) || '';
      const quality = Jmlis.utils.collapseWhitespace(String(qualityRaw || '')) || 'default';
      const src = {
        quality: String(quality),
        label: String(quality),
        url: parsed.href,
        format: videoFormatOf(parsed.href, typeAttr),
        headers: { Referer: SITE.home + '/' },
      };
      out.push({ source: src, poster: posterUrl && imageAllowed(posterUrl) ? posterUrl : '' });
    };

    for (const video of doc.select('video')) {
      const poster = decodeEntities(video.attr('poster') || '').trim();
      const directSrc = video.attr('data-src') || video.attr('src') || '';
      if (directSrc) pushSource(directSrc, video.attr('type') || '', video, poster);
      for (const source of video.select('source')) {
        pushSource(source.attr('data-src') || source.attr('src') || '', source.attr('type') || '', source, poster);
      }
    }
    for (const source of doc.select('source')) {
      const typeAttr = source.attr('type') || '';
      const rawUrl = source.attr('data-src') || source.attr('src') || '';
      if (/^video\//i.test(typeAttr) || /\.(?:mp4|m3u8|webm|mov|m4v)(?:$|\?)/i.test(rawUrl)) {
        pushSource(rawUrl, typeAttr, source, '');
      }
    }
    return out;
  }

  async function buildItem(post, prePages, preVideos) {
    const pages = prePages || await extractImages(post);
    const videos = preVideos || await extractVideos(post);
    const heading = cleanTitle(post);
    if ((!pages.length && !videos.length) || !heading) return null;
    const media = ((post && post._embedded && post._embedded['wp:featuredmedia']) || [])[0];
    const mediaUrl = media && media.source_url;
    const useMedia = imageAllowed(mediaUrl);
    const posterUrl = videos[0] && videos[0].poster ? videos[0].poster : '';
    const cover = useMedia ? mediaUrl : (pages[0] ? pages[0].url : posterUrl);
    const size = useMedia ? (media.media_details || {}) : (pages[0] || {});
    const category = terms(post, 'category').map((t) => stripHtml(t.name)).filter(Boolean).join(' · ');
    const out = {
      id: String(post.workID),
      title: heading,
      cover,
      mediaType: !pages.length && videos.length ? 'video' : 'comic',
      pages: pages.length,
      uploaded: post.date || '',
      category,
      tags: terms(post, 'post_tag').map((t) => stripHtml(t.name)).filter(Boolean),
    };
    if (size.width > 0 && size.height > 0) {
      out.coverAspect = size.width / size.height;
    }
    return out;
  }

  function isValidSlug(value) {
    if (typeof value !== 'string' || !value || value.length > 240) return false;
    if (!/^(?:[a-z0-9_-]|%[a-f0-9]{2})+$/i.test(value)) return false;
    try {
      return /^[\p{L}\p{N}_-]+$/u.test(decodeURIComponent(value));
    } catch (_) {
      return false;
    }
  }

  function workSlug(href, base) {
    if (!href) return '';
    const link = isPublicHttpsUrl(href, base);
    if (!link) return '';
    if (link.origin !== CONTENT_ORIGIN && link.origin !== COSPLAY_ORIGIN && link.origin !== HUB_ORIGIN) return '';
    const match = /^\/([^/]+)\/?$/.exec(link.pathname);
    if (!match) return '';
    try {
      return link.hostname + '/' + idValue(match[1]);
    } catch (_) {
      return '';
    }
  }

  async function fetchDoc(ctx, url) {
    const res = await ctx.http.get(url, { timeout: 15000 });
    if (res && (res.status === 404 || res.status === 410)) {
      throw Jmlis.error('NOT_FOUND', '图集不存在', { statusCode: res.status });
    }
    ctx.http.ensureOk(res);
    const doc = await Jmlis.html.parse(String(res.body || ''));
    return { doc, url: res.url || url };
  }

  async function resolveTagId(ctx, slug) {
    if (!isValidSlug(slug)) throw Jmlis.error('PARSE', '标签数据格式无效');
    const known = KNOWN_TAGS.get(slug) || tagCache.get(slug);
    if (known) return known;
    if (tagPending.has(slug)) return tagPending.get(slug);
    const pending = (async () => {
      const res = await ctx.http.get(SITE.home + '/tag/' + slug + '/', { timeout: 12000 });
      ctx.http.ensureOk(res);
      const doc = await Jmlis.html.parse(String(res.body || ''));
      const bodyEl = doc.selectFirst('body');
      const classes = (bodyEl ? bodyEl.attr('class') : '').split(/\s+/).filter(Boolean);
      const canonicalEl = doc.selectFirst('link[rel="canonical"]');
      const canonical = canonicalEl ? canonicalEl.attr('href') : '';
      const targetUrl = SITE.home + '/tag/' + slug + '/';
      const canonicalUrl = canonical ? Jmlis.url.parse(canonical, SITE.home) : null;
      if (!canonicalUrl || decodeURI(canonicalUrl.href) !== decodeURI(targetUrl)) {
        throw Jmlis.error('PARSE', '标签数据格式无效');
      }
      const altEl = doc.selectFirst('link[rel="alternate"][type="application/json"]');
      const alternate = altEl ? altEl.attr('href') : '';
      const archiveMatch = /\/wp-json\/wp\/v2\/tags\/([1-9]\d{0,9})\/?$/.exec(alternate);
      const id = archiveMatch
        ? 'tag-' + archiveMatch[1]
        : classes.find((c) => /^tag-[1-9]\d{0,9}$/.test(c) && c !== 'tag-' + slug);
      if (!id || !classes.includes(id) || !classes.includes('tag')) {
        throw Jmlis.error('PARSE', '标签数据格式无效');
      }
      const value = Number(id.slice(4));
      tagCache.set(slug, value);
      if (tagCache.size > TAG_CACHE_MAX) tagCache.delete(tagCache.keys().next().value);
      return value;
    })();
    tagPending.set(slug, pending);
    try {
      return await pending;
    } finally {
      tagPending.delete(slug);
    }
  }

  async function parseTaxonomy(ctx, article) {
    const classes = (article.attr('class') || '').split(/\s+/).filter(Boolean);
    const categories = PIXI_CATEGORIES
      .filter((term) => classes.includes('category-' + term.slug))
      .map(({ id, slug, name }) => ({ id, slug, name, taxonomy: 'category' }));

    const labels = new Map();
    for (const link of article.select('.tags a[href*="/tag/"]')) {
      const raw = link.attr('href');
      const u = Jmlis.url.parse(raw, SITE.home);
      if (!u || u.origin !== SITE.home) continue;
      const match = /^\/tag\/([^/]+)\/$/.exec(u.pathname);
      if (match && isValidSlug(match[1])) {
        labels.set(match[1].toLowerCase(), Jmlis.utils.collapseWhitespace(link.text()));
      }
    }

    const slugs = new Set(labels.keys());
    const linkedClasses = new Set([...slugs].map((s) => 'tag-' + s.replace(/%[a-f0-9]{2}/gi, '')));
    for (const field of classes) {
      if (field.startsWith('tag-') && !linkedClasses.has(field)) {
        const candidate = field.slice(4);
        if (isValidSlug(candidate)) slugs.add(candidate);
      }
    }

    const resolved = await Jmlis.utils.mapLimit([...slugs], 6, async (slug) => ({
      id: await resolveTagId(ctx, slug),
      slug,
      name: labels.get(slug) || slug,
      taxonomy: 'post_tag',
    }));

    return {
      categories: categories.map((t) => t.id),
      tags: resolved.map((t) => t.id),
      _embedded: { 'wp:term': [categories, resolved] },
    };
  }

  async function resolveArchiveUrl(ctx, filters = {}) {
    const tag = Number(numberFilter(filters.tag));
    const category = Number(numberFilter(filters.category));
    if (tag) {
      let slug = filters.tagSlug ? String(filters.tagSlug) : '';
      if (!slug) {
        for (const [k, v] of KNOWN_TAGS.entries()) {
          if (v === tag) { slug = k; break; }
        }
      }
      if (!slug) {
        for (const [k, v] of tagCache.entries()) {
          if (v === tag) { slug = k; break; }
        }
      }
      if (slug && isValidSlug(slug) && (await resolveTagId(ctx, slug)) === tag) {
        return SITE.home + '/tag/' + slug + '/';
      }
    }
    const found = PIXI_CATEGORIES.find((term) => term.id === category);
    return (found && found.archive) || '';
  }

  function collectSubPageUrls(doc, canonicalUrl) {
    const baseOrigin = canonicalUrl.origin;
    const basePath = canonicalUrl.pathname.replace(/\/?$/, '/');
    const seen = new Set([canonicalUrl.href.split('#')[0]]);
    const out = [];
    for (const a of doc.select('.page-links a[href], a.post-page-numbers[href]')) {
      const u = Jmlis.url.parse(a.attr('href') || '', canonicalUrl.href);
      if (!u || u.origin !== baseOrigin || u.search) continue;
      const clean = u.href.split('#')[0];
      if (seen.has(clean)) continue;
      if (!u.pathname.startsWith(basePath)) continue;
      const rest = u.pathname.slice(basePath.length);
      const pm = /^([1-9]\d{0,2})\/?$/.exec(rest);
      if (!pm) continue;
      const pageNum = Number(pm[1]);
      if (!Number.isSafeInteger(pageNum) || pageNum < 2) continue;
      seen.add(clean);
      out.push({ url: clean, pageNum });
      if (out.length >= MAX_SUB_PAGES) break;
    }
    return out;
  }

  function decodeSlugKey(raw) {
    const s = String(raw == null ? '' : raw).trim();
    const slash = s.indexOf('/');
    if (slash < 0) {
      try { return decodeURIComponent(s); } catch (_) { return s; }
    }
    const host = s.slice(0, slash).toLowerCase();
    const rest = s.slice(slash + 1);
    try { return host + '/' + decodeURIComponent(rest); } catch (_) { return host + '/' + rest; }
  }

  async function loadPost(ctx, value, opts = {}) {
    const fullPages = Boolean(opts && opts.fullPages);
    const tried = (opts && opts._tried) || new Set();
    const workKey = String(value == null ? '' : value).trim();
    const qualified = /^(sexy|cosplay|hub)\.pixibb\.com\/([^/]+)$/.exec(workKey);
    const cosplayID = /^cosplay-([1-9]\d{0,14})$/.exec(workKey);
    const hubID = /^hub-([1-9]\d{0,14})$/.exec(workKey);
    const origin = (qualified && qualified[1] === 'cosplay') || cosplayID
      ? COSPLAY_ORIGIN
      : ((qualified && qualified[1] === 'hub') || hubID ? HUB_ORIGIN : CONTENT_ORIGIN);
    const id = idValue((qualified && qualified[2]) || (cosplayID && cosplayID[1]) || (hubID && hubID[1]) || workKey);
    const numeric = !qualified && /^[1-9]\d{0,14}$/.test(id);
    const originHost = Jmlis.url.parse(origin).hostname;
    const normalizedSlug = decodeSlugKey(originHost + '/' + id);

    let cached = null;
    if (numeric) {
      cached = postCache.get(workKey);
    } else {
      for (const entry of postCache.values()) {
        if (decodeSlugKey(entry.post.workSlug) === normalizedSlug) {
          cached = entry;
          break;
        }
      }
    }
    if (cached && Date.now() - cached.time < POST_CACHE_TTL && (!fullPages || cached.post._allPagesLoaded)) {
      return cached.post;
    }

    tried.add(origin);
    const reqPath = numeric ? '/?p=' + id : '/' + encodeURIComponent(id) + '/';
    let result;
    try {
      result = await fetchDoc(ctx, origin + reqPath);
    } catch (error) {
      if (error && error.code === 'NOT_FOUND' && !qualified && !numeric) {
        const fallbacks = [
          { origin: COSPLAY_ORIGIN, host: 'cosplay.pixibb.com' },
          { origin: HUB_ORIGIN, host: 'hub.pixibb.com' },
        ];
        for (const fb of fallbacks) {
          if (!tried.has(fb.origin)) {
            return loadPost(ctx, fb.host + '/' + id, { ...opts, _tried: tried });
          }
        }
      }
      throw error;
    }

    const { doc, url } = result;
    const article = doc.selectFirst('article[id^="post-"]');
    const canonicalEl = doc.selectFirst('link[rel="canonical"]');
    const canonicalRaw = (canonicalEl ? canonicalEl.attr('href') : '') || url;
    const canonicalUrl = Jmlis.url.parse(canonicalRaw, url);
    const slug = workSlug(canonicalRaw, url);
    const postID = article ? /^post-([1-9]\d{0,14})$/.exec(article.attr('id') || '') : null;

    if (!postID || !slug || !canonicalUrl || canonicalUrl.origin !== origin || (numeric && postID[1] !== id)) {
      throw Jmlis.error('NOT_FOUND', '图集不存在');
    }

    const content = article.selectFirst('.entry-content');
    const heading = article.selectFirst('h1') || doc.selectFirst('h1');
    if (!content || !heading) {
      throw Jmlis.error('PARSE', '图集数据格式无效');
    }

    let combinedHtml = content.innerHtml();
    let allPagesLoaded = false;
    const initialSubPages = collectSubPageUrls(doc, canonicalUrl);
    if (fullPages) {
      if (initialSubPages.length) {
        const visited = new Set([canonicalUrl.href.split('#')[0]]);
        const queue = new Map();
        for (const sp of initialSubPages) {
          if (!visited.has(sp.url)) queue.set(sp.pageNum, sp.url);
        }
        const extraByPage = new Map();
        while (queue.size && visited.size <= MAX_SUB_PAGES) {
          const sortedNums = [...queue.keys()].sort((a, b) => a - b);
          const batchNums = sortedNums.slice(0, 3);
          const batch = batchNums.map((num) => {
            const pageUrl = queue.get(num);
            queue.delete(num);
            visited.add(pageUrl);
            return { pageNum: num, url: pageUrl };
          });
          await Promise.all(batch.map(async ({ pageNum, url: pageUrl }) => {
            try {
              const sub = await fetchDoc(ctx, pageUrl);
              const subArt = sub.doc.selectFirst('article[id^="post-"]') || sub.doc;
              const subContent = subArt.selectFirst('.entry-content');
              if (subContent) extraByPage.set(pageNum, subContent.innerHtml());
              for (const nextSp of collectSubPageUrls(sub.doc, canonicalUrl)) {
                if (!visited.has(nextSp.url) && !queue.has(nextSp.pageNum) && visited.size + queue.size < MAX_SUB_PAGES) {
                  queue.set(nextSp.pageNum, nextSp.url);
                }
              }
            } catch (err) {
              if (err && err.code === 'NOT_FOUND') return;
              throw err;
            }
          }));
        }
        const orderedNums = [...extraByPage.keys()].sort((a, b) => a - b);
        const extraHtmls = orderedNums.map((n) => extraByPage.get(n)).filter(Boolean);
        combinedHtml = [combinedHtml, ...extraHtmls].join('\n');
      }
      allPagesLoaded = true;
    } else if (!initialSubPages.length) {
      allPagesLoaded = true;
    }

    const taxonomy = await parseTaxonomy(ctx, article);
    const ogImg = doc.selectFirst('meta[property="og:image"]');
    const ogW = doc.selectFirst('meta[property="og:image:width"]');
    const ogH = doc.selectFirst('meta[property="og:image:height"]');
    const ogTime = doc.selectFirst('meta[property="article:published_time"]');
    const ogDesc = doc.selectFirst('meta[property="og:description"]');

    const media = ogImg ? ogImg.attr('content') : '';
    const width = Number(ogW ? ogW.attr('content') : 0);
    const height = Number(ogH ? ogH.attr('content') : 0);
    const mediaDetails = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0
      ? { width, height }
      : undefined;

    const workID = (origin === COSPLAY_ORIGIN ? 'cosplay-' : (origin === HUB_ORIGIN ? 'hub-' : '')) + postID[1];
    const post = {
      ...taxonomy,
      id: Number(postID[1]),
      workID,
      workSlug: slug,
      link: canonicalUrl.href,
      title: { rendered: heading.innerHtml() },
      content: { rendered: combinedHtml },
      date: ogTime ? ogTime.attr('content') : '',
      excerpt: { rendered: ogDesc ? ogDesc.attr('content') : '' },
      _allPagesLoaded: allPagesLoaded,
      _embedded: {
        ...taxonomy._embedded,
        'wp:featuredmedia': [{ source_url: media, media_details: mediaDetails }],
      },
    };

    postCache.delete(workID);
    postCache.set(workID, { post, time: Date.now() });
    while (postCache.size > POST_CACHE_MAX) {
      postCache.delete(postCache.keys().next().value);
    }
    return post;
  }

  async function getPost(ctx, value) {
    const post = await loadPost(ctx, value, { fullPages: true });
    if (!allowed(ctx, post)) {
      throw Jmlis.error('BLOCKED', '此图集已被站点的筛选规则屏蔽');
    }
    const pages = await extractImages(post);
    const videos = await extractVideos(post);
    const entry = await buildItem(post, pages, videos);
    if (!entry) {
      throw Jmlis.error('NOT_FOUND', '此图集没有可用图片');
    }
    return { post, pages, videos, entry };
  }

  function cardSlugs(doc, url) {
    const slugs = new Set();
    for (const link of doc.select(SITE.popularSelector)) {
      const slug = workSlug(link.attr('href'), url);
      if (slug) slugs.add(slug);
    }
    return [...slugs];
  }

  async function hydrateSlugs(ctx, slugs, filters, limit = slugs.length) {
    const entries = [];
    for (let start = 0; start < slugs.length && entries.length < limit; start += 6) {
      const slice = slugs.slice(start, start + 6);
      const batch = await Promise.all(slice.map(async (slug) => {
        try {
          const post = await loadPost(ctx, slug);
          if (!allowed(ctx, post, filters)) return null;
          return await buildItem(post);
        } catch (error) {
          if (error && error.code === 'NOT_FOUND') return null;
          throw error;
        }
      }));
      entries.push(...batch.filter(Boolean));
    }
    return entries;
  }

  async function fetchListing(ctx, req, filters, keyword) {
    const page = pageNumber(req && req.page);
    const archive = await resolveArchiveUrl(ctx, filters);
    const listing = Jmlis.url.parse(archive || SITE.home);
    if (/^\/(?:home[12]\/?)?$/.test(listing.pathname)) {
      listing.pathname = keyword ? '/' : '/albums/';
    }
    if (page > 1) {
      listing.pathname = listing.pathname.replace(/\/?$/, '/') + 'page/' + page + '/';
    }
    if (keyword) {
      listing.searchParams.set('s', keyword);
    }

    let result;
    try {
      result = await fetchDoc(ctx, listing.href);
    } catch (error) {
      if (page > 1 && error && error.code === 'NOT_FOUND') {
        return { items: [], page, hasNext: false };
      }
      throw error;
    }

    const { doc, url } = result;
    const slugs = cardSlugs(doc, url);
    if (!slugs.length && !doc.selectFirst('body.search-no-results, .no-results')) {
      throw Jmlis.error('PARSE', '图集数据格式无效');
    }
    const items = await hydrateSlugs(ctx, slugs, filters);
    const hasNext = Boolean(doc.selectFirst('a.next[href], a[rel="next"][href]'));
    return { items, page, hasNext };
  }

  Jmlis.register({
    apiVersion: 1,
    key: SITE.key,
    name: SITE.name,
    version: '1.1.1',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'gallery',
    language: SITE.language,
    color: SITE.color,
    description: SITE.description,
    homepage: SITE.home,
    domains: [SITE.domain],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: SITE.home + '/' },
    linkPatterns: [
      '((?:sexy|cosplay|hub)\\.pixibb\\.com/[^/?#]+)(?:/|[?#]|$)',
    ],
    idPattern: '^(?:(?:cosplay|hub)-)?[1-9]\\d{0,14}$',
    defaultFeed: 'recommend',
    layout: 'masonry',
    pagination: 'infinite',
    detailLayout: 'gallery',
    feeds: [
      { key: 'recommend', label: '推荐', options: FILTERS, layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery' },
      { key: 'latest', label: '最新', options: FILTERS, layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery' },
    ],
    searchHint: '搜索角色、作品名、模特或 Coser',
    searchFilters: FILTERS,
    settings: [
      {
        key: 'blockAI',
        type: 'select',
        label: '屏蔽 AI 图片',
        default: 'off',
        options: [
          { value: 'off', label: '关闭' },
          { value: 'on', label: '开启' },
        ],
      },
    ],
    browseLayout: 'grid',

    async filterOptions(req = {}) {
      if (String((req && req.filter) || '') !== 'category') return [];
      return [
        { value: '', label: '全部' },
        ...PIXI_CATEGORIES.map((term) => ({ value: String(term.id), label: term.name })),
      ];
    },

    async feed(key, req = {}) {
      const filters = (req && req.options) || {};
      if (key === 'latest') {
        return fetchListing(this, req, filters, '');
      }
      if (key !== 'recommend') {
        throw Jmlis.error('CONFIG', '未知图片列表');
      }
      const page = pageNumber(req && req.page);
      const { doc, url } = await fetchDoc(this, SITE.home + SITE.popular);
      const slugs = cardSlugs(doc, url);
      if (!slugs.length) {
        throw Jmlis.error('PARSE', '未找到图片推荐或热门列表');
      }
      const pageSize = 6;
      const start = (page - 1) * pageSize;
      const entries = await hydrateSlugs(this, slugs, filters, start + pageSize + 1);
      return {
        items: entries.slice(start, start + pageSize),
        page,
        hasNext: entries.length > start + pageSize,
      };
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      return fetchListing(this, req, (req && req.filters) || {}, keyword);
    },

    async detail(id) {
      const { post, pages, videos, entry } = await getPost(this, id);
      const groups = ['category', 'post_tag'].map((taxonomy) => {
        const isCat = taxonomy === 'category';
        const tags = terms(post, taxonomy).map((term) => {
          const filters = { [isCat ? 'category' : 'tag']: String(term.id) };
          if (!isCat && term.slug) filters.tagSlug = term.slug;
          return {
            name: stripHtml(term.name),
            keyword: '',
            filters,
          };
        });
        return {
          namespace: isCat ? 'category' : 'tag',
          label: isCat ? '分类' : '标签',
          tags,
        };
      }).filter((g) => g.tags.length > 0);

      let chapters = null;
      if (videos.length > 0) {
        chapters = [];
        if (pages.length > 0) {
          chapters.push({ id: 'images', title: '图集 (' + pages.length + 'P)', mediaType: 'comic' });
        }
        videos.forEach((_, idx) => {
          chapters.push({ id: 'video-' + idx, title: '视频 ' + (idx + 1), mediaType: 'video' });
        });
      }

      return {
        ...entry,
        url: hostAllowed(post.link) ? post.link : SITE.home,
        chapters,
        authors: [],
        description: stripHtml(post.excerpt && post.excerpt.rendered),
        tags: groups,
      };
    },

    async chapter(id) {
      const { pages } = await getPost(this, id);
      return { pages };
    },

    async videos(id, episodeId) {
      const { videos } = await getPost(this, id);
      if (!videos.length) return [];
      const eid = String(episodeId == null ? '' : episodeId).trim();
      const match = /^video-(\d+)$/.exec(eid);
      if (match) {
        const idx = Number(match[1]);
        if (idx >= 0 && idx < videos.length) {
          return [{ ...videos[idx].source, quality: String(videos[idx].source.quality || 'default') }];
        }
      }
      return videos.map((v) => ({ ...v.source, quality: String(v.source.quality || 'default') }));
    },

    async comments(value, req = {}) {
      const post = await loadPost(this, value, { fullPages: false });
      const page = pageNumber(req && req.page);
      const targetParent = req && req.parentId ? String(req.parentId).trim() : '';
      const permalink = Jmlis.url.parse(post.link);
      if (!permalink) {
        throw Jmlis.error('PARSE', '评论链接无效');
      }
      if (page > 1) {
        permalink.pathname = permalink.pathname.replace(/\/?$/, '/') + 'comment-page-' + page + '/';
      }
      const { doc } = await fetchDoc(this, permalink.href);
      const rows = doc.select('#comments li[id^="comment-"]');

      // Compute immediate parent IDs from document-order nesting (no parentElement/closest in runtime).
      const parentById = new Map();
      const childCounts = new Map();
      for (const row of rows) {
        const m = /^comment-(\d+)$/.exec(row.attr('id') || '');
        if (!m) continue;
        const cid = m[1];
        for (const desc of row.select('li[id^="comment-"]')) {
          const dm = /^comment-(\d+)$/.exec(desc.attr('id') || '');
          if (dm && dm[1] !== cid) {
            parentById.set(dm[1], cid);
          }
        }
      }
      for (const pid of parentById.values()) {
        childCounts.set(pid, (childCounts.get(pid) || 0) + 1);
      }

      const items = [];
      for (const row of rows) {
        const m = /^comment-(\d+)$/.exec(row.attr('id') || '');
        if (!m) continue;
        const id = m[1];
        const parentId = parentById.get(id) || '';
        if (parentId !== targetParent) continue;

        const comment = row.selectFirst('.comment-body');
        const content = comment ? comment.selectFirst('.comment-content') : null;
        if (!content) continue;
        const body = htmlToPlainText(content.innerHtml());
        if (!body) continue;

        const fnEl = comment.selectFirst('.comment-author .fn');
        const replyEl = comment.selectFirst('[data-commentid]');
        const timeEl = comment.selectFirst('time');
        const authorName = (fnEl ? Jmlis.utils.collapseWhitespace(fnEl.text()) : '') ||
          (replyEl ? replyEl.attr('data-replyto') : '') ||
          '匿名用户';
        const replyCount = childCounts.get(id) || 0;

        items.push({
          id,
          author: { name: authorName },
          body,
          date: timeEl ? (timeEl.attr('datetime') || '') : '',
          likes: 0,
          replyCount,
          repliesAvailable: replyCount > 0,
          replies: [],
        });
      }

      return {
        items,
        page,
        hasNext: Boolean(doc.selectFirst('#comments a.next.page-numbers[href]')),
      };
    },
  });
})();
