(() => {
  'use strict';

  const HOME = 'https://myfans.jp';
  const BASE = 'https://api.myfans.jp/api';
  const POST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const USERNAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
  const CATEGORY_CACHE_TTL_MS = 300 * 1000;

  let categoryCache = null;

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

  function parseJsonResponse(res) {
    try {
      return JSON.parse(String((res && res.body) || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
    }
  }

  function safeUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const u = Jmlis.url.parse(s, HOME);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return '';
    if (u.username || u.password) return '';
    return u.href;
  }

  function rawPostId(value) {
    let s = String(value || '').trim();
    if (s.startsWith('comic:')) s = s.slice('comic:'.length);
    else if (s.startsWith('video:')) s = s.slice('video:'.length);
    if (!POST_ID_RE.test(s)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return s;
  }

  function normalizeUser(input) {
    let s = String(input || '').trim();
    if (/^https?:\/\//i.test(s)) {
      const u = Jmlis.url.parse(s);
      if (!u || u.protocol !== 'https:' || (u.hostname !== 'myfans.jp' && u.hostname !== 'www.myfans.jp') || u.username || u.password) {
        return null;
      }
      const p = u.pathname.split('/').filter(Boolean);
      if (p.length !== 1) return null;
      s = p[0];
    } else if (s.startsWith('@')) {
      s = s.slice(1);
    } else {
      return null;
    }
    return USERNAME_RE.test(s) ? s : null;
  }

  async function api(ctx, path, params) {
    const settings = (ctx && ctx.settings) || {};
    const orientation = String(settings.sexual_orientation || 'all').trim().toLowerCase();
    const locale = String(settings.locale || 'ja').trim() || 'ja';
    const queryParams = Object.assign({}, params || {});
    if (orientation === 'woman' || orientation === 'general') {
      queryParams.sexual_orientation = orientation;
    }
    const res = await ctx.http.get(BASE + path, {
      params: queryParams,
      headers: {
        'Content-Type': 'application/json',
        'google-ga-data': 'event328',
        'x-vercel-env': 'production',
        'X-Mf-Locale': locale,
        Origin: HOME,
        Referer: HOME + '/',
      },
    });
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('BLOCKED', '访问受限，请在原站检查权限', { statusCode: res.status });
    }
    return parseJsonResponse(res);
  }

  async function loadCategories(ctx) {
    if (categoryCache && Date.now() - categoryCache.time < CATEGORY_CACHE_TTL_MS) {
      return categoryCache.values;
    }
    const data = await api(ctx, '/genres');
    if (!Array.isArray(data)) throw Jmlis.error('PARSE', '分类列表解析失败');
    const values = [{ value: 'all', label: '全部' }];
    const seen = new Set(['all']);
    for (const row of data) {
      const key = String((row && row.key) || '');
      const name = typeof (row && row.name) === 'string' ? row.name.trim() : '';
      if (!/^f-[a-z0-9-]{1,100}$/.test(key) || !name || seen.has(key)) continue;
      seen.add(key);
      values.push({ value: key, label: name });
    }
    if (values.length < 2 || values.length > 500) {
      throw Jmlis.error('PARSE', '分类列表解析失败');
    }
    categoryCache = { time: Date.now(), values };
    return values;
  }

  function formatFromUrl(urlStr) {
    const u = Jmlis.url.parse(urlStr, HOME);
    if (u && /\.m3u8$/i.test(u.pathname)) return 'hls';
    return 'mp4';
  }

  function parsePost(p) {
    const media = [];
    const main = (p.videos && Array.isArray(p.videos.main))
      ? p.videos.main.filter((v) => v && v.url)
      : [];
    const trial = (p.videos && Array.isArray(p.videos.trial))
      ? p.videos.trial.filter((v) => v && v.url)
      : [];
    const videos = main.length ? main : trial;

    for (const v of videos) {
      const dur = formatDuration(v.duration ?? v.duration_sec ?? v.length ?? p.duration);
      const vAspect = clampAspect(v.width ?? p.width, v.height ?? p.height, undefined);
      const qVal = Number(v.height);
      media.push({
        type: 'video',
        url: v.url,
        preview: v.image_url || p.thumbnail_url || '',
        format: formatFromUrl(v.url),
        previewOnly: !main.length,
        duration: dur || undefined,
        aspect: vAspect,
        width: Number(v.width) > 0 ? Number(v.width) : undefined,
        height: Number(v.height) > 0 ? Number(v.height) : undefined,
        quality: Number.isFinite(qVal) && qVal > 0 ? String(Math.floor(qVal)) : '0',
      });
    }

    const imgs = Array.isArray(p.images) ? p.images : [];
    for (const img of imgs) {
      if (img && img.url) {
        const iAspect = clampAspect(img.width, img.height, undefined);
        media.push({
          type: 'image',
          url: img.url,
          preview: img.square_thumbnail_url || img.url,
          previewOnly: p.visible !== true,
          blurred: p.visible !== true,
          aspect: iAspect,
          width: Number(img.width) > 0 ? Number(img.width) : undefined,
          height: Number(img.height) > 0 ? Number(img.height) : undefined,
        });
      }
    }

    if (!media.length && p.thumbnail_url) {
      media.push({
        type: 'image',
        url: p.thumbnail_url,
        preview: p.thumbnail_url,
        previewOnly: true,
        blurred: p.visible !== true,
      });
    }

    const rawId = String(p.id || '');
    const first = media[0];
    const mediaType = first && first.type === 'video' ? 'video' : 'comic';
    const userName = (p.user && typeof p.user.name === 'string') ? p.user.name : '';
    const userHandle = (p.user && typeof p.user.username === 'string') ? p.user.username : '';
    const userAvatar = safeUrl(p.user && p.user.avatar_url);
    const bodyText = typeof p.body === 'string' ? p.body : '';
    const published = typeof p.published_at === 'string' ? p.published_at : '';
    const locked = p.visible !== true;
    const images = media.filter((m) => m.type === 'image');
    const rawTags = [];
    const seenTags = new Set();
    const tagSources = [
      Array.isArray(p.tags) ? p.tags : [],
      Array.isArray(p.genres) ? p.genres : [],
      Array.isArray(p.hashtags) ? p.hashtags : [],
    ];
    for (const src of tagSources) {
      for (const t of src) {
        const name = Jmlis.utils.collapseWhitespace(
          typeof t === 'string' ? t : (t && (t.name || t.label || t.key)) || ''
        );
        if (!name || seenTags.has(name.toLowerCase())) continue;
        seenTags.add(name.toLowerCase());
        rawTags.push(name);
      }
    }
    const postDuration = (first && first.duration) || formatDuration(p.duration ?? p.duration_sec ?? p.length) || '';
    const coverAspect = (first && first.aspect) || (mediaType === 'video' ? 16 / 9 : undefined);
    const stats = {
      likes: Number.isFinite(Number(p.likes_count ?? p.likesCount ?? p.like_count))
        ? Math.max(0, Math.floor(Number(p.likes_count ?? p.likesCount ?? p.like_count)))
        : undefined,
      comments: Number.isFinite(Number(p.comments_count ?? p.commentsCount))
        ? Math.max(0, Math.floor(Number(p.comments_count ?? p.commentsCount)))
        : undefined,
      views: Number.isFinite(Number(p.views_count ?? p.view_count ?? p.pv))
        ? Math.max(0, Math.floor(Number(p.views_count ?? p.view_count ?? p.pv)))
        : undefined,
    };
    if (stats.likes === 0) stats.likes = undefined;
    if (stats.comments === 0) stats.comments = undefined;
    if (stats.views === 0) stats.views = undefined;
    if (!stats.likes && !stats.comments && !stats.views) {
      delete stats.likes;
      delete stats.comments;
      delete stats.views;
    }
    let vIdx = 0;
    const attachments = media.map((m) => ({
      type: m.type === 'video' ? 'video' : 'image',
      url: m.type === 'image' ? m.url : undefined,
      preview: m.preview || m.url || undefined,
      aspect: m.aspect,
      width: m.width,
      height: m.height,
      duration: m.duration,
      blurred: Boolean(m.blurred),
      chapterId: m.type === 'video' ? ('v:' + (vIdx++)) : undefined,
    }));

    return {
      rawId,
      id: mediaType + ':' + rawId,
      mediaType,
      title: userName || userHandle || rawId,
      subtitle: bodyText,
      text: bodyText,
      uploader: userHandle || userName,
      avatar: userAvatar,
      authors: userName ? [userName] : (userHandle ? [userHandle] : []),
      url: HOME + '/posts/' + rawId,
      date: published,
      uploaded: published ? published.slice(0, 10) : '',
      locked,
      cover: (first && first.preview) || (first && first.url) || '',
      coverAspect,
      duration: postDuration || undefined,
      tags: rawTags,
      pages: images.length || undefined,
      media: media.map((m, i) => Object.assign({}, m, { id: String(i) })),
      attachments,
      stats: Object.keys(stats).length ? stats : undefined,
    };
  }

  async function buildWorkPage(ctx, d, req, filterMediaType) {
    if (!d || !Array.isArray(d.data)) {
      throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
    }
    const page = Math.max(1, Number((req && req.page) || 1));
    const posts = await Jmlis.utils.mapLimit(d.data, 3, async (p) => {
      if (
        p &&
        ((Array.isArray(p.images) && p.images.length > 0) ||
          (p.videos && typeof p.videos === 'object' && (p.videos.main || p.videos.trial)))
      ) {
        return p;
      }
      const detail = await api(ctx, '/v2/posts/' + encodeURIComponent(p.id));
      if (!detail || detail.id !== p.id || (!Array.isArray(detail.images) && !detail.videos)) {
        throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
      }
      return Object.assign({}, p, detail);
    });

    const wantedType = (filterMediaType === 'comic' || filterMediaType === 'video')
      ? filterMediaType
      : '';
    const items = posts
      .map(parsePost)
      .filter((p) => !wantedType || p.mediaType === wantedType)
      .map((p) => ({
        id: p.id,
        mediaType: p.mediaType,
        detailLayout: 'post',
        title: p.title,
        subtitle: p.subtitle,
        content: p.text,
        authors: p.authors,
        author: {
          name: p.title,
          handle: p.uploader ? '@' + p.uploader : undefined,
          avatar: p.avatar || undefined,
          search: p.uploader ? { keyword: '@' + p.uploader } : undefined,
        },
        cover: p.cover,
        coverAspect: p.coverAspect,
        duration: p.duration,
        tags: p.tags.length ? p.tags : undefined,
        pages: p.pages,
        uploaded: p.uploaded,
        publishedAt: p.date || undefined,
        media: p.attachments,
        stats: p.stats,
        locked: p.locked,
      }));

    const next = d.pagination && d.pagination.next;
    const rawTotalPages = d.pagination && Number(d.pagination.total_pages);
    const totalPages = Number.isInteger(rawTotalPages) && rawTotalPages > 0 ? rawTotalPages : undefined;
    const hasNext = next != null
      || (next === undefined && d.data.length === 10 && (totalPages == null || page < totalPages));
    return {
      items,
      page,
      totalPages,
      cursor: hasNext ? String(next || page + 1) : '',
      hasNext,
    };
  }

  function parseCommentRow(row, workId, parentId) {
    if (!row || !POST_ID_RE.test(String(row.id || '')) || typeof row.body !== 'string') {
      throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
    }
    const user = row.user || {};
    const replyCount = Math.max(0, Number(row.replies_count) || 0);
    const avatar = safeUrl(user.avatar_url);
    return {
      id: workId + '/' + row.id,
      parentId: parentId || undefined,
      author: {
        name: typeof user.name === 'string' ? user.name : '',
        avatar: avatar || undefined,
      },
      body: String(row.body || '').replace(/\r\n?/g, '\n').trim(),
      date: row.created_at || '',
      likes: Number.isFinite(row.likes_count) ? Math.max(0, row.likes_count) : undefined,
      replyCount,
      repliesAvailable: !parentId && replyCount > 0,
      replies: [],
    };
  }

  async function fetchPostDetail(ctx, workId) {
    const id = rawPostId(workId);
    const detail = await api(ctx, '/v2/posts/' + encodeURIComponent(id));
    if (!detail || !detail.id) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return parsePost(detail);
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'myfans',
    name: 'myfans.jp',
    version: '1.1.2',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'other',
    language: 'multi',
    color: '#E91E63',
    description: 'myfans.jp 创作者精选、排行榜与搜索，支持公开图片、视频及视频预览播放',
    homepage: HOME,
    domains: ['myfans.jp', 'api.myfans.jp', 'mfcdn.jp'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: HOME + '/' },
    account: {
      type: 'cookies',
      loginUrl: `${HOME}/`,
      cookieUrl: `${HOME}/`,
    },
    settings: [
      {
        key: 'sexual_orientation',
        type: 'select',
        label: '内容倾向',
        default: 'all',
        options: [
          { value: 'all', label: '全部（不过滤）' },
          { value: 'woman', label: '默认（woman）' },
          { value: 'general', label: '全年龄（general）' },
        ],
      },
      {
        key: 'locale',
        type: 'select',
        label: '语言',
        default: 'ja',
        options: [
          { value: 'ja', label: '日本語' },
          { value: 'en', label: 'English' },
          { value: 'zh', label: '中文' },
        ],
      },
    ],
    linkPatterns: [
      'myfans\\.jp/posts/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})',
    ],
    idPattern: '^(?:(?:comic|video):)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$',
    defaultFeed: 'recommend',
    layout: 'timeline',
    pagination: 'infinite',
    detailLayout: 'post',
    feeds: [
      { key: 'recommend', label: '精选', layout: 'timeline', pagination: 'infinite', detailLayout: 'post' },
      {
        key: 'ranking',
        label: '排行榜',
        layout: 'timeline',
        pagination: 'infinite',
        detailLayout: 'post',
        options: [
          {
            key: 'category',
            label: '分类',
            default: 'all',
            dynamic: true,
            options: [{ value: 'all', label: '全部' }],
          },
          {
            key: 'term',
            label: '周期',
            default: 'daily',
            options: [
              { value: 'daily', label: '每天' },
              { value: 'weekly', label: '每周' },
            ],
          },
        ],
      },
    ],
    searchHint: '搜索关键词或输入 @用户名 / 主页链接',
    browseLayout: 'grid',

    async filterOptions(req = {}) {
      const filter = String((req && req.filter) || '').trim();
      const scope = String((req && req.scope) || '').trim();
      const feed = String((req && req.feed) || '').trim();
      if (filter === 'category' && (!scope || scope === 'feed') && (!feed || feed === 'ranking')) {
        return loadCategories(this);
      }
      return [];
    },

    async feed(key, req = {}) {
      if (key !== 'recommend' && key !== 'ranking') {
        throw Jmlis.error('CONFIG', '分页参数无效');
      }
      const page = Number(req.cursor || req.page || 1);
      if (!Number.isInteger(page) || page < 1 || page > 100000) {
        throw Jmlis.error('CONFIG', '分页参数无效');
      }
      const opts = (req && req.options) || {};
      const term = String(opts.term || 'daily');
      if (term !== 'daily' && term !== 'weekly') {
        throw Jmlis.error('CONFIG', '分页参数无效');
      }
      const category = String(opts.category || 'all');
      if (key === 'ranking' && category !== 'all') {
        const cats = await loadCategories(this);
        if (!cats.some((x) => x.value === category)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
      }
      let d;
      if (key === 'ranking' && page === 1 && category === 'all') {
        const groups = await api(this, '/ranking/posts', { term, all_posts_limit: 10 });
        const all = Array.isArray(groups) ? groups.find((g) => g && g.genre && g.genre.key === 'all') : null;
        if (!all || !Array.isArray(all.data)) {
          throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
        }
        d = { data: all.data };
      } else {
        const path = key === 'ranking'
          ? '/ranking/posts/' + encodeURIComponent(category)
          : '/stream/posts/pick';
        const params = { page, per_page: 10 };
        if (key === 'ranking') params.term = term;
        d = await api(this, path, params);
      }
      return buildWorkPage(this, d, { page }, '');
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const reqMediaType = String((req && req.mediaType) || '').trim().toLowerCase();

      const username = normalizeUser(keyword);
      if (username) {
        const u = await api(this, '/v2/users/show_by_username', { username });
        if (!u || !u.id) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
        const page = Number(req.cursor || req.page || 1);
        if (!Number.isInteger(page) || page < 1 || page > 100000) {
          throw Jmlis.error('CONFIG', '分页参数无效');
        }
        const d = await api(this, '/stream/users/' + encodeURIComponent(u.id) + '/posts', {
          page,
          per_page: 10,
        });
        return buildWorkPage(this, d, { page }, reqMediaType);
      }

      if (Number(req.page) > 1 && !req.cursor) {
        throw Jmlis.error('CONFIG', '分页参数无效');
      }
      const params = {
        query: keyword,
        sort_key: 'publish_start_at',
        per_page: 10,
      };
      if (req.cursor) params.cursor = String(req.cursor);
      else params.page = 1;
      const d = await api(this, '/stream/posts', params);
      const result = await buildWorkPage(this, d, req, reqMediaType);
      const cursor = (d.cursor && d.cursor.next) ? String(d.cursor.next) : '';
      return Object.assign({}, result, {
        cursor,
        hasNext: Boolean(cursor && cursor !== req.cursor),
      });
    },

    async detail(workId) {
      const post = await fetchPostDetail(this, workId);
      const videos = post.media.filter((m) => m.type === 'video');
      const images = post.media.filter((m) => m.type === 'image');
      const chapters = [];
      if (videos.length) {
        videos.forEach((v, idx) => {
          const baseTitle = v.previewOnly ? '试看预览' : '视频';
          chapters.push({
            id: 'v:' + idx,
            title: videos.length > 1 ? baseTitle + ' ' + (idx + 1) : baseTitle,
            mediaType: 'video',
          });
        });
      }
      if (images.length) {
        chapters.push({
          id: 'images',
          title: post.locked ? '预览图 (' + images.length + ')' : '图集 (' + images.length + ')',
          mediaType: 'comic',
        });
      }
      return {
        id: post.id,
        mediaType: post.mediaType,
        detailLayout: 'post',
        title: post.title,
        subtitle: post.subtitle,
        content: post.text,
        description: post.locked
          ? (post.text ? post.text + '\n\n（会员内容需在原站授权查看完整版）' : '会员内容需在原站授权查看完整版')
          : post.text,
        url: post.url,
        authors: post.authors,
        author: {
          name: post.title,
          handle: post.uploader ? '@' + post.uploader : undefined,
          avatar: post.avatar || undefined,
          search: post.uploader ? { keyword: '@' + post.uploader } : undefined,
        },
        uploader: post.uploader,
        cover: post.cover,
        coverAspect: post.coverAspect,
        pages: images.length || undefined,
        uploaded: post.uploaded,
        publishedAt: post.date || undefined,
        tags: post.tags.length ? [{ label: '标签', tags: post.tags.map((name) => ({ name, keyword: name })) }] : [],
        media: post.attachments,
        stats: post.stats,
        locked: post.locked,
        chapters,
      };
    },

    async chapter(workId) {
      const post = await fetchPostDetail(this, workId);
      const pages = post.media
        .filter((m) => m.type === 'image' && m.url)
        .map((m) => ({ url: m.url }));
      if (!pages.length && post.cover) {
        return { pages: [{ url: post.cover }] };
      }
      return { pages };
    },

    async videos(workId, chapterId) {
      const post = await fetchPostDetail(this, workId);
      const videoList = post.media.filter((m) => m.type === 'video' && m.url);
      if (!videoList.length) {
        throw Jmlis.error('UNSUPPORTED', '此内容暂无可播放的视频');
      }
      let targetIdx = 0;
      const cid = String(chapterId || '').trim();
      if (/^v:\d+$/.test(cid)) {
        const parsed = Number(cid.slice(2));
        if (parsed < 0 || parsed >= videoList.length) {
          throw Jmlis.error('NOT_FOUND', '视频分集不存在');
        }
        targetIdx = parsed;
      }
      const target = videoList[targetIdx];
      return [
        {
          quality: target.quality || '0',
          url: target.url,
          label: target.previewOnly ? '试看' : '正片',
          format: target.format || 'mp4',
          preferred: true,
          headers: {
            Origin: HOME,
            Referer: HOME + '/',
          },
        },
      ];
    },

    async checkAccount() {
      const cookies = await readCookies(this);
      const hasSession = Object.keys(cookies).some((k) => /session|token|auth|user|uid|jwt|login/i.test(k));
      return { loggedIn: hasSession };
    },

    async logout() {
      try { await this.cookies.clear(); } catch (_) {}
      try { await this.store.remove('account'); } catch (_) {}
      return { ok: true };
    },

    async comments(workId, req = {}) {
      const id = rawPostId(workId);
      const page = Number(req.cursor || req.page || 1);
      if (
        !Number.isInteger(page)
        || page < 1
        || page > 100000
        || !['default', ''].includes(req.sort || 'default')
      ) {
        throw Jmlis.error('CONFIG', '分页参数无效');
      }
      const parentId = String(req.parentId || '');
      if (parentId) {
        const parts = parentId.split('/');
        if (parts.length !== 2 || parts[0].toLowerCase() !== id.toLowerCase() || !POST_ID_RE.test(parts[1])) {
          throw Jmlis.error('CONFIG', '分页参数无效');
        }
        if (page > 1) return { items: [], page, hasNext: false };
        const rows = await api(this, '/v1/comments/' + encodeURIComponent(parts[1]) + '/replies');
        if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
        const items = rows.map((row) => parseCommentRow(row, id, parentId));
        return { items, page, hasNext: false, total: items.length };
      }
      const data = await api(this, '/v2/posts/' + encodeURIComponent(id) + '/comments', {
        page,
        per_page: 20,
      });
      if (!data || !Array.isArray(data.data) || !data.pagination || Number(data.pagination.current) !== page) {
        throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
      }
      const next = data.pagination.next;
      if (next != null && (!Number.isInteger(next) || next <= page)) {
        throw Jmlis.error('PARSE', '站点接口已变化，请稍后重试');
      }
      const seen = new Set();
      const items = [];
      for (const row of data.data) {
        const item = parseCommentRow(row, id, '');
        if (!seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      }
      const hasNext = items.length > 0 && next != null;
      return {
        items,
        page,
        hasNext,
        cursor: hasNext ? String(next) : '',
      };
    },
  });
})();
