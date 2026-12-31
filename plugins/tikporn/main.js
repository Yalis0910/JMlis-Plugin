(() => {
  const BASE = 'https://tik.porn';
  const ID_RE = /^[1-9]\d{0,11}$/;
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const MAX_CURSOR_IDS = 200;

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

  function publicHttpsUrl(raw, base = BASE) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (isPrivateIp(u.hostname)) return null;
    return u;
  }

  function mediaUrl(raw) {
    const u = publicHttpsUrl(raw, BASE);
    return u && /\.(?:mp4|m3u8)$/i.test(u.pathname) ? u.href : '';
  }

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return id;
  }

  function makeCursor(ids, next) {
    return JSON.stringify({
      ids: [...new Set(ids)].slice(-MAX_CURSOR_IDS),
      next: validId(next),
    });
  }

  function parseItem(v) {
    if (!v || typeof v !== 'object') return null;
    const id = String(v.id !== undefined && v.id !== null ? v.id : (v.video_id !== undefined && v.video_id !== null ? v.video_id : ''));
    if (!ID_RE.test(id)) return null;
    const title = Jmlis.utils.collapseWhitespace(
      (v.metadata && v.metadata.title) ||
      v.action_name ||
      (v.texts && v.texts.title) ||
      ''
    );
    if (!title) return null;
    const coverUrl = publicHttpsUrl(v.poster || v.poster_url || '', BASE);
    const cover = coverUrl ? coverUrl.href : '';
    const likesRaw = Number(v.likes !== undefined && v.likes !== null ? v.likes : v.like_count);
    const viewsRaw = Number(v.views !== undefined && v.views !== null ? v.views : v.view_count);
    const authorName = Jmlis.utils.collapseWhitespace(
      (v.author && (v.author.name || v.author.username)) ||
      (v.channel && v.channel.name) ||
      v.username ||
      ''
    );
    const authorAvatarRaw =
      (v.author && (v.author.avatar || v.author.avatar_url)) ||
      (v.channel && (v.channel.avatar || v.channel.avatar_url)) ||
      v.avatar ||
      '';
    const authorAvatar = publicHttpsUrl(authorAvatarRaw, BASE);
    const item = {
      id,
      title,
      cover,
      coverAspect: 9 / 16,
      url: `${BASE}/video/${id}`,
      mediaType: 'video',
    };
    if (authorName) {
      item.authors = [authorName];
      item.author = { name: authorName, search: { keyword: authorName } };
      if (authorAvatar) item.author.avatar = authorAvatar.href;
    }
    if (v.duration) item.duration = String(v.duration);
    const stats = {};
    if (Number.isFinite(likesRaw) && likesRaw > 0) {
      item.likes = String(Math.round(likesRaw));
      stats.likes = Math.round(likesRaw);
    }
    if (Number.isFinite(viewsRaw) && viewsRaw > 0) {
      item.views = Math.round(viewsRaw);
      stats.views = Math.round(viewsRaw);
    }
    if (Object.keys(stats).length) item.stats = stats;
    return item;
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

  async function htmlToCommentText(html) {
    const s = String(html || '');
    if (!s.trim()) return '';
    const frag = await Jmlis.html.parse(s);
    return astToPlainText(frag.__raw);
  }

  function isCloudflareResponse(res) {
    if (!res || (res.status !== 403 && res.status !== 503)) return false;
    const server = String((res.headers && res.headers.server) || '').toLowerCase();
    const body = String(res.body || '').toLowerCase();
    return (
      server.includes('cloudflare') ||
      body.includes('attention required') ||
      body.includes('you have been blocked') ||
      body.includes('cf-browser-verification') ||
      body.includes('challenges.cloudflare.com')
    );
  }

  async function fetchPageProps(ctx, path) {
    const res = await ctx.http.get(`${BASE}${path}`, { timeout: 30000 });
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (isCloudflareResponse(res)) {
      throw Jmlis.error('CLOUDFLARE', '站点触发 Cloudflare 安全验证，请完成验证后重试', {
        statusCode: res.status,
      });
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `短视频请求失败 (HTTP ${res.status})`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) throw Jmlis.error('PARSE', '短视频数据解析失败');
    let text = '';
    const m = /<script\b[^>]*\bid=(?:"__NEXT_DATA__"|'__NEXT_DATA__'|__NEXT_DATA__)[^>]*>([\s\S]*?)<\/script>/i.exec(body);
    if (m) {
      text = m[1];
    } else {
      const doc = await Jmlis.html.parse(body);
      const nextEl = doc.selectFirst('#__NEXT_DATA__');
      if (nextEl && nextEl.__raw && Array.isArray(nextEl.__raw.c)) {
        text = nextEl.__raw.c.filter((c) => typeof c === 'string').join('');
      }
    }
    try {
      const parsed = JSON.parse(text);
      const p = parsed && parsed.props && parsed.props.pageProps;
      if (!p || typeof p !== 'object') throw new Error('missing pageProps');
      return p;
    } catch (_) {
      throw Jmlis.error('PARSE', '短视频数据解析失败');
    }
  }

  async function fetchVideo(ctx, id) {
    const vid = validId(id);
    const p = await fetchPageProps(ctx, `/video/${vid}`);
    const video = p.firstVideo;
    if (!video || String(video.id) !== vid) throw Jmlis.error('NOT_FOUND', '影片不存在');
    return video;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'tikporn',
    name: 'Tik.porn',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'en',
    color: '#FF427B',
    description: '竖屏短视频推荐，支持连续播放和搜索',
    homepage: `${BASE}/`,
    domains: ['tik.porn'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: 'https://image-cdn.tik.porn/' },
    idPattern: '^[1-9]\\d{0,11}$',
    linkPatterns: ['tik\\.porn/video/([1-9]\\d{0,11})(?:[/?#]|$)'],
    defaultFeed: 'recommend',
    layout: 'shortVideo',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [{ key: 'recommend', label: '推荐', layout: 'shortVideo', pagination: 'infinite', detailLayout: 'standard' }],
    searchHint: '搜索作品名或标签',

    async feed(key, req = {}) {
      if (key !== 'recommend') throw Jmlis.error('CONFIG', '未知视频列表');
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (!req.cursor) {
        const p = await fetchPageProps(this, '/');
        const videos = p.videos && p.videos.data;
        if (!Array.isArray(videos)) throw Jmlis.error('PARSE', '短视频数据解析失败');
        const related = p.initialRelatedVideos && Array.isArray(p.initialRelatedVideos.data)
          ? p.initialRelatedVideos.data
          : [];
        const rows = [...videos, ...related];
        const map = new Map();
        for (const r of rows) {
          const item = parseItem(r);
          if (item && !map.has(item.id)) map.set(item.id, item);
        }
        const items = [...map.values()];
        if (!items.length) throw Jmlis.error('PARSE', '短视频数据解析失败');
        return {
          items,
          page,
          hasNext: true,
          cursor: makeCursor(items.map((v) => v.id), items[items.length - 1].id),
        };
      }

      let c;
      try {
        c = JSON.parse(String(req.cursor));
      } catch (_) {
        throw Jmlis.error('CONFIG', '短视频分页数据无效');
      }
      if (
        !c ||
        !Array.isArray(c.ids) ||
        !c.ids.length ||
        c.ids.length > MAX_CURSOR_IDS ||
        c.ids.some((id) => typeof id !== 'string' || !ID_RE.test(id)) ||
        typeof c.next !== 'string' ||
        !c.ids.includes(c.next)
      ) {
        throw Jmlis.error('CONFIG', '短视频分页数据无效');
      }
      const p = await fetchPageProps(this, `/video/${validId(c.next)}`);
      const rows = p.initialRelatedVideos && p.initialRelatedVideos.data;
      if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '短视频数据解析失败');
      const seenIds = new Set(c.ids);
      const map = new Map();
      for (const r of rows) {
        const item = parseItem(r);
        if (item && !seenIds.has(item.id) && !map.has(item.id)) {
          map.set(item.id, item);
        }
      }
      const items = [...map.values()];
      const hasNext = items.length > 0;
      return {
        items,
        page,
        hasNext,
        cursor: hasNext ? makeCursor([...c.ids, ...items.map((i) => i.id)], items[items.length - 1].id) : undefined,
      };
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const path = `/?s=${encodeURIComponent(keyword)}${page > 1 ? `&page=${page}` : ''}`;
      let data = (await fetchPageProps(this, path)).initialVideoResults;
      if (data === null) {
        data = (await fetchPageProps(this, path)).initialVideoResults;
      }
      if (!data || !Array.isArray(data.data) || !data.pagination || Number(data.pagination.page) !== page) {
        throw Jmlis.error('PARSE', '短视频数据解析失败');
      }
      const items = data.data.map(parseItem).filter(Boolean);
      const totalPages = Number(data.pagination.totalPages) || undefined;
      return {
        items,
        page,
        hasNext: data.pagination.hasMore === true,
        totalPages,
      };
    },

    async detail(value) {
      const id = validId(value);
      const video = await fetchVideo(this, id);
      const item = parseItem(video);
      if (!item) throw Jmlis.error('PARSE', '短视频数据解析失败');
      const seen = new Set();
      const tags = [];
      const rawTags = [video.action, ...(Array.isArray(video.tags) ? video.tags : [])];
      for (const tag of rawTags) {
        const name = tag && typeof tag.name === 'string' ? tag.name.trim() : '';
        if (!name || name.length > 240) continue;
        const lower = name.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        tags.push({ name, keyword: name });
      }
      const description = Jmlis.utils.collapseWhitespace(
        (video.metadata && video.metadata.description) ||
        (video.texts && video.texts.description) ||
        video.description ||
        ''
      );
      const uploaded = String(
        video.uploaded ||
        video.created_at ||
        video.createdAt ||
        video.date ||
        (video.metadata && video.metadata.date) ||
        ''
      ).trim();
      const out = {
        ...item,
        description,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
        singleChapterId: id,
        mediaType: 'video',
      };
      if (uploaded) out.uploaded = uploaded;
      if (item.author && item.author.search) out.authorSearch = item.author.search;
      return out;
    },

    async related(value) {
      const id = validId(value);
      const p = await fetchPageProps(this, `/video/${id}`);
      const rows = p.initialRelatedVideos && Array.isArray(p.initialRelatedVideos.data)
        ? p.initialRelatedVideos.data
        : [];
      const seen = new Set([id]);
      const items = [];
      for (const r of rows) {
        const item = parseItem(r);
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      }
      return { items, page: 1, hasNext: false };
    },

    async videos(value) {
      const v = await fetchVideo(this, value);
      const result = [];
      const seen = new Set();
      const sources = [v.source, ...(Array.isArray(v.sources) ? v.sources : [])];
      for (const s of sources) {
        const rawUrl = typeof s === 'string' ? s : (s && (s.src || s.url || s.file));
        const url = mediaUrl(rawUrl);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const u = Jmlis.url.parse(url, BASE);
        const typeLow = s && typeof s === 'object' ? String(s.type || '').toLowerCase() : '';
        const format = (u && /\.m3u8$/i.test(u.pathname)) || typeLow.includes('mpegurl') ? 'hls' : 'mp4';
        const rawLabel = s && typeof s === 'object'
          ? String(s.label || s.quality || s.resolution || s.height || s.res || '').trim()
          : '';
        const qMatch = rawLabel.match(/(\d{3,4})\s*p?/i);
        const quality = qMatch ? qMatch[1] : '0';
        const label = rawLabel || (quality !== '0' ? `${quality}P` : '原画');
        result.push({
          url,
          quality,
          label,
          format,
          headers: { Referer: `${BASE}/` },
        });
      }
      if (!result.length) throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      result.sort((a, b) => Number(b.quality) - Number(a.quality));
      result[0].preferred = true;
      return result;
    },

    async comments(value, req = {}) {
      const vid = validId(value);
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (req.parentId || (req.sort && req.sort !== 'default')) {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      if (page > 1) return { items: [], page, hasNext: false };
      const url = `${BASE}/video/${vid}`;
      const res = await this.http.get(url, { timeout: 30000 });
      if (isCloudflareResponse(res)) {
        throw Jmlis.error('CLOUDFLARE', '站点触发 Cloudflare 安全验证，请完成验证后重试', {
          statusCode: res.status,
        });
      }
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(String(res.body || ''));
      const area = doc.selectFirst('[class*="topComments"]');
      if (!area) return { items: [], page, hasNext: false };
      const items = [];
      const seen = new Set();
      for (const row of area.select('[id^="comment"]')) {
        const m = /^comment(\d+)$/.exec(row.attr('id'));
        const cid = m ? m[1] : '';
        if (!cid || seen.has(cid)) continue;
        const textEl = row.selectFirst('[class*="commentText"]');
        const body = textEl ? await htmlToCommentText(textEl.innerHtml()) : '';
        if (!body) continue;
        seen.add(cid);
        const authorEl = row.selectFirst('[class*="commentName"]');
        const avatarEl = row.selectFirst('[class*="commentAvatar"] img');
        const avatarUrl = avatarEl ? publicHttpsUrl(avatarEl.attr('src'), url) : null;
        const dateEl = row.selectFirst('[class*="commentHeader"] > span:last-child');
        const likesEl = row.selectFirst('[class*="numberLikes"]');
        const replyEl = row.selectFirst('[class*="commentReplyCounter"]');
        const replyMatch = replyEl ? /\d+/.exec(replyEl.text()) : null;
        items.push({
          id: cid,
          author: {
            name: authorEl ? Jmlis.utils.collapseWhitespace(authorEl.text()) : '',
            avatar: avatarUrl ? avatarUrl.href : '',
          },
          body,
          date: dateEl ? Jmlis.utils.collapseWhitespace(dateEl.text()) : '',
          likes: likesEl ? (Jmlis.utils.parseCount(likesEl.text()) || 0) : 0,
          replyCount: replyMatch ? (Number(replyMatch[0]) || 0) : 0,
          repliesAvailable: false,
          replies: [],
        });
      }
      if (!items.length) return { items: [], page, hasNext: false };
      return { items, page, hasNext: false };
    },
  });
})();
