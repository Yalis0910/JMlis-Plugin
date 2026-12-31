(() => {
  const BASE = 'https://www.xvideos.com';
  const ORIGIN = 'https://www.xvideos.com';
  const DOMAIN = 'xvideos.com';
  const tagCache = new Map();

  const TAG_GROUPS = [
    { value: 'popular', label: '热门' },
    { value: '09', label: '0–9' },
    ...'abcdefghijklmnopqrstuvwxyz'.split('').map((v) => ({ value: v, label: v.toUpperCase() })),
  ];

  const SEARCH_FILTERS = [
    {
      key: 'sort',
      label: '排序',
      default: 'relevance',
      options: [
        { value: 'relevance', label: '相关度' },
        { value: 'uploaddate', label: '最新' },
        { value: 'rating', label: '评分' },
        { value: 'length', label: '时长' },
        { value: 'views', label: '最多观看' },
      ],
    },
    {
      key: 'datef',
      label: '周期',
      default: 'all',
      options: [
        { value: 'all', label: '不限' },
        { value: 'today', label: '最近三天' },
        { value: 'week', label: '本周' },
        { value: 'month', label: '本月' },
        { value: '3month', label: '最近三个月' },
        { value: '6month', label: '最近六个月' },
      ],
    },
    {
      key: 'quality',
      label: '清晰度',
      default: 'all',
      options: [
        { value: 'all', label: '不限' },
        { value: 'hd', label: '720P +' },
        { value: '1080P', label: '1080P +' },
      ],
    },
  ];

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

  function parseSiteUrl(raw, base = BASE) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const h = String(u.hostname || '').toLowerCase();
    if (h !== DOMAIN && !h.endsWith('.' + DOMAIN)) return null;
    return u;
  }

  function validId(id) {
    const value = String(id || '').trim();
    if (
      value.length > 2048 ||
      !/^video\.[a-z0-9]{5,32}\/[a-zA-Z0-9_%./-]+$/.test(value) ||
      /(?:^|\/)\.\.(?:\/|$)/.test(value) ||
      /%(?![0-9a-f]{2})|%2[ef]|%5c/i.test(value)
    ) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return value;
  }

  function pageUrl(value) {
    const u = Jmlis.url.parse(String(value || '').trim(), BASE);
    if (!u) throw Jmlis.error('CONFIG', '视频列表地址无效');
    return u.href;
  }

  function decodeCommonEntities(input) {
    const map = {
      lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lcub: '{', rcub: '}',
      colon: ':', comma: ',', semi: ';', excl: '!', quest: '?',
      sol: '/', bsol: '\\', period: '.', hyphen: '-', ndash: '–', mdash: '—',
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    };
    return String(input || '').replace(/&([a-z]+);/gi, (full, name) => {
      const k = String(name).toLowerCase();
      return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : full;
    });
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

  async function htmlToText(html) {
    const s = String(html || '');
    if (!s.trim()) return '';
    const doc = await Jmlis.html.parse(s);
    return astText(doc.__raw, true);
  }

  async function getPage(ctx, url) {
    const res = await ctx.http.get(url, { timeout: 30000 });
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `成人视频请求失败 (HTTP ${res.status})`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', '影片页面过大');
    const finalParsed = parseSiteUrl(res.url || url, url);
    const finalUrl = finalParsed ? finalParsed.href : String(res.url || url);
    const doc = await Jmlis.html.parse(body);
    return { html: body, doc, url: finalUrl };
  }

  function parseJsonLd(html) {
    const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(String(html || ''))) !== null) {
      try {
        const obj = JSON.parse(m[1] || '');
        const list = Array.isArray(obj) ? obj : [obj];
        for (const item of list) {
          if (item && (item['@type'] === 'VideoObject' || item.contentUrl || item.uploadDate)) {
            return item;
          }
        }
      } catch (_) {}
    }
    return null;
  }

  function parseIsoDuration(iso) {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(String(iso || '').trim());
    if (!m) return '';
    const total = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const min = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(min)}:${pad(s)}` : `${min}:${pad(s)}`;
  }

  function qualityFromUrl(url, fallback) {
    const m = /(?:^|[^\d])(2160|1440|1080|720|540|480|360|240)p?(?:[^\d]|$)/i.exec(String(url || ''));
    if (m) return `${m[1]}p`;
    return fallback || 'auto';
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const c of doc.select('div.thumb-block')) {
      const a = c.selectFirst('.title a[href]') || c.selectFirst('a[href^="/video."]');
      const img = c.selectFirst('img');
      const href = a ? a.attr('href') : '';
      const title = a ? decodeCommonEntities(Jmlis.utils.collapseWhitespace(a.text())) : '';
      const rawCover = img ? (img.attr('data-src') || img.attr('src')) : '';
      const cover = safeHttps(rawCover, BASE);
      if (!href || !title || !cover) continue;
      const u = parseSiteUrl(href, BASE);
      if (!u) continue;
      let id;
      try {
        id = validId(u.pathname.slice(1));
      } catch (_) {
        continue;
      }
      const encMatch = /^video\.([^/]+)/.exec(id);
      if (!encMatch || seen.has(encMatch[1])) continue;
      seen.add(encMatch[1]);
      const durEl = c.selectFirst('.duration');
      const viewsEl = c.selectFirst('.views-count');
      const upEl = c.selectFirst('.name');
      const views = viewsEl ? Jmlis.utils.parseCount(viewsEl.text()) : 0;
      const uploader = upEl ? Jmlis.utils.collapseWhitespace(upEl.text()) : '';
      const item = {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url: `${BASE}/${id}`,
        duration: durEl ? Jmlis.utils.collapseWhitespace(durEl.text()) : '',
      };
      if (views > 0) item.views = views;
      if (uploader) item.uploader = uploader;
      items.push(item);
    }
    return items;
  }

  function parseRelatedItems(html, selfId) {
    const marker = 'video_related=[';
    const start = html.indexOf(marker);
    if (start < 0) return [];
    const arrStart = start + 'video_related='.length;
    let depth = 0;
    let quoted = false;
    let end = -1;
    for (let i = arrStart; i < html.length && end < 0; i++) {
      const c = html[i];
      if (quoted) {
        if (c === '\\') i++;
        else if (c === '"') quoted = false;
      } else if (c === '"') {
        quoted = true;
      } else if (c === '[' || c === '{') {
        depth++;
      } else if ((c === ']' || c === '}') && --depth === 0) {
        end = i + 1;
      }
    }
    if (end < 0) return [];
    let data;
    try {
      data = JSON.parse(html.slice(arrStart, end));
    } catch (_) {
      return [];
    }
    const items = [];
    const seen = new Set();
    for (const v of Array.isArray(data) ? data.slice(0, 100) : []) {
      if (!v || typeof v.u !== 'string' || typeof v.i !== 'string') continue;
      const cover = safeHttps(v.i, BASE);
      const u = parseSiteUrl(v.u, BASE);
      if (!cover || !u) continue;
      let itemId;
      try {
        itemId = validId(u.pathname.slice(1));
      } catch (_) {
        continue;
      }
      const encMatch = /^video\.([^/]+)/.exec(itemId);
      const title = Jmlis.utils.collapseWhitespace(v.tf || v.t || '');
      if (!encMatch || !title || itemId === selfId || seen.has(encMatch[1])) continue;
      seen.add(encMatch[1]);
      const views = Jmlis.utils.parseCount(String(v.n || ''));
      const item = {
        id: itemId,
        title,
        cover,
        coverAspect: 16 / 9,
        url: `${BASE}/${itemId}`,
        duration: String(v.d || ''),
      };
      if (views > 0) item.views = views;
      if (v.pn) item.uploader = String(v.pn);
      items.push(item);
    }
    return items;
  }

  async function listing(ctx, url, req = {}, kind = 'feed') {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    if (page > 1 && !req.cursor) throw Jmlis.error('CONFIG', '请按顺序加载视频列表');
    const { doc, url: finalUrl } = await getPage(ctx, pageUrl(req.cursor || url));
    let cursor = null;
    for (const a of doc.select('.pagination a[href], .pagination3 a[href]')) {
      const u = Jmlis.url.parse(a.attr('href'), finalUrl);
      if (!u) continue;
      const pathNum = /\/(\d+)\/?$/.exec(u.pathname);
      const index = kind === 'feed'
        ? (pathNum ? pathNum[1] : null)
        : (u.searchParams.get('p') || (pathNum ? pathNum[1] : null));
      if (index !== null && index !== undefined && Number(index) === page) {
        cursor = pageUrl(u.href);
        break;
      }
    }
    return {
      items: parseCards(doc),
      page,
      hasNext: Boolean(cursor),
      cursor,
    };
  }

  async function getTagIndex(ctx, group) {
    const g = String(group || 'popular');
    if (g !== 'popular' && !/^(?:09|[a-z])$/.test(g)) {
      throw Jmlis.error('CONFIG', '视频标签无效');
    }
    const cached = tagCache.get(g);
    if (cached && Date.now() - cached.time < 300000) return cached.rows;
    const { doc } = await getPage(ctx, `${BASE}/tags${g === 'popular' ? '' : '/' + g}`);
    const seen = new Set();
    const rows = [];
    for (const link of doc.select('#tags a[href]')) {
      const href = link.attr('href');
      const match = /^\/tags\/([a-z0-9][a-z0-9_-]*)\/?$/i.exec(href || '');
      if (!match) continue;
      const bEl = link.selectFirst('b');
      const label = Jmlis.utils.collapseWhitespace((bEl || link).text());
      const value = '/tags/' + match[1];
      if (!label || seen.has(value.toLowerCase())) continue;
      seen.add(value.toLowerCase());
      const badgeEl = link.selectFirst('.navbadge');
      const count = badgeEl ? (Jmlis.utils.parseCount(badgeEl.text().replace(/,/g, '')) || 0) : 0;
      rows.push({ value, label, count });
    }
    rows.sort((a, b) => b.count - a.count);
    if (!rows.length || rows.length > 50000) throw Jmlis.error('PARSE', '未找到标签列表');
    tagCache.set(g, { time: Date.now(), rows });
    while (tagCache.size > 4) tagCache.delete(tagCache.keys().next().value);
    return rows;
  }

  async function buildThreadComments(data, ids, depth = 0) {
    if (depth > 4) throw Jmlis.error('PARSE', '评论数据无效');
    const out = [];
    for (const id of ids) {
      const row = data.posts && data.posts[id];
      if (!row || typeof row !== 'object') throw Jmlis.error('PARSE', '评论数据无效');
      if (row.private || row.deleted) continue;
      if (String(row.id) !== id || typeof row.message !== 'string') {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const body = await htmlToText(row.message);
      if (!body) continue;
      const childCount = data.children && data.children[id] !== undefined ? data.children[id] : row.nb_children;
      const replyCount = Math.max(0, Number(childCount) || 0);
      let replies = [];
      if (row.replies && Array.isArray(row.replies.ids) && row.replies.ids.length) {
        const rIds = row.replies.ids.map(String);
        const end = rIds.indexOf(String(row.replies.id_post_end));
        if (end < 0 || rIds.some((v) => !/^\d{1,40}$/.test(v)) || new Set(rIds).size !== rIds.length) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        replies = await buildThreadComments(row.replies, rIds.slice(0, end + 1), depth + 1);
      }
      out.push({
        id,
        author: {
          name: String(row.name || '匿名'),
          avatar: safeHttps(row.pic, BASE),
        },
        body,
        date: typeof row.date === 'string' ? row.date : '',
        likes: Math.max(0, Number(row.votes && row.votes.nb) || 0),
        replyCount,
        replies,
        repliesAvailable: replyCount > replies.length,
      });
    }
    return out;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'xvideos',
    name: 'XVideos',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#E31B23',
    description: '综合成人视频，支持排行、标签分类、搜索、评论和高清播放',
    homepage: BASE,
    domains: [DOMAIN],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['xvideos\\.com/(video\\.[a-z0-9]+/[^?#\\s]+)(?:[?#]|$)'],
    idPattern: '^video\\.[a-z0-9]{5,32}/[a-zA-Z0-9_%./-]+$',
    defaultFeed: 'ranking',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'ranking', label: '排行榜', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '标签',
        layout: 'grid',
        pagination: 'paged',
        options: [
          {
            key: 'tagGroup',
            label: '索引',
            default: 'popular',
            options: TAG_GROUPS,
          },
          {
            key: 'tagRange',
            label: '范围',
            default: '1',
            dynamic: true,
            dependsOn: ['tagGroup'],
            options: [],
          },
          {
            key: 'tag',
            label: '标签',
            default: '',
            dynamic: true,
            dependsOn: ['tagGroup', 'tagRange'],
            options: [],
          },
        ],
      },
    ],
    searchHint: '搜索作品名或标签',
    searchFilters: SEARCH_FILTERS,

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories') return [];
      const values = req.values || {};
      const rows = await getTagIndex(this, values.tagGroup || 'popular');
      if (req.filter === 'tagRange') {
        const count = Math.ceil(rows.length / 100);
        return Array.from({ length: count }, (_, i) => ({
          value: String(i + 1),
          label: `${i * 100 + 1}–${Math.min((i + 1) * 100, rows.length)}`,
        }));
      }
      if (req.filter !== 'tag') return [];
      const page = Number(values.tagRange || '1');
      if (!Number.isInteger(page) || page < 1 || page > Math.ceil(rows.length / 100)) {
        throw Jmlis.error('CONFIG', '视频标签无效');
      }
      return [
        { value: '', label: '全部' },
        ...rows.slice((page - 1) * 100, page * 100).map(({ value, label }) => ({ value, label })),
      ];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const tag = req.options && req.options.tag;
        if (tag) {
          if (typeof tag !== 'string' || !/^\/tags\/[a-z0-9][a-z0-9_-]*$/i.test(tag)) {
            throw Jmlis.error('CONFIG', '视频标签无效');
          }
          return listing(this, `${BASE}${tag}`, req, 'search');
        }
        return listing(this, `${BASE}/best`, req, 'feed');
      }
      if (key !== 'ranking') throw Jmlis.error('CONFIG', '未知视频列表');
      return listing(this, `${BASE}/best`, req, 'feed');
    },

    async search(req = {}) {
      const filters = req.filters || {};
      const sort = String(filters.sort || 'relevance');
      if (!['relevance', 'uploaddate', 'rating', 'length', 'views'].includes(sort)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const datef = String(filters.datef || 'all');
      if (!['all', 'today', 'week', 'month', '3month', '6month'].includes(datef)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const quality = String(filters.quality || 'all');
      if (!['all', 'hd', '1080P'].includes(quality)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const keyword = String(req.keyword || '').trim();
      const tag = filters.tag;
      if (tag !== undefined && tag !== '') {
        if (typeof tag !== 'string' || !/^\/tags\/[a-z0-9][a-z0-9_-]*$/i.test(tag)) {
          throw Jmlis.error('CONFIG', '视频标签无效');
        }
        if (keyword) {
          const tagSlug = tag.slice('/tags/'.length).replace(/[-_]+/g, ' ').trim();
          const combined = `${keyword} ${tagSlug}`.trim();
          const qs = Jmlis.url.buildQuery({ k: combined, sort, datef, quality });
          return listing(this, `${BASE}/?${qs}`, req, 'search');
        }
        const tagParams = {};
        if (sort !== 'relevance') tagParams.sort = sort;
        if (datef !== 'all') tagParams.datef = datef;
        if (quality !== 'all') tagParams.quality = quality;
        const qs = Jmlis.url.buildQuery(tagParams);
        return listing(this, `${BASE}${tag}${qs ? `?${qs}` : ''}`, req, 'search');
      }
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const qs = Jmlis.url.buildQuery({ k: keyword, sort, datef, quality });
      return listing(this, `${BASE}/?${qs}`, req, 'search');
    },

    async detail(value) {
      const id = validId(value);
      const url = `${BASE}/${id}`;
      const { html, doc } = await getPage(this, url);
      const ogTitle = doc.selectFirst('meta[property="og:title"]');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const title = ogTitle ? decodeCommonEntities(Jmlis.utils.collapseWhitespace(ogTitle.attr('content'))) : '';
      const cover = safeHttps(ogImg ? ogImg.attr('content') : '', BASE);
      if (!title || !cover) throw Jmlis.error('PARSE', '成人视频详情解析失败');

      const ld = parseJsonLd(html);
      const metaContainer = doc.selectFirst('.video-metadata, #video-metadata, .video-tags-list');
      const tagLinks = metaContainer
        ? metaContainer.select('a[href^="/tags/"]')
        : doc.select('.is-keyword[href^="/tags/"], .video-tags-list a[href^="/tags/"]');
      const tags = [];
      const seenTags = new Set();
      for (const a of tagLinks) {
        const tag = a.attr('href');
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (name && /^\/tags\/[a-z0-9_-]+\/?$/i.test(tag) && !seenTags.has(tag)) {
          seenTags.add(tag);
          tags.push({ name, keyword: '', filters: { tag: tag.replace(/\/$/, '') } });
        }
      }

      const descEl = doc.selectFirst('.video-description, #video-description, p.video-description');
      const ogDesc = doc.selectFirst('meta[property="og:description"]') ||
        doc.selectFirst('meta[name="description"]');
      const description = decodeCommonEntities(Jmlis.utils.collapseWhitespace(
        (ld && ld.description ? String(ld.description) : '') ||
        (descEl ? descEl.text() : '') ||
        (ogDesc ? ogDesc.attr('content') : '')
      ));

      const uploaderEl = doc.selectFirst(
        '.video-metadata .main-uploader .name, .main-uploader a .name, .main-uploader a, a.uploader-tag .name'
      );
      const uploader = uploaderEl ? Jmlis.utils.collapseWhitespace(uploaderEl.text()) : '';
      const authors = uploader ? [uploader] : [];
      if (!authors.length && ld && ld.author) {
        const aName = typeof ld.author === 'string' ? ld.author : (ld.author.name || '');
        if (String(aName).trim()) authors.push(String(aName).trim());
      }

      let views;
      const viewsEl = doc.selectFirst('#v-views strong.mobile-hide, #v-views .mobile-hide, .nb-views');
      if (viewsEl) {
        const parsed = Jmlis.utils.parseCount(viewsEl.text());
        if (Number.isFinite(parsed) && parsed >= 0) views = parsed;
      }
      if (views === undefined && ld && ld.interactionStatistic) {
        const list = Array.isArray(ld.interactionStatistic)
          ? ld.interactionStatistic
          : [ld.interactionStatistic];
        for (const st of list) {
          if (st && /WatchAction|View/i.test(String(st.interactionType || '')) && st.userInteractionCount != null) {
            const n = Number(st.userInteractionCount);
            if (Number.isFinite(n) && n >= 0) {
              views = Math.floor(n);
              break;
            }
          }
        }
      }

      const likesEl = doc.selectFirst('.vote-action-good .rating-good-nbr, .rating-good-nbr');
      const likesText = likesEl ? Jmlis.utils.collapseWhitespace(likesEl.text()) : '';
      const likes = likesText ? likesText : undefined;

      const durEl = doc.selectFirst('h2.page-title .duration');
      const duration = (durEl ? Jmlis.utils.collapseWhitespace(durEl.text()) : '') ||
        (ld && ld.duration ? parseIsoDuration(ld.duration) : '');
      const uploaded = ld && ld.uploadDate ? String(ld.uploadDate).trim() : '';

      const stats = {};
      if (views !== undefined) stats.views = views;
      if (likes !== undefined) stats.likes = likes;
      const detailObj = {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url,
        duration,
        uploaded,
        description,
        authors,
        uploader: uploader || authors[0] || '',
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
        singleChapterId: id,
        related: parseRelatedItems(html, id),
      };
      if (views !== undefined) detailObj.views = views;
      if (likes !== undefined) detailObj.likes = likes;
      if (Object.keys(stats).length) detailObj.stats = stats;
      if (uploader || authors[0]) {
        detailObj.authorSearch = { keyword: uploader || authors[0] };
      }
      return detailObj;
    },

    async comments(value, req = {}) {
      const work = validId(value);
      const parent = req.parentId != null && String(req.parentId).trim() !== '' ? String(req.parentId).trim() : '0';
      const sort = req.sort && req.sort !== 'default' ? String(req.sort) : 'top';
      let page = Math.max(1, Math.floor(Number(req.page) || 1));
      let cursor = null;
      if (!['top', 'new'].includes(sort) || !/^\d{1,40}$/.test(parent) || !Number.isSafeInteger(page)) {
        throw Jmlis.error('CONFIG', '评论参数无效');
      }
      if (req.cursor != null && req.cursor !== '') {
        try {
          cursor = JSON.parse(String(req.cursor));
        } catch (_) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
        if (
          !cursor ||
          cursor.work !== work ||
          cursor.sort !== sort ||
          cursor.parent !== parent ||
          !/^\d{1,40}$/.test(cursor.after) ||
          !Array.isArray(cursor.loaded) ||
          !cursor.loaded.length ||
          cursor.loaded.some((cid) => typeof cid !== 'string' || !/^\d{1,40}$/.test(cid)) ||
          new Set(cursor.loaded).size !== cursor.loaded.length ||
          cursor.loaded[cursor.loaded.length - 1] !== cursor.after
        ) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
      } else if (page > 1) {
        return { items: [], page, hasNext: false };
      }

      const url = `${BASE}/${work}`;
      const { html } = await getPage(this, url);
      const internalMatch = /["']id_video["']\s*:\s*(\d+)/.exec(html);
      if (!internalMatch) return { items: [], page, hasNext: false };
      const internal = internalMatch[1];

      const fetchPage = async (state) => {
        const res = this.http.ensureOk(await this.http.post(
          `${BASE}/threads/video-comments/get-posts/${sort}/${internal}/${parent}/${(state && state.after) || '0'}`,
          {
            body: Jmlis.url.buildQuery({
              loaded_ids: state ? state.loaded.join(',') : '',
              load_all: '0',
            }),
            headers: {
              Referer: url,
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-Requested-With': 'XMLHttpRequest',
            },
            timeout: 30000,
          }
        ));
        let data;
        try {
          data = JSON.parse(String(res.body || ''));
        } catch (_) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        const posts = data && data.posts;
        if (
          !data ||
          data.result !== true ||
          !posts ||
          !Array.isArray(posts.ids) ||
          !posts.posts ||
          typeof posts.posts !== 'object' ||
          posts.ids.some((cid) => typeof cid !== 'string' || !/^\d{1,40}$/.test(cid)) ||
          new Set(posts.ids).size !== posts.ids.length ||
          !Number.isInteger(posts.nb_after) ||
          posts.nb_after < 0
        ) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        return posts;
      };

      let data = await fetchPage(cursor);
      let reset = false;
      if (cursor && cursor.loaded.some((cid, idx) => data.ids[idx] !== cid)) {
        cursor = null;
        page = 1;
        reset = true;
        data = await fetchPage(null);
      }
      const end = data.ids.indexOf(String(data.id_post_end));
      if (data.ids.length && end < 0) throw Jmlis.error('PARSE', '评论数据无效');
      const loaded = data.ids.slice(0, end + 1);
      const previous = new Set(cursor ? cursor.loaded : []);
      const fresh = loaded.filter((cid) => !previous.has(cid));
      const items = await buildThreadComments(data, fresh);
      const hasNext = data.nb_after > 0 && fresh.length > 0;
      const next = hasNext
        ? JSON.stringify({ work, sort, parent, after: data.id_post_end, loaded })
        : null;
      if (next && next.length > 65536) throw Jmlis.error('PARSE', '评论数据无效');
      return {
        items,
        page,
        reset,
        hasNext,
        cursor: next,
        total: Number.isFinite(Number(data.nb_posts_total)) ? Number(data.nb_posts_total) : undefined,
      };
    },

    async videos(value) {
      const referer = `${BASE}/${validId(value)}`;
      const { html } = await getPage(this, referer);
      const videos = [];
      const seen = new Set();
      const pairs = [
        ['setVideoHLS', 'HLS', 'hls', 'auto'],
        ['setVideoUrlHigh', '高清', 'mp4', 'hd'],
        ['setVideoUrlLow', '标清', 'mp4', 'sd'],
      ];
      for (const [method, label, format, defaultQ] of pairs) {
        const match = new RegExp(`html5player\\.${method}\\(['"]([^'"\\s]+)['"]\\)`).exec(html);
        const url = match ? safeHttps(match[1].replace(/\\\//g, '/'), BASE) : '';
        if (url && !seen.has(url)) {
          seen.add(url);
          const q = qualityFromUrl(url, defaultQ);
          videos.push({
            quality: q,
            label: q !== defaultQ && /^\d+p$/i.test(q) ? q.toUpperCase() : label,
            format,
            url,
            headers: { Referer: referer },
          });
        }
      }
      const ldRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
      let lm;
      while ((lm = ldRe.exec(html)) !== null) {
        try {
          const ld = JSON.parse(lm[1] || '');
          const list = Array.isArray(ld) ? ld : [ld];
          for (const node of list) {
            if (!node || typeof node !== 'object') continue;
            const rawUrl = typeof node.contentUrl === 'string' ? node.contentUrl : '';
            const url = safeHttps(rawUrl.replace(/\\\//g, '/'), BASE);
            if (!url || seen.has(url)) continue;
            const isHls = /\.m3u8(?:[?#]|$)/i.test(url);
            seen.add(url);
            const q = qualityFromUrl(url, 'auto');
            videos.push({
              quality: q,
              label: isHls ? 'HLS' : (q !== 'auto' ? q.toUpperCase() : '原画'),
              format: isHls ? 'hls' : 'mp4',
              url,
              headers: { Referer: referer },
            });
          }
        } catch (_) {}
      }
      if (!videos.length) throw Jmlis.error('UNSUPPORTED', '此影片没有可用的播放地址');
      videos[0].preferred = true;
      return videos;
    },

    async webVideo(value) {
      return {
        url: `${BASE}/${validId(value)}`,
        navigationDomains: [DOMAIN],
      };
    },
  });
})();
