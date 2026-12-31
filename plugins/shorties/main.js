(() => {
  const BASE = 'https://www.pornhub.com';
  const SITE_DOMAINS = ['pornhub.com'];
  const ID_RE = /^[a-z0-9]{5,64}$/;
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const MAX_SESSIONS = 8;
  const ORIENTATION_OPTIONS = [
    { value: 'straight', label: 'Straight' },
    { value: 'gay', label: 'Gay' },
    { value: 'trans', label: 'Trans' },
  ];
  const VALID_ORIENTATIONS = new Set(ORIENTATION_OPTIONS.map((x) => x.value));

  const sessions = new Map();
  let nextSession = 0;

  function isPrivateIp(host) {
    const h = String(host || '').toLowerCase();
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (h.startsWith('[') || h.includes(':')) return true;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  function isSiteHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    return SITE_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
  }

  function siteUrl(raw, base = BASE) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password) return null;
    if (!isSiteHost(u.hostname)) return null;
    return u;
  }

  function publicHttpsUrl(raw, base = BASE) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (isPrivateIp(u.hostname)) return null;
    return u;
  }

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return id;
  }

  function makeCursor(seed, offset, session, batch) {
    if (
      !Number.isSafeInteger(seed) || seed < 0 ||
      !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(session) || session < 1 ||
      !Number.isSafeInteger(batch) || batch < 1
    ) {
      throw Jmlis.error('PARSE', '短视频分页数据无效');
    }
    return JSON.stringify({ seed, offset, session, batch });
  }

  function extractShortiesData(html) {
    const m = /JSON_SHORTIES\s*=\s*(?:insertAfterNthPosition\()?\s*(\[)/.exec(html);
    if (!m) throw Jmlis.error('PARSE', '短视频数据解析失败');
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') {
        quoted = true;
      } else if (c === '[') {
        depth++;
      } else if (c === ']' && --depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch (_) {
          break;
        }
      }
    }
    throw Jmlis.error('PARSE', '短视频数据解析失败');
  }

  function parseItem(v) {
    if (!v || !ID_RE.test(String(v.vkey || '')) || !v.videoTitle) return null;
    let cover = '';
    for (const candidate of [v.largePreviewUrl, v.imageUrl]) {
      if (typeof candidate !== 'string' || /blank\.gif/i.test(candidate)) continue;
      const u = publicHttpsUrl(candidate, BASE);
      if (u) {
        cover = u.href;
        break;
      }
    }
    if (!cover) return null;
    const authorName = String(v.name || '').trim();
    const item = {
      id: v.vkey,
      title: String(v.videoTitle),
      cover,
      coverAspect: 9 / 16,
      url: `${BASE}/shorties/${v.vkey}`,
      subtitle: authorName,
      mediaType: 'video',
    };
    if (authorName) {
      item.authors = [authorName];
      item.author = { name: authorName };
    }
    const likes = Number(v.likeNumber);
    const viewsRaw = v.views ?? v.viewNumber ?? v.viewsCount;
    const views = viewsRaw !== undefined && viewsRaw !== null ? Jmlis.utils.parseCount(viewsRaw) : 0;
    const stats = {};
    if (Number.isFinite(likes) && likes > 0) {
      item.likes = String(Math.round(likes));
      stats.likes = Math.round(likes);
    }
    if (Number.isFinite(views) && views > 0) {
      item.views = Math.floor(views);
      stats.views = Math.floor(views);
    }
    if (Object.keys(stats).length) item.stats = stats;
    return item;
  }

  const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
  };

  function unescapeEntitiesOnce(input) {
    return String(input || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity) => {
      const low = entity.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, low)) {
        return NAMED_ENTITIES[low];
      }
      if (low.startsWith('#x')) {
        const cp = parseInt(low.slice(2), 16);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
          try { return String.fromCodePoint(cp); } catch (_) { return full; }
        }
      } else if (low.startsWith('#')) {
        const cp = parseInt(low.slice(1), 10);
        if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
          try { return String.fromCodePoint(cp); } catch (_) { return full; }
        }
      }
      return full;
    });
  }

  const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre']);
  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);

  function astToPlainText(node) {
    const out = [];
    function walk(n) {
      if (!n) return;
      if (typeof n === 'string') {
        out.push(n);
        return;
      }
      const tag = String(n.t || '').toLowerCase();
      if (SKIP_TAGS.has(tag)) return;
      if (tag === 'br') {
        out.push('\n');
        return;
      }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock && out.length) out.push('\n');
      const ch = n.c;
      if (Array.isArray(ch)) {
        for (const c of ch) walk(c);
      }
      if (isBlock) out.push('\n');
    }
    walk(node);
    return out
      .join('')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function htmlToCommentText(rawHtml) {
    let text = String(rawHtml || '');
    for (let i = 0; i < 10 && text.includes('&'); i++) {
      const decoded = unescapeEntitiesOnce(text);
      if (decoded === text) break;
      text = decoded;
    }
    const frag = await Jmlis.html.parse(text);
    return astToPlainText(frag.__raw);
  }

  async function fetchPage(ctx, path, options = {}) {
    const fullUrl = `${BASE}${path}`;
    const res = await ctx.http.get(fullUrl, { timeout: 30000, ...options });
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '短视频请求失败', { statusCode: res.status, url: res.url || fullUrl });
    }
    const finalUrl = siteUrl(res.url || fullUrl, fullUrl);
    if (!finalUrl) throw Jmlis.error('PARSE', '短视频数据解析失败');
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) throw Jmlis.error('PARSE', '短视频数据解析失败');
    return body;
  }

  async function fetchVideo(ctx, value) {
    const id = validId(value);
    const entries = extractShortiesData(await fetchPage(ctx, `/shorties/${id}`));
    const v = entries.find((row) => row && row.vkey === id);
    if (!v) throw Jmlis.error('NOT_FOUND', '影片不存在');
    return v;
  }

  async function initSession(ctx) {
    const html = await fetchPage(ctx, '/shorties');
    const doc = await Jmlis.html.parse(html);
    const container = doc.selectFirst('#shorties');
    const token = container ? container.attr('data-token') : '';
    const seedMatch = /ddSeed\s*=\s*(\d+)/.exec(html);
    const offsetMatch = /ddOffset\s*=\s*(\d+)/.exec(html);
    const seed = seedMatch ? Number(seedMatch[1]) : NaN;
    const offset = offsetMatch ? Number(offsetMatch[1]) : NaN;
    if (!token) throw Jmlis.error('PARSE', '短视频分页数据无效');
    const session = ++nextSession;
    sessions.set(session, token);
    while (sessions.size > MAX_SESSIONS) {
      sessions.delete(sessions.keys().next().value);
    }
    return { html, token, seed, offset, session };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'shorties',
    name: 'Pornhub Shorties',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'en',
    color: '#FF9900',
    description: '竖屏短视频推荐，上下滑动连续播放',
    homepage: `${BASE}/shorties`,
    domains: SITE_DOMAINS,
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/`, Accept: 'image/jpeg' },
    linkPatterns: ['pornhub\\.com/shorties/([a-z0-9]{5,64})(?:[/?#]|$)'],
    idPattern: '^[a-z0-9]{5,64}$',
    defaultFeed: 'recommend',
    layout: 'shortVideo',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'recommend',
        label: '推荐',
        layout: 'shortVideo',
        pagination: 'infinite',
        detailLayout: 'standard',
        options: [
          {
            key: 'orientation',
            label: '分区',
            default: 'straight',
            options: ORIENTATION_OPTIONS,
          },
        ],
      },
    ],
    settings: [
      {
        key: 'quality',
        type: 'select',
        label: '默认清晰度',
        default: '720',
        options: [
          { value: '1080', label: '1080P' },
          { value: '720', label: '720P' },
          { value: '480', label: '480P' },
        ],
      },
    ],

    async feed(key, req = {}) {
      if (key !== 'recommend') throw Jmlis.error('CONFIG', '未知视频列表');
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const rawOrientation = String((req.options && req.options.orientation) || 'straight').toLowerCase();
      const orientation = VALID_ORIENTATIONS.has(rawOrientation) ? rawOrientation : 'straight';
      if (!req.cursor) {
        const { html, seed, offset, session } = await initSession(this);
        const items = extractShortiesData(html).map(parseItem).filter(Boolean);
        const hasNext = Boolean(items.length > 0 && Number.isSafeInteger(seed) && Number.isSafeInteger(offset));
        return {
          items,
          page,
          hasNext,
          cursor: hasNext ? makeCursor(seed, offset, session, 1) : undefined,
        };
      }

      let cursor;
      try {
        cursor = JSON.parse(String(req.cursor));
      } catch (_) {
        throw Jmlis.error('CONFIG', '短视频分页数据无效');
      }
      makeCursor(cursor.seed, cursor.offset, cursor.session, cursor.batch);
      let sessionId = cursor.session;
      let token = sessions.get(sessionId);
      if (!token) {
        const rebuilt = await initSession(this);
        sessionId = rebuilt.session;
        token = rebuilt.token;
      }
      const body = await fetchPage(this, '/shorties/get', {
        params: {
          seed: cursor.seed,
          offset: cursor.offset,
          token,
          orientation,
        },
        headers: {
          'X-Request-Token': token,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Referer: `${BASE}/shorties`,
        },
      });
      let data;
      try {
        data = JSON.parse(body);
      } catch (_) {
        throw Jmlis.error('PARSE', '短视频数据解析失败');
      }
      if (!data || !Array.isArray(data.videos)) {
        throw Jmlis.error('PARSE', '短视频数据解析失败');
      }
      const hasNext = !data.isEmpty && data.videos.length > 0;
      return {
        items: data.videos.map(parseItem).filter(Boolean),
        page,
        hasNext,
        cursor: hasNext
          ? makeCursor(Number(data.seed), Number(data.offset), sessionId, cursor.batch + 1)
          : undefined,
      };
    },

    async detail(value) {
      const v = await fetchVideo(this, value);
      const item = parseItem(v);
      if (!item) throw Jmlis.error('PARSE', '短视频数据解析失败');
      const seenTags = new Set();
      const tagItems = [];
      const rawTagList = [
        ...(Array.isArray(v.tags) ? v.tags : []),
        ...(Array.isArray(v.categories) ? v.categories : []),
      ];
      for (const raw of rawTagList) {
        const name = Jmlis.utils.collapseWhitespace(
          typeof raw === 'string' ? raw : (raw && (raw.name || raw.tag || raw.title)) || ''
        );
        const lower = name.toLowerCase();
        if (!name || seenTags.has(lower)) continue;
        seenTags.add(lower);
        tagItems.push({ name, keyword: name });
      }
      const description = String(v.description || v.videoDescription || '').trim();
      const out = {
        ...item,
        description,
        tags: tagItems.length ? [{ namespace: 'tag', label: '标签', tags: tagItems }] : [],
        chapters: null,
        singleChapterId: item.id,
        mediaType: 'video',
      };
      return out;
    },

    async videos(value) {
      const v = await fetchVideo(this, value);
      const list = [];
      const seen = new Set();
      const defs = Array.isArray(v.mediaDefinitions) ? v.mediaDefinitions : [];
      for (const m of defs) {
        if (!m || !m.videoUrl) continue;
        const u = publicHttpsUrl(m.videoUrl, BASE);
        if (!u) continue;
        const rawFmt = String(m.format || '').toLowerCase();
        const isHls = rawFmt === 'hls' || /\.m3u8$/i.test(u.pathname);
        const isMp4 = rawFmt === 'mp4' || /\.mp4$/i.test(u.pathname);
        if (!isHls && !isMp4) continue;
        const quality = Number(m.quality);
        if (!Number.isInteger(quality) || quality < 144 || quality > 4320) continue;
        const fmt = isHls ? 'hls' : 'mp4';
        const dedupeKey = `${fmt}:${u.href}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        list.push({
          quality: String(quality),
          label: `${quality}P${isMp4 ? ' MP4' : ''}`,
          format: fmt,
          url: u.href,
          headers: { Referer: `${BASE}/shorties` },
        });
      }
      if (!list.length) throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      list.sort((a, b) => {
        const qa = Number(a.quality);
        const qb = Number(b.quality);
        if (qb !== qa) return qb - qa;
        return (a.format === 'hls' ? 0 : 1) - (b.format === 'hls' ? 0 : 1);
      });
      const prefQuality = Number((this.settings && this.settings.quality) || 720);
      const best = list.find((s) => Number(s.quality) <= prefQuality) || list[list.length - 1];
      best.preferred = true;
      return list;
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId) throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      const sort = req.sort && req.sort !== 'default' ? String(req.sort) : 'popular';
      if (!['popular', 'newest'].includes(sort) || !Number.isSafeInteger(page) || page > 1000000) {
        throw Jmlis.error('CONFIG', '评论参数无效');
      }
      const pageUrl = `${BASE}/shorties/${id}`;
      const html = await fetchPage(this, `/shorties/${id}`);
      const doc = await Jmlis.html.parse(html);
      const video = extractShortiesData(html).find((row) => row && row.vkey === id);
      if (!video) throw Jmlis.error('NOT_FOUND', '影片不存在');
      const sliderEl = doc.selectFirst('.slider-container');
      const shortiesEl = doc.selectFirst('#shorties');
      const token = (sliderEl && sliderEl.attr('data-token')) || (shortiesEl && shortiesEl.attr('data-token')) || '';
      if (!Number.isSafeInteger(video.videoId) || video.videoId <= 0 || !token) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const res = await this.http.get(`${BASE}/comment/get_comments`, {
        params: {
          id: video.videoId,
          token,
          what: 'video',
          popular: sort === 'popular' ? 1 : 0,
          page,
          isSortCommentsAjax: 1,
        },
        headers: {
          Referer: pageUrl,
          'Content-Type': 'application/json',
        },
        timeout: 30000,
      });
      this.http.ensureOk(res);
      let rows;
      try {
        rows = JSON.parse(String(res.body || ''));
      } catch (_) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '评论数据无效');
      const parsed = new Map();
      for (const row of rows) {
        if (
          !row ||
          typeof row.comment_id !== 'string' ||
          !row.comment_id.trim() ||
          row.comment_id.length > 256 ||
          /[\x00-\x20\x7f]/.test(row.comment_id) ||
          typeof row.comment_text !== 'string'
        ) {
          continue;
        }
        const commentId = String(row.comment_id);
        const rawParent = row.comment_parent_id == null ? '' : String(row.comment_parent_id).trim();
        const parentId = rawParent && rawParent !== '0' ? rawParent : undefined;
        if (parentId && (parentId.length > 256 || /[\x00-\x20\x7f]/.test(parentId))) {
          continue;
        }
        const body = await htmlToCommentText(row.comment_text);
        if (!body) continue;
        if (!parsed.has(commentId)) {
          const avatarUrl = publicHttpsUrl(row.avatar_url, pageUrl);
          parsed.set(commentId, {
            id: commentId,
            parentId,
            author: {
              name: String(row.comment_username || ''),
              avatar: avatarUrl ? avatarUrl.href : '',
            },
            body,
            date: String(row.date_created_ago || row.date_created || ''),
            likes: Math.max(0, Number(row.thumbs_up_number) || 0),
            replyCount: 0,
            repliesAvailable: false,
            replies: [],
          });
        }
      }
      const all = [...parsed.values()];
      const items = all.filter((row) => !row.parentId);
      for (const item of items) {
        const replies = all.filter((row) => row.parentId === item.id);
        item.replies = replies.map((r) => ({
          id: r.id,
          parentId: r.parentId,
          author: r.author,
          body: r.body,
          date: r.date,
          likes: r.likes,
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        }));
        item.replyCount = item.replies.length;
      }
      return {
        items,
        page,
        hasNext: rows.length >= 5 && items.length > 0,
      };
    },
  });
})();
