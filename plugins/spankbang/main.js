(() => {
  const BASE = 'https://spankbang.com';
  const ORIGIN = 'https://spankbang.com';
  const DOMAIN = 'spankbang.com';
  let categoryCache = null;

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

  function idValue(value) {
    const id = String(value || '').replace('/video/', '/');
    const m = /^([a-z0-9]{1,12})\/([^/?#]{1,240})$/.exec(id);
    if (!m || /[\\\s]/.test(id)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    let slug;
    try {
      slug = decodeURIComponent(m[2]);
    } catch (_) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    if (/[/?#\\\x00-\x1f\x7f]/.test(slug) || !slug.trim() || slug === '.' || slug === '..') {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return id;
  }

  function workUrl(value) {
    const id = idValue(value);
    const split = id.indexOf('/');
    return `${BASE}/${id.slice(0, split)}/video/${id.slice(split + 1)}`;
  }

  function unescapeHtmlEntities(input) {
    return String(input || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;/gi, "'")
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = Number(dec);
        return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
      });
  }

  function parseCookieHeader(header) {
    const map = {};
    for (const part of String(header || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (key) map[key] = val;
    }
    return map;
  }

  async function readCookies(ctx) {
    try {
      if (!ctx.cookies || typeof ctx.cookies.get !== 'function') return {};
      const raw = await ctx.cookies.get(`${BASE}/`);
      if (typeof raw === 'string') return parseCookieHeader(raw);
      if (raw && typeof raw === 'object') return raw;
    } catch (_) {}
    return {};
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

  async function getPage(ctx, url) {
    if (!parseSiteUrl(url, BASE)) throw Jmlis.error('CONFIG', '视频列表地址无效');
    const res = ctx.http.ensureOk(await ctx.http.get(url, { timeout: 30000 }));
    const body = String(res.body || '');
    const doc = await Jmlis.html.parse(body);
    const gate = doc.selectFirst('#av-wrapper') ||
      (
        /\s(?:ID|Id|iD)\s*=\s*["']?av-wrapper/.test(body) &&
        Boolean(astFindFirst(doc.__raw, (n) => astAttr(n, 'id') === 'av-wrapper'))
      );
    if (gate) {
      const cookies = await readCookies(ctx);
      const parts = String(cookies.av || '').split(':');
      const type = parts[0];
      const required = parts[1];
      const accepted = (type === 'simple' && cookies.age_pass === '1') ||
        (type === 'advanced' && required === 'False');
      if (!accepted) {
        throw Jmlis.error('CONFIRM_REQUIRED', '站点年龄确认未自动完成，请重试', { url: res.url || url });
      }
    }
    const finalParsed = parseSiteUrl(res.url || url, url);
    return { html: body, doc, url: finalParsed ? finalParsed.href : String(res.url || url) };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    const sel = '[data-testid="video-item"] a[href*="/video/"], a[data-testid="video-item"][href*="/video/"], .video-item a[href*="/video/"]';
    for (const a of doc.select(sel)) {
      const img = a.selectFirst('img');
      if (!img) continue;
      const u = parseSiteUrl(a.attr('href'), BASE);
      const m = u && /^\/([a-z0-9]{1,12})\/video\/([^/]+)\/?$/.exec(u.pathname);
      if (!m || seen.has(m[1])) continue;
      const src = img.attr('data-src') || img.attr('data-original') || img.attr('src');
      const cover = safeHttps(src, BASE);
      const titleEl = a.selectFirst('.title');
      const title = [
        img.attr('alt'),
        a.attr('title'),
        a.attr('aria-label'),
        titleEl ? titleEl.text() : '',
      ].map((s) => Jmlis.utils.collapseWhitespace(s || '')).find(Boolean);
      if (!title) continue;
      let id;
      try {
        id = idValue(`${m[1]}/${m[2]}`);
      } catch (_) {
        continue;
      }
      seen.add(m[1]);
      items.push({
        id,
        title,
        cover,
        url: u.href,
        coverAspect: 16 / 9,
      });
    }
    return items;
  }

  async function categoryDirectory(ctx) {
    if (categoryCache && Date.now() - categoryCache.time < 120000) {
      return categoryCache.values;
    }
    const leafRe = /^\/s\/[a-zA-Z0-9_%+-]+\/$/;
    const indexRe = /^\/tags\/?$/;
    const values = new Map();
    const indexes = new Set();

    const collect = (doc) => {
      for (const a of doc.select('a[href]')) {
        const u = Jmlis.url.parse(a.attr('href'), BASE);
        if (
          !u ||
          u.origin !== ORIGIN ||
          u.username ||
          u.password ||
          u.search ||
          u.hash ||
          /%2f|%5c|%2e|%00/i.test(u.pathname)
        ) {
          continue;
        }
        try {
          if (/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(u.pathname))) continue;
        } catch (_) {
          continue;
        }
        const label = Jmlis.utils.collapseWhitespace(a.text());
        if (leafRe.test(u.pathname) && label && label.length <= 256 && !values.has(u.pathname)) {
          values.set(u.pathname, label);
        } else if (indexRe.test(u.pathname)) {
          indexes.add(u.pathname);
        }
      }
    };

    const homePage = await getPage(ctx, `${BASE}/`);
    collect(homePage.doc);
    for (const path of [...indexes].slice(0, 1)) {
      const idxPage = await getPage(ctx, `${BASE}${path}`);
      collect(idxPage.doc);
    }
    if (!values.size || values.size > 10000) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    const rows = [...values].map(([value, label]) => ({ value, label }));
    categoryCache = { time: Date.now(), values: rows };
    return rows;
  }

  async function listing(ctx, req = {}, keyword) {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const base = keyword === undefined
      ? '/'
      : `/s/${encodeURIComponent(keyword.toLowerCase()).replace(/%20/g, '+')}/`;
    let url = `${BASE}${base}`;
    if (page > 1) {
      const u = parseSiteUrl(req.cursor, BASE);
      if (!u) throw Jmlis.error('CONFIG', '分页链接无效');
      url = u.href;
    }
    const { doc } = await getPage(ctx, url);
    const items = parseCards(doc);
    if (!items.length && keyword === undefined && page === 1) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    let cursor = null;
    for (const a of doc.select('a[href]')) {
      if (Jmlis.utils.collapseWhitespace(a.text()) !== String(page + 1)) continue;
      const u = parseSiteUrl(a.attr('href'), BASE);
      if (
        u &&
        (keyword === undefined ? /^\/trending_videos\//.test(u.pathname) : u.pathname.startsWith(base))
      ) {
        cursor = u.href;
        break;
      }
    }
    return { items, page, hasNext: Boolean(cursor), cursor };
  }

  function qualityRank(q) {
    const s = String(q == null ? '' : q).toLowerCase();
    const m = /(\d+)/.exec(s);
    if (m) return Number(m[1]);
    if (s === 'auto' || s === 'hls') return 1;
    return 0;
  }

  function formatDuration(sec) {
    const total = Math.floor(Number(sec));
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function parseIsoDuration(iso) {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(String(iso || '').trim());
    if (!m) return '';
    const sec = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
    return formatDuration(sec);
  }

  function parseJsonLd(html) {
    const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(String(html || ''))) !== null) {
      try {
        const obj = JSON.parse(m[1] || '');
        const list = Array.isArray(obj) ? obj : [obj];
        for (const item of list) {
          if (item && (item['@type'] === 'VideoObject' || item.uploadDate || item.duration)) {
            return item;
          }
        }
      } catch (_) {}
    }
    return null;
  }

  function parseVideos(html, referer) {
    const start = html.indexOf('var stream_data');
    const end = html.indexOf('};', start);
    if (start < 0 || end < start || end - start > 256 * 1024) return [];
    const data = html.slice(start, end + 2);
    const out = [];
    const seen = new Set();
    for (const m of data.matchAll(/['"](\d+p|4k|m3u8(?:_\d+p)?)['"]\s*:\s*\[([^\]]*)\]/gi)) {
      const key = m[1].toLowerCase();
      const isHls = key.startsWith('m3u8');
      const resMatch = /(\d+)p/.exec(key);
      const qNum = key === '4k' ? 2160 : (resMatch ? parseInt(resMatch[1], 10) : 0);
      const quality = qNum ? `${qNum}p` : 'auto';
      const baseLabel = qNum ? (isHls ? `${qNum}P (HLS)` : `${qNum}P`) : (isHls ? 'HLS' : 'MP4');
      let idx = 0;
      for (const x of m[2].matchAll(/['"]([^'"]+)['"]/g)) {
        const url = safeHttps(unescapeHtmlEntities(x[1].replace(/\\\//g, '/')), BASE);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        idx++;
        out.push({
          quality,
          label: idx === 1 ? baseLabel : `${baseLabel} 备用${idx}`,
          format: isHls ? 'hls' : 'mp4',
          url,
          headers: { Referer: referer },
        });
      }
    }
    out.sort((a, b) => {
      const diff = qualityRank(b.quality) - qualityRank(a.quality);
      if (diff !== 0) return diff;
      if (a.format === b.format) return 0;
      return a.format === 'hls' ? -1 : 1;
    });
    const best = out.find((x) => {
      const r = qualityRank(x.quality);
      return r > 0 && r <= 720;
    }) || out[0];
    if (best) best.preferred = true;
    return out;
  }

  function parseCommentsAst(areaRaw, pageUrl) {
    const listRoot = astFindFirst(areaRaw, (n) => astAttr(n, 'id') === 'comment_list');
    if (!listRoot) return [];
    const topItems = [];
    const seen = new Set();

    function findOwnDescendant(node, pred) {
      if (!node || typeof node === 'string') return null;
      const ch = node.c;
      if (!ch) return null;
      for (let i = 0; i < ch.length; i++) {
        const child = ch[i];
        if (!child || typeof child === 'string') continue;
        if (pred(child)) return child;
        if (astHasClass(child, 'comm')) continue;
        const nested = findOwnDescendant(child, pred);
        if (nested) return nested;
      }
      return null;
    }

    function walk(node, parentItem) {
      if (!node || typeof node === 'string') return;
      let currentParent = parentItem;
      if (astHasClass(node, 'comm')) {
        const metaNode = findOwnDescendant(node, (n) => astHasClass(n, 'c_body'));
        const contentNode = findOwnDescendant(node, (n) => astHasClass(n, 'comment_text_body'));
        const idMatch = metaNode ? /^comment_(\d+)$/.exec(astAttr(metaNode, 'id')) : null;
        if (idMatch && contentNode && !seen.has(idMatch[1])) {
          const cid = idMatch[1];
          const body = astText(contentNode, true);
          if (body) {
            seen.add(cid);
            const byNode = metaNode ? astFindFirst(metaNode, (n) => astHasClass(n, 'comment-by')) : null;
            const authorNode = byNode ? astFindFirst(byNode, (n) => astHasClass(n, 'name')) : null;
            const dateNode = byNode ? astFindFirst(byNode, (n) => astHasClass(n, 'd')) : null;
            const voteNode = findOwnDescendant(node, (n) => astHasClass(n, 'vote'));
            const likes = voteNode ? Math.max(0, Number(astAttr(voteNode, 'data-votes')) || 0) : 0;
            const entry = {
              id: cid,
              author: {
                name: (authorNode ? astText(authorNode, false) : '') || '匿名',
                avatar: '',
              },
              body,
              date: dateNode ? astText(dateNode, false) : '',
              likes,
              replyCount: 0,
              repliesAvailable: false,
              replies: [],
            };
            if (parentItem) {
              parentItem.replies.push(entry);
              parentItem.replyCount++;
            } else {
              topItems.push(entry);
            }
            currentParent = entry;
          }
        }
      }
      const ch = node.c;
      if (!ch) return;
      for (let i = 0; i < ch.length; i++) walk(ch[i], currentParent);
    }

    walk(listRoot, null);
    return topItems;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'spankbang',
    name: 'SpankBang',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#F99B1C',
    description: '综合成人视频，支持推荐、标签分类、搜索、评论与多清晰度播放',
    homepage: BASE,
    domains: [DOMAIN],
    network: {
      mode: 'browser',
      vpnHint: true,
    },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['spankbang\\.com/([a-z0-9]+/video/[^/?#]+)'],
    idPattern: '^[a-z0-9]{1,12}/(?:video/)?[^/?#]{1,240}$',
    defaultFeed: 'recommended',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommended', label: '推荐', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          {
            key: 'range',
            label: '范围',
            default: '0',
            dynamic: true,
            options: [],
          },
          {
            key: 'category',
            label: '标签',
            default: '',
            dynamic: true,
            dependsOn: ['range'],
            options: [],
          },
        ],
      },
    ],
    searchHint: '搜索作品名或标签',

    async filterOptions(req = {}) {
      const rows = await categoryDirectory(this);
      if (req.filter === 'range') {
        return Array.from({ length: Math.ceil(rows.length / 200) }, (_, i) => ({
          value: String(i),
          label: `${i * 200 + 1}–${Math.min((i + 1) * 200, rows.length)}`,
        }));
      }
      if (req.filter !== 'category') throw Jmlis.error('CONFIG', '筛选参数无效');
      const range = String((req.values && req.values.range) ?? '0');
      if (!/^(?:0|[1-9]\d{0,2})$/.test(range) || Number(range) * 200 >= rows.length) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      return [
        { value: '', label: '全部' },
        ...rows.slice(Number(range) * 200, (Number(range) + 1) * 200),
      ];
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (!category) return listing(this, req);
        const choices = await this.filterOptions({ filter: 'category', values: req.options || {} });
        if (!choices.some((option) => option.value === category)) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        let keyword;
        try {
          keyword = decodeURIComponent(category.split('/')[2].replace(/\+/g, ' '));
        } catch (_) {
          throw Jmlis.error('CONFIG', '筛选参数无效');
        }
        return listing(this, req, keyword);
      }
      if (key !== 'recommended') throw Jmlis.error('CONFIG', '未知列表');
      return listing(this, req);
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      return keyword ? listing(this, req, keyword) : { items: [], page: 1, hasNext: false };
    },

    async detail(value) {
      const id = idValue(value);
      const url = workUrl(id);
      const { html, doc } = await getPage(this, url);
      const titleEl = doc.selectFirst('#new-video-page h1, h1');
      const title = titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '';
      const coverEl = doc.selectFirst('#player_cover_img');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const cover = safeHttps((coverEl ? coverEl.attr('src') : '') || (ogImg ? ogImg.attr('content') : ''), BASE);
      if (!title) throw Jmlis.error('NOT_FOUND', '影片不存在');

      const ld = parseJsonLd(html);
      const scope = doc.selectFirst('#new-video-page, #video') || doc;
      const ogDesc = doc.selectFirst('meta[property="og:description"]') ||
        doc.selectFirst('meta[name="description"]');
      const descEl = scope.selectFirst('.video-description, #video_description, [data-testid="video-description"]');
      const description = Jmlis.utils.collapseWhitespace(
        (ld && ld.description ? String(ld.description) : '') ||
        (descEl ? descEl.text() : '') ||
        (ogDesc ? ogDesc.attr('content') : '')
      );

      let duration = '';
      if (ld && ld.duration) duration = parseIsoDuration(ld.duration);
      if (!duration) {
        const durMeta = doc.selectFirst('meta[property="video:duration"]');
        const durEl = scope.selectFirst('.length, .video-duration, [data-testid="video-duration"]');
        duration = (durMeta ? formatDuration(durMeta.attr('content')) : '') ||
          (durEl ? Jmlis.utils.collapseWhitespace(durEl.text()) : '');
      }

      let uploaded = '';
      if (ld && ld.uploadDate) uploaded = String(ld.uploadDate).trim();
      if (!uploaded) {
        const timeEl = scope.selectFirst('time[datetime]');
        const relMeta = doc.selectFirst('meta[property="video:release_date"]');
        uploaded = (timeEl ? timeEl.attr('datetime') : '') ||
          (relMeta ? relMeta.attr('content') : '');
      }

      let views;
      if (ld && ld.interactionStatistic) {
        const statsList = Array.isArray(ld.interactionStatistic)
          ? ld.interactionStatistic
          : [ld.interactionStatistic];
        for (const st of statsList) {
          if (st && /WatchAction|View/i.test(String(st.interactionType || '')) && st.userInteractionCount != null) {
            const n = Number(st.userInteractionCount);
            if (Number.isFinite(n) && n >= 0) {
              views = Math.floor(n);
              break;
            }
          }
        }
      }
      if (views === undefined) {
        const viewsEl = scope.selectFirst('.views, .i_plays, [data-testid="video-views"]');
        if (viewsEl) {
          const parsed = Jmlis.utils.parseCount(viewsEl.text());
          if (Number.isFinite(parsed) && parsed >= 0) views = parsed;
        }
      }

      const likesEl = scope.selectFirst('.rate, .likes, .rating, [data-testid="like-button"], [data-testid="video-likes"]');
      const likesText = likesEl ? Jmlis.utils.collapseWhitespace(likesEl.text()) : '';
      const likes = likesText ? likesText : undefined;

      const tags = [];
      const seenTags = new Set();
      const addTag = (raw) => {
        const name = Jmlis.utils.collapseWhitespace(String(raw || ''));
        if (name && name.length <= 64 && !seenTags.has(name)) {
          seenTags.add(name);
          tags.push({ name, keyword: name });
        }
      };
      for (const a of scope.select('.searches a[href*="/s/"], .video-tags a[href*="/s/"], .cats a, [data-testid="video-tags"] a')) {
        addTag(a.text());
      }
      if (!tags.length) {
        const kwMeta = doc.selectFirst('meta[name="keywords"]');
        if (kwMeta) {
          for (const part of String(kwMeta.attr('content') || '').split(',')) addTag(part);
        }
      }

      const authors = [];
      const seenAuthors = new Set();
      for (const a of scope.select('.video-uploader a, .uploader a, .user a, a[href^="/profile/"], [data-testid="video-uploader"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (name && name.length <= 80 && !seenAuthors.has(name)) {
          seenAuthors.add(name);
          authors.push(name);
        }
      }
      if (!authors.length && ld && ld.author) {
        const aName = typeof ld.author === 'string' ? ld.author : (ld.author.name || '');
        if (String(aName).trim()) authors.push(String(aName).trim());
      }

      const stats = {};
      if (views !== undefined) stats.views = views;
      if (likes !== undefined) stats.likes = likes;
      const detailObj = {
        id,
        title,
        cover,
        coverAspect: 16 / 9,
        url,
        description,
        duration,
        uploaded,
        chapters: null,
        singleChapterId: id,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        authors,
        uploader: authors[0] || '',
        related: parseCards(doc).filter((x) => x.id !== id),
      };
      if (views !== undefined) detailObj.views = views;
      if (likes !== undefined) detailObj.likes = likes;
      if (Object.keys(stats).length) detailObj.stats = stats;
      return detailObj;
    },

    async comments(value, req = {}) {
      const id = idValue(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId != null && String(req.parentId).trim() !== '') {
        return { items: [], page, hasNext: false };
      }
      if (page > 1) return { items: [], page, hasNext: false };
      const url = workUrl(id);
      const { doc } = await getPage(this, url);
      const area = doc.selectFirst('#comment_box_anchor');
      if (!area) return { items: [], page, hasNext: false };
      const h2 = area.selectFirst('h2');
      const countMatch = /\(([\d,]+)\)/.exec(h2 ? h2.text() : '');
      const total = countMatch ? Number(countMatch[1].replace(/,/g, '')) : undefined;
      const items = parseCommentsAst(area.__raw, url);
      return { items, page, hasNext: false, total };
    },

    async videos(value) {
      const referer = workUrl(value);
      const { html } = await getPage(this, referer);
      const out = parseVideos(html, referer);
      if (!out.length) throw Jmlis.error('UNSUPPORTED', '此影片没有可用的播放地址');
      return out;
    },
  });
})();
