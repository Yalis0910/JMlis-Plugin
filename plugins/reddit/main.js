(() => {
  'use strict';

  const HOME = 'https://www.reddit.com';
  const API = HOME;
  const FAIL = 'Reddit 接口已变化，请稍后重试';
  const POST_ID_RE = /^[a-z0-9]{1,32}$/;
  const COMMENT_ID_RE = /^[a-z0-9]{1,32}$/;
  const BANNED_SUBREDDITS = new Set([
    'about', 'account', 'admin', 'api', 'comments', 'login', 'message',
    'mod', 'prefs', 'search', 'settings', 'submit', 'user', 'users',
  ]);
  const COMMENT_BATCH_SIZE = 5;
  const COMMENT_SNAPSHOT_LIMIT = 8;
  const COMMENT_SNAPSHOT_TTL_MS = 10 * 60 * 1000;
  const AUTH_PREFIX = 'Bearer ';

  let embeddedToken = null;
  let embeddedAuth = null;
  const commentSnapshots = new Map();
  let commentSequence = 0;

  function parseJsonResponse(res) {
    try {
      return JSON.parse(String((res && res.body) || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', FAIL);
    }
  }

  function parseCookieHeader(header) {
    const out = {};
    const parts = String(header || '').split(';');
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      let value = part.slice(idx + 1).trim();
      try { value = decodeURIComponent(value); } catch (_) {}
      if (key) out[key] = value;
    }
    return out;
  }

  async function readCookies(ctx) {
    try {
      const raw = await ctx.cookies.get(HOME + '/');
      if (typeof raw === 'string') return parseCookieHeader(raw);
      if (raw && typeof raw === 'object') return raw;
    } catch (_) {}
    return {};
  }

  async function ensureLoggedIn(ctx) {
    const cookies = await readCookies(ctx);
    if (!cookies.reddit_session) {
      throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Reddit');
    }
    return cookies;
  }

  function isAllowedHost(hostname, allowedDomains) {
    const h = String(hostname || '').toLowerCase();
    return allowedDomains.some((d) => h === d || h.endsWith('.' + d));
  }

  function safeUrl(raw, allowedDomains) {
    const s = String(raw || '').replace(/&amp;/g, '&').trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, HOME);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
    if (u.username || u.password) return null;
    if (allowedDomains && !isAllowedHost(u.hostname, allowedDomains)) return null;
    u.protocol = 'https:';
    return u;
  }

  function decodeEntities(text) {
    return String(text || '')
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
      })
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
      })
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;|&#39;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');
  }

  function htmlToPlainText(html) {
    if (!html) return '';
    let s = String(html);
    // Unescape outer HTML-encoded Reddit body_html if needed (raw_json=1 usually sends raw HTML).
    if (!/<[a-z][\s\S]*?>/i.test(s) && /&lt;[a-z]/i.test(s)) {
      s = decodeEntities(s);
    }
    s = s
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|h[1-6]|blockquote|pre|tr)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ')
      .replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
    return s
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function redgifsId(value) {
    const u = safeUrl(value, ['redgifs.com']);
    if (!u) return null;
    const m = /^\/(?:watch|ifr)\/([a-z0-9]{4,80})\/?$/i.exec(u.pathname);
    return m ? m[1].toLowerCase() : null;
  }

  async function redgifsVideo(ctx, id, retry = true) {
    const headers = { Cookie: '', Authorization: '' };
    if (!embeddedToken) {
      if (!embeddedAuth) {
        embeddedAuth = (async () => {
          const r = await ctx.http.get('https://api.redgifs.com/v2/auth/temporary', { headers });
          if (r.status < 200 || r.status >= 300) {
            throw Jmlis.error('HTTP', FAIL, { statusCode: r.status });
          }
          const data = parseJsonResponse(r);
          const token = data && data.token;
          if (typeof token !== 'string' || !token) {
            throw Jmlis.error('PARSE', FAIL);
          }
          embeddedToken = token;
          return token;
        })().finally(() => {
          embeddedAuth = null;
        });
      }
      await embeddedAuth;
    }
    const r = await ctx.http.get('https://api.redgifs.com/v2/gifs/' + encodeURIComponent(id), {
      headers: {
        Cookie: '',
        Authorization: AUTH_PREFIX + embeddedToken,
      },
    });
    if (r.status === 401 && retry) {
      embeddedToken = null;
      return redgifsVideo(ctx, id, false);
    }
    if (r.status < 200 || r.status >= 300) {
      throw Jmlis.error('HTTP', FAIL, { statusCode: r.status });
    }
    const data = parseJsonResponse(r);
    const urls = data && data.gif && data.gif.urls;
    const out = [];
    const hd = safeUrl(urls && urls.hd, ['redgifs.com']);
    const sd = safeUrl(urls && urls.sd, ['redgifs.com']);
    if (hd) {
      out.push({
        quality: 'hd',
        label: 'HD',
        url: hd.href,
        format: 'mp4',
        preferred: true,
        headers: { Referer: 'https://www.redgifs.com/' },
      });
    }
    if (sd && (!hd || sd.href !== hd.href)) {
      out.push({
        quality: 'sd',
        label: 'SD',
        url: sd.href,
        format: 'mp4',
        preferred: !hd,
        headers: { Referer: 'https://www.redgifs.com/' },
      });
    }
    if (!out.length) {
      throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
    }
    return out;
  }

  function normalizeSubreddit(input) {
    let s = String(input || '').trim();
    if (/^https?:\/\//i.test(s)) {
      const u = Jmlis.url.parse(s);
      if (!u || u.protocol !== 'https:' || !['reddit.com', 'www.reddit.com', 'old.reddit.com'].includes(u.hostname) || u.username || u.password) {
        throw Jmlis.error('CONFIG', '社区名称无效');
      }
      const p = u.pathname.split('/').filter(Boolean);
      if (!p[0] || p[0].toLowerCase() !== 'r' || p.length !== 2) {
        throw Jmlis.error('CONFIG', '社区名称无效');
      }
      s = p[1];
    }
    s = s.replace(/^r\//i, '').replace(/^u\//i, '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,20}$/.test(s) || BANNED_SUBREDDITS.has(s.toLowerCase())) {
      return { id: 'unknown', label: s ? 'r/' + s : 'r/unknown' };
    }
    return { id: s.toLowerCase(), label: 'r/' + s };
  }

  function parseWorkId(value) {
    const raw = String(value || '').trim();
    let prefix = '';
    let id = raw;
    if (raw.startsWith('comic:')) {
      prefix = 'comic';
      id = raw.slice('comic:'.length);
    } else if (raw.startsWith('video:')) {
      prefix = 'video';
      id = raw.slice('video:'.length);
    }
    if (!POST_ID_RE.test(id)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return { prefix, id };
  }

  async function apiJson(ctx, path, options = {}) {
    await ensureLoggedIn(ctx);
    const headers = Object.assign({ Accept: 'application/json' }, options.headers || {});
    const res = await ctx.http.get(API + path, {
      headers,
      params: options.params,
    });
    if (res.status === 401) {
      try { await ctx.store.remove('account'); } catch (_) {}
      throw Jmlis.error('LOGIN_REQUIRED', 'Reddit 登录信息无效，请重新登录');
    }
    if (res.status === 403) {
      throw Jmlis.error('BLOCKED', '访问受限，请在原站检查权限或手动关注、加入');
    }
    if (res.status === 429) {
      throw Jmlis.error('BLOCKED', '请求过于频繁，请稍后重试');
    }
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', FAIL, { statusCode: res.status });
    }
    return parseJsonResponse(res);
  }

  // Cookie sessions must use /api/me.json; /api/v1/me only accepts OAuth tokens.
  async function fetchMe(ctx) {
    const d = await apiJson(ctx, '/api/me.json');
    return d && d.data && d.data.name ? d.data : null;
  }

  function formatDuration(sec) {
    const n = Math.floor(Number(sec) || 0);
    if (n <= 0) return '';
    const h = Math.floor(n / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = n % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function clampAspect(w, h, fallback) {
    const nw = Number(w) || 0;
    const nh = Number(h) || 0;
    if (nw > 0 && nh > 0) {
      return Math.max(0.21, Math.min(4.99, Number((nw / nh).toFixed(2))));
    }
    return fallback;
  }

  function cleanUrl(u) {
    return String(u || '').replace(/&amp;/g, '&');
  }

  function extractMedia(item, depth = 0) {
    if (!item || depth > 2) return [];
    const out = [];
    const galleryItems = (item.gallery_data && Array.isArray(item.gallery_data.items))
      ? item.gallery_data.items
      : [];
    for (const row of galleryItems) {
      const id = String(row.media_id);
      const m = item.media_metadata && item.media_metadata[id];
      if (!m || m.status !== 'valid') continue;
      const lastPreview = Array.isArray(m.p) && m.p.length ? m.p[m.p.length - 1] : null;
      const preview = cleanUrl((lastPreview && lastPreview.u) || (m.s && (m.s.u || m.s.gif)) || '');
      const aspect = clampAspect(m.s && m.s.x, m.s && m.s.y, undefined);
      if (m.e === 'Image' && m.s && m.s.u) {
        out.push({ id, type: 'image', url: cleanUrl(m.s.u), preview, aspect });
      } else if (m.e === 'AnimatedImage' && m.s && (m.s.mp4 || m.s.gif)) {
        out.push({
          id,
          type: m.s.mp4 ? 'video' : 'image',
          url: cleanUrl(m.s.mp4 || m.s.gif),
          format: m.s.mp4 ? 'mp4' : undefined,
          preview,
          aspect,
        });
      } else if (m.e === 'RedditVideo' && m.s && (m.s.hlsUrl || m.s.mp4)) {
        const sources = [];
        if (m.s.hlsUrl) sources.push({ url: cleanUrl(m.s.hlsUrl), format: 'hls', quality: 'hls' });
        if (m.s.mp4) sources.push({ url: cleanUrl(m.s.mp4), format: 'mp4', quality: m.s.y ? String(m.s.y) : '0' });
        out.push({
          id,
          type: 'video',
          url: cleanUrl(m.s.hlsUrl || m.s.mp4),
          format: m.s.hlsUrl ? 'hls' : 'mp4',
          sources,
          preview,
          aspect,
        });
      }
    }

    const previewImg = item.preview && Array.isArray(item.preview.images) ? item.preview.images[0] : null;
    const previewSrc = previewImg && previewImg.source ? previewImg.source : null;
    const previewAspect = clampAspect(previewSrc && previewSrc.width, previewSrc && previewSrc.height, undefined);

    const u = cleanUrl(item.url_overridden_by_dest || item.url);
    if (!out.length && item.post_hint === 'image' && u) {
      out.push({ id: 'image', type: 'image', url: u, preview: u, aspect: previewAspect });
    }

    const video = (item.secure_media && item.secure_media.reddit_video)
      || (item.media && item.media.reddit_video);
    const preview = cleanUrl(
      (previewSrc && previewSrc.url)
      || (/^https?:/.test(item.thumbnail || '') ? item.thumbnail : '')
    );
    if (item.is_video && video && (video.hls_url || video.fallback_url)) {
      const sources = [];
      const vq = Number(video.height) > 0 ? String(Math.floor(Number(video.height))) : '0';
      if (video.hls_url) sources.push({ url: cleanUrl(video.hls_url), format: 'hls', quality: 'hls', label: 'HLS' });
      if (video.fallback_url) sources.push({ url: cleanUrl(video.fallback_url), format: 'mp4', quality: vq, label: vq !== '0' ? `${vq}P` : 'MP4' });
      out.push({
        id: 'video',
        type: 'video',
        url: cleanUrl(video.hls_url || video.fallback_url),
        format: video.hls_url ? 'hls' : 'mp4',
        sources,
        preview,
        aspect: clampAspect(video.width, video.height, previewAspect),
        duration: formatDuration(video.duration) || undefined,
      });
    }

    if (!out.length) {
      const gifId = redgifsId(u);
      if (gifId) {
        out.push({ id: 'video', type: 'video', episodeId: 'redgifs:' + gifId, preview, aspect: previewAspect });
      } else {
        const clip = item.preview && item.preview.reddit_video_preview;
        if (clip && (clip.hls_url || clip.fallback_url)) {
          const sources = [];
          const cq = Number(clip.height) > 0 ? String(Math.floor(Number(clip.height))) : '0';
          if (clip.hls_url) sources.push({ url: cleanUrl(clip.hls_url), format: 'hls', quality: 'hls', label: 'HLS' });
          if (clip.fallback_url) sources.push({ url: cleanUrl(clip.fallback_url), format: 'mp4', quality: cq, label: cq !== '0' ? `${cq}P` : 'MP4' });
          out.push({
            id: 'video',
            type: 'video',
            url: cleanUrl(clip.hls_url || clip.fallback_url),
            format: clip.hls_url ? 'hls' : 'mp4',
            sources,
            preview,
            aspect: clampAspect(clip.width, clip.height, previewAspect),
            duration: formatDuration(clip.duration) || undefined,
          });
        } else {
          const mp4 = previewImg && previewImg.variants && previewImg.variants.mp4 && previewImg.variants.mp4.source
            ? previewImg.variants.mp4.source.url
            : '';
          if (mp4) {
            out.push({ id: 'video', type: 'video', url: cleanUrl(mp4), format: 'mp4', preview, aspect: previewAspect });
          }
        }
      }
    }

    if (!out.length && Array.isArray(item.crosspost_parent_list) && item.crosspost_parent_list.length) {
      return extractMedia(item.crosspost_parent_list[0], depth + 1);
    }
    return out;
  }

  function toWork(item, fallbackLabel) {
    const media = extractMedia(item);
    const rawId = String((item && item.id) || '').trim();
    if (!POST_ID_RE.test(rawId)) return null;
    const text = String((item && item.selftext) || '').trim();
    const rawTitle = String((item && item.title) || '').trim();
    if (!media.length && !text && !rawTitle) return null;
    const mediaType = media.length && media[0].type === 'video' ? 'video' : 'comic';
    const id = mediaType + ':' + rawId;
    const community = (item && item.subreddit_name_prefixed)
      || (item && item.subreddit ? 'r/' + item.subreddit : (fallbackLabel || ''));
    const title = community ? community + ' · ' + rawTitle : rawTitle;
    const author = String((item && item.author) || '').trim();
    const images = media.filter((m) => m.type === 'image');
    const createdUtc = Number(item && item.created_utc);
    const uploaded = Number.isFinite(createdUtc) && createdUtc > 0
      ? new Date(createdUtc * 1000).toISOString().slice(0, 10)
      : '';
    const score = Number(item && item.score);
    const likesNum = Number.isFinite(score) ? Math.floor(score) : undefined;
    const likes = likesNum !== undefined ? String(likesNum) : '';
    const numComments = Number(item && item.num_comments);
    const numCrossposts = Number(item && item.num_crossposts);
    const publishedAt = Number.isFinite(createdUtc) && createdUtc > 0
      ? new Date(createdUtc * 1000).toISOString()
      : '';
    const flair = Jmlis.utils.collapseWhitespace((item && item.link_flair_text) || '');
    const tags = flair ? [flair] : [];
    const isLiked = item && item.likes === true ? true : (item && item.likes === false ? false : null);
    const isFavorited = item && typeof item.saved === 'boolean' ? item.saved : null;
    const locked = Boolean(item && item.locked);
    const first = media[0];
    const coverAspect = first
      ? (first.aspect || (mediaType === 'video' ? 16 / 9 : undefined))
      : undefined;
    const duration = first && first.duration ? first.duration : undefined;
    let vIdx = 0;
    const attachments = media.map((m) => ({
      type: m.type === 'video' ? 'video' : 'image',
      url: m.type === 'image' ? m.url : undefined,
      preview: m.preview || (m.type === 'image' ? m.url : undefined),
      aspect: m.aspect,
      duration: m.duration,
      chapterId: m.type === 'video' ? (m.episodeId || ('v:' + (vIdx++))) : undefined,
    }));
    return {
      id,
      rawId,
      mediaType,
      title,
      subtitle: text,
      authors: author ? [author] : [],
      uploader: author,
      category: community,
      cover: first ? (first.preview || first.url || '') : '',
      coverAspect,
      duration,
      pages: images.length || undefined,
      uploaded,
      publishedAt,
      likes,
      likesNum,
      numComments: Number.isFinite(numComments) && numComments >= 0 ? Math.floor(numComments) : undefined,
      reposts: Number.isFinite(numCrossposts) && numCrossposts >= 0 ? Math.floor(numCrossposts) : undefined,
      tags,
      isLiked,
      isFavorited,
      locked,
      url: HOME + String((item && item.permalink) || ''),
      text,
      media,
      attachments,
    };
  }

  function parseListing(data, req, fallbackLabel, filterMediaType) {
    const children = (data && data.data && Array.isArray(data.data.children))
      ? data.data.children
      : [];
    const wantedType = (filterMediaType === 'comic' || filterMediaType === 'video')
      ? filterMediaType
      : '';
    const items = children
      .map((x) => toWork(x && x.data, fallbackLabel))
      .filter((w) => w && (!wantedType || w.mediaType === wantedType))
      .map((w) => ({
        id: w.id,
        mediaType: w.mediaType,
        detailLayout: 'post',
        title: w.title,
        subtitle: w.subtitle,
        content: w.text,
        authors: w.authors,
        author: w.uploader
          ? {
              name: w.uploader,
              handle: 'u/' + w.uploader,
              search: { keyword: 'author:' + w.uploader },
            }
          : undefined,
        community: w.category || undefined,
        communitySearch: w.category ? { keyword: w.category } : undefined,
        cover: w.cover,
        coverAspect: w.coverAspect,
        duration: w.duration,
        pages: w.pages,
        uploaded: w.uploaded,
        publishedAt: w.publishedAt || undefined,
        likes: w.likes || undefined,
        tags: w.tags.length ? w.tags : undefined,
        isLiked: w.isLiked,
        isFavorited: w.isFavorited,
        locked: w.locked || undefined,
        media: w.attachments,
        stats: {
          likes: w.likesNum,
          comments: w.numComments,
          reposts: w.reposts,
        },
      }));
    const after = (data && data.data && data.data.after) || null;
    const page = Math.max(1, Number((req && req.page) || 1));
    return {
      items,
      page,
      cursor: after || '',
      hasNext: Boolean(after && after !== (req && req.cursor)),
    };
  }

  function commentChildren(node) {
    const value = node && node.data && node.data.replies;
    if (!value) return [];
    if (!value.data || !Array.isArray(value.data.children)) {
      throw Jmlis.error('PARSE', '评论数据无效');
    }
    return value.data.children;
  }

  function commentCount(nodes) {
    return nodes.reduce((total, node) => {
      if (!node) return total;
      if (node.kind === 'more') {
        return total + Math.max(0, Number(node.data && node.data.count) || 0);
      }
      return total + 1 + commentCount(commentChildren(node));
    }, 0);
  }

  function commentItem(node, workId, depth = 0) {
    if (!node || node.kind !== 't1') return null;
    const row = node.data;
    if (
      !row
      || !COMMENT_ID_RE.test(row.id)
      || row.link_id !== 't3_' + workId
      || !/^t[13]_[a-z0-9]{1,32}$/.test(row.parent_id || '')
    ) {
      throw Jmlis.error('PARSE', '评论数据无效');
    }
    const children = commentChildren(node);
    const name = String(row.author || '');
    const replies = depth < 3
      ? children.map((child) => commentItem(child, workId, depth + 1)).filter(Boolean)
      : [];
    const body = row.body_html
      ? htmlToPlainText(row.body_html)
      : String(row.body || '').replace(/\r\n?/g, '\n').trim();
    const replyCount = commentCount(children);
    return {
      id: row.id,
      parentId: row.parent_id.startsWith('t1_') ? row.parent_id.slice(3) : undefined,
      author: { name },
      body,
      date: Number.isFinite(row.created_utc) ? new Date(row.created_utc * 1000).toISOString() : '',
      likes: Number.isFinite(row.score) ? Math.floor(row.score) : undefined,
      replyCount,
      repliesAvailable: children.length > 0,
      replies,
    };
  }

  function commentPending(nodes, parentKey) {
    const out = new Set();
    for (const node of nodes) {
      if (!node || node.kind !== 'more' || !node.data || node.data.parent_id !== parentKey) continue;
      const list = Array.isArray(node.data.children) ? node.data.children : [];
      for (const cid of list) {
        if (typeof cid === 'string' && COMMENT_ID_RE.test(cid)) out.add(cid);
      }
    }
    return [...out];
  }

  async function commentThread(ctx, id, focus, limit) {
    const params = {
      raw_json: 1,
      sort: 'confidence',
      limit,
      depth: 4,
    };
    if (focus) {
      params.comment = focus;
      params.context = 0;
    }
    const value = await apiJson(ctx, '/comments/' + encodeURIComponent(id) + '.json', { params });
    const postId = value && value[0] && value[0].data && value[0].data.children
      && value[0].data.children[0] && value[0].data.children[0].data
      && value[0].data.children[0].data.id;
    const children = value && value[1] && value[1].data && value[1].data.children;
    if (postId !== id || !Array.isArray(children)) {
      throw Jmlis.error('PARSE', '评论数据无效');
    }
    const total = value[0].data.children[0].data.num_comments;
    return { nodes: children, total };
  }

  async function fetchDetailData(ctx, rawId) {
    const d = await apiJson(ctx, '/comments/' + encodeURIComponent(rawId) + '.json', {
      params: { limit: 1 },
    });
    const p = d && d[0] && d[0].data && d[0].data.children && d[0].data.children[0]
      && d[0].data.children[0].data;
    if (!p) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    const target = normalizeSubreddit(p.subreddit_name_prefixed || 'r/unknown');
    const w = toWork(p, target.label);
    if (!w) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    return { raw: p, work: w };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'reddit',
    name: '红迪',
    version: '1.1.2',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'other',
    language: 'multi',
    color: '#FF4500',
    description: 'Reddit 推荐、热门、搜索与帖子浏览，支持图文、视频与 RedGifs 嵌入播放（需登录）',
    homepage: HOME,
    domains: [
      'reddit.com',
      'www.reddit.com',
      'old.reddit.com',
      'accounts.reddit.com',
      'oauth.reddit.com',
      'api.redgifs.com',
      'redgifs.com',
    ],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: HOME + '/' },
    linkPatterns: [
      '(?:www\\.|old\\.)?reddit\\.com/r/[A-Za-z0-9_]+/comments/([a-z0-9]{1,32})',
    ],
    idPattern: '^(?:(?:comic|video):)?([a-z0-9]{1,32})$',
    account: {
      type: 'cookies',
      loginUrl: HOME + '/login/',
      cookieUrl: HOME + '/',
      requiredCookies: ['reddit_session'],
    },
    defaultFeed: 'recommended',
    layout: 'timeline',
    pagination: 'infinite',
    detailLayout: 'post',
    feeds: [
      { key: 'recommended', label: '推荐', layout: 'timeline', pagination: 'infinite', detailLayout: 'post' },
      { key: 'popular', label: '热门', layout: 'timeline', pagination: 'infinite', detailLayout: 'post' },
    ],
    searchHint: '搜索 Reddit 帖子或输入 r/版块名（需登录）',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'relevance',
        options: [
          { value: 'relevance', label: '相关度' },
          { value: 'hot', label: '热门' },
          { value: 'top', label: '最佳' },
          { value: 'new', label: '最新' },
          { value: 'comments', label: '评论最多' },
        ],
      },
      {
        key: 't',
        label: '时间',
        default: 'all',
        options: [
          { value: 'all', label: '全部时间' },
          { value: 'hour', label: '1小时内' },
          { value: 'day', label: '今天' },
          { value: 'week', label: '本周' },
          { value: 'month', label: '本月' },
          { value: 'year', label: '今年' },
        ],
      },
    ],
    browseLayout: 'grid',

    async feed(key, req = {}) {
      await ensureLoggedIn(this);
      if (key !== 'recommended' && key !== 'popular') {
        throw Jmlis.error('CONFIG', '未知推荐列表');
      }
      const path = key === 'popular' ? '/r/popular/hot.json' : '/best.json';
      const params = { limit: 25 };
      if (req.cursor) params.after = String(req.cursor);
      const data = await apiJson(this, path, { params });
      return parseListing(data, req, '推荐', '');
    },

    async search(req = {}) {
      await ensureLoggedIn(this);
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const filters = (req && req.filters) || {};
      const validSorts = new Set(['relevance', 'hot', 'top', 'new', 'comments']);
      const sort = validSorts.has(String(filters.sort || '')) ? String(filters.sort) : 'relevance';
      const validTimes = new Set(['hour', 'day', 'week', 'month', 'year', 'all']);
      const timeRange = validTimes.has(String(filters.t || '')) ? String(filters.t) : 'all';
      const reqMediaType = String((req && req.mediaType) || '').trim().toLowerCase();

      const subMatch = /^\/?r\/([A-Za-z0-9][A-Za-z0-9_-]{1,20})\/?$/i.exec(keyword);
      if (subMatch && !BANNED_SUBREDDITS.has(subMatch[1].toLowerCase())) {
        const subName = subMatch[1];
        const subSort = (sort === 'new' || sort === 'top' || sort === 'hot') ? sort : 'hot';
        const params = { limit: 25, sort: subSort };
        if (subSort === 'top' && timeRange !== 'all') params.t = timeRange;
        if (req.cursor) params.after = String(req.cursor);
        const data = await apiJson(this, `/r/${encodeURIComponent(subName)}/${subSort}.json`, { params });
        return parseListing(data, req, 'r/' + subName, reqMediaType);
      }

      const params = {
        q: keyword,
        limit: 25,
        sort,
        restrict_sr: false,
      };
      if (timeRange) params.t = timeRange;
      if (req.cursor) params.after = String(req.cursor);
      const data = await apiJson(this, '/search.json', { params });
      return parseListing(data, req, '搜索', reqMediaType);
    },

    async detail(workId) {
      const parsed = parseWorkId(workId);
      const { work } = await fetchDetailData(this, parsed.id);
      const images = work.media.filter((m) => m.type === 'image');
      const videos = work.media.filter((m) => m.type === 'video');
      const chapters = [];
      if (videos.length) {
        videos.forEach((v, idx) => {
          chapters.push({
            id: v.episodeId || ('v:' + idx),
            title: videos.length > 1 ? '视频 ' + (idx + 1) : '视频',
            mediaType: 'video',
          });
        });
      }
      if (images.length) {
        chapters.push({
          id: 'images',
          title: '图集 (' + images.length + ')',
          mediaType: 'comic',
        });
      }
      return {
        id: work.id,
        mediaType: work.mediaType,
        detailLayout: 'post',
        title: work.title,
        subtitle: work.subtitle,
        content: work.text,
        description: work.text,
        url: work.url,
        authors: work.authors,
        author: work.uploader
          ? {
              name: work.uploader,
              handle: 'u/' + work.uploader,
              search: { keyword: 'author:' + work.uploader },
            }
          : undefined,
        uploader: work.uploader,
        category: work.category,
        community: work.category || undefined,
        communitySearch: work.category ? { keyword: work.category } : undefined,
        cover: work.cover,
        coverAspect: work.coverAspect,
        pages: images.length || undefined,
        uploaded: work.uploaded,
        publishedAt: work.publishedAt || undefined,
        likes: work.likes || undefined,
        tags: work.tags.length ? [{ label: '标签', tags: work.tags.map((name) => ({ name, keyword: name })) }] : [],
        isLiked: work.isLiked,
        isFavorited: work.isFavorited,
        locked: work.locked || undefined,
        media: work.attachments,
        stats: {
          likes: work.likesNum,
          comments: work.numComments,
          reposts: work.reposts,
        },
        chapters,
      };
    },

    async chapter(workId) {
      const parsed = parseWorkId(workId);
      const { work } = await fetchDetailData(this, parsed.id);
      const pages = work.media
        .filter((m) => m.type === 'image' && m.url)
        .map((m) => ({ url: m.url }));
      return { pages };
    },

    async videos(workId, chapterId) {
      await ensureLoggedIn(this);
      const parsed = parseWorkId(workId);
      const ep = String(chapterId || '').trim();
      if (ep && ep.startsWith('redgifs:')) {
        if (!/^redgifs:[a-z0-9]{4,80}$/.test(ep)) {
          throw Jmlis.error('CONFIG', '媒体数据无效');
        }
        return redgifsVideo(this, ep.slice('redgifs:'.length));
      }
      const { work } = await fetchDetailData(this, parsed.id);
      const videoList = work.media.filter((m) => m.type === 'video');
      let targetVideo = null;
      if (/^v:\d+$/.test(ep)) {
        const idx = Number(ep.slice(2));
        targetVideo = videoList[idx] || null;
      }
      if (!targetVideo) targetVideo = videoList[0] || null;
      if (!targetVideo) throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      if (targetVideo.episodeId) {
        return this.videos(workId, targetVideo.episodeId);
      }
      if (Array.isArray(targetVideo.sources) && targetVideo.sources.length) {
        const seen = new Set();
        const out = [];
        for (const s of targetVideo.sources) {
          if (!s || !s.url || seen.has(s.url)) continue;
          seen.add(s.url);
          out.push({
            quality: String(s.quality || '0'),
            label: s.label || (s.format === 'hls' ? 'HLS' : 'MP4'),
            url: s.url,
            format: s.format || 'mp4',
            preferred: out.length === 0,
            headers: { Referer: HOME + '/' },
          });
        }
        if (out.length) return out;
      }
      if (!targetVideo.url) {
        throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      }
      return [
        {
          quality: targetVideo.format === 'hls' ? 'hls' : '0',
          url: targetVideo.url,
          format: targetVideo.format || 'mp4',
          preferred: true,
          headers: { Referer: HOME + '/' },
        },
      ];
    },

    async comments(workId, req = {}) {
      await ensureLoggedIn(this);
      const { id } = parseWorkId(workId);
      const parent = req.parentId == null || req.parentId === '' ? null : String(req.parentId);
      const sort = req.sort || 'default';
      if (
        !COMMENT_ID_RE.test(id)
        || (parent && !COMMENT_ID_RE.test(parent))
        || (sort !== 'default' && sort !== 'confidence')
      ) {
        throw Jmlis.error('CONFIG', '评论数据无效');
      }
      const parentKey = parent ? 't1_' + parent : 't3_' + id;
      let nodes;
      let pending;
      let total;
      let snapshotKey;
      let offset = 0;

      if (req.cursor) {
        let cursor;
        try {
          cursor = JSON.parse(String(req.cursor));
        } catch (_) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        if (
          String(req.cursor).length > 512
          || !cursor
          || cursor.id !== id
          || cursor.parent !== parent
          || typeof cursor.snapshot !== 'string'
          || !/^[a-z0-9]+-[a-z0-9]+$/.test(cursor.snapshot)
          || !Number.isSafeInteger(cursor.offset)
          || cursor.offset < 0
        ) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        const snapshot = commentSnapshots.get(cursor.snapshot);
        if (!snapshot || Date.now() - snapshot.time > COMMENT_SNAPSHOT_TTL_MS) {
          const fresh = await this.comments(workId, Object.assign({}, req, { cursor: null, page: 1 }));
          return Object.assign({}, fresh, { reset: true, page: 1 });
        }
        if (snapshot.id !== id || snapshot.parent !== parent || cursor.offset > snapshot.pending.length) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        snapshotKey = cursor.snapshot;
        pending = snapshot.pending;
        offset = cursor.offset;
        const batch = pending.slice(offset, offset + COMMENT_BATCH_SIZE);
        offset += batch.length;
        nodes = [];
        for (const focus of batch) {
          try {
            const result = await commentThread(this, id, focus, 20);
            const node = result.nodes.find((item) => item.kind === 't1' && item.data && item.data.id === focus);
            if (!node || !node.data || node.data.parent_id !== parentKey) continue;
            nodes.push(node);
          } catch (_) {
            // Skip single broken focus comment instead of failing the whole page.
          }
        }
      } else {
        if (Number(req.page || 1) !== 1) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        const result = await commentThread(this, id, parent, 100);
        if (parent) {
          const node = result.nodes.find((item) => item.kind === 't1' && item.data && item.data.id === parent);
          if (!node) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
          nodes = commentChildren(node);
        } else {
          nodes = result.nodes;
          total = result.total;
        }
        pending = commentPending(nodes, parentKey);
        const returned = new Set(nodes.filter((n) => n && n.kind === 't1' && n.data).map((n) => n.data.id));
        pending = pending.filter((item) => !returned.has(item));
        snapshotKey = Date.now().toString(36) + '-' + (++commentSequence).toString(36);
        if (pending.length) {
          commentSnapshots.set(snapshotKey, { id, parent, pending, time: Date.now() });
          while (commentSnapshots.size > COMMENT_SNAPSHOT_LIMIT) {
            commentSnapshots.delete(commentSnapshots.keys().next().value);
          }
        }
      }

      const items = nodes
        .filter((node) => node && node.kind === 't1' && node.data && node.data.parent_id === parentKey)
        .map((node) => commentItem(node, id))
        .filter(Boolean);
      const hasNext = offset < pending.length;
      const cursor = hasNext ? JSON.stringify({ id, parent, snapshot: snapshotKey, offset }) : '';
      return {
        items,
        page: Math.max(1, Number(req.page || 1)),
        total: Number.isSafeInteger(total) && total >= 0 ? total : undefined,
        hasNext,
        cursor,
      };
    },

    async favorites(req = {}) {
      await ensureLoggedIn(this);
      const user = await fetchMe(this);
      if (!user || !user.name) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Reddit');
      }
      const params = { limit: 25 };
      if (req.cursor) params.after = String(req.cursor);
      const data = await apiJson(this, `/user/${encodeURIComponent(user.name)}/saved.json`, { params });
      return parseListing(data, req, '收藏', '');
    },

    async interaction(workId, req = {}) {
      await ensureLoggedIn(this);
      const { id } = parseWorkId(workId);
      const type = String((req && req.type) || '');
      if (type !== 'like' && type !== 'favorite') {
        throw Jmlis.error('UNSUPPORTED', '不支持的互动操作');
      }
      const user = await fetchMe(this);
      const modhash = user && typeof user.modhash === 'string' ? user.modhash : '';
      if (!modhash) {
        throw Jmlis.error('LOGIN_REQUIRED', '当前会话缺少操作凭证，请重新登录 Reddit');
      }
      const headers = {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Modhash': modhash,
        Referer: HOME + '/',
      };
      const val = Boolean(req.value);
      const endpoint = type === 'like' ? '/api/vote' : (val ? '/api/save' : '/api/unsave');
      const formBody = type === 'like'
        ? `id=${encodeURIComponent('t3_' + id)}&dir=${val ? 1 : 0}&uh=${encodeURIComponent(modhash)}`
        : `id=${encodeURIComponent('t3_' + id)}&uh=${encodeURIComponent(modhash)}`;
      const res = await this.http.post(API + endpoint, { headers, body: formBody });
      if (res.status === 401 || res.status === 403) {
        throw Jmlis.error('LOGIN_REQUIRED', 'Reddit 登录已过期或无权操作，请重新登录');
      }
      this.http.ensureOk(res);
      return type === 'like'
        ? { ok: true, liked: val }
        : { ok: true, favorited: val };
    },

    async checkAccount() {
      const cookies = await readCookies(this);
      if (!cookies.reddit_session) {
        try { await this.store.remove('account'); } catch (_) {}
        return { loggedIn: false };
      }
      const user = await fetchMe(this);
      if (!user) {
        try { await this.store.remove('account'); } catch (_) {}
        return { loggedIn: false };
      }
      const name = String(user.name || '');
      try { await this.store.set('account', { name }); } catch (_) {}
      return { loggedIn: true, username: name };
    },

    async logout() {
      try { await this.cookies.remove(HOME + '/', 'reddit_session'); } catch (_) {}
      try { await this.cookies.clear(); } catch (_) {}
      try { await this.store.remove('account'); } catch (_) {}
      embeddedToken = null;
      return { ok: true };
    },
  });
})();
