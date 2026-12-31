(() => {
  const BASE = 'https://fansly.com';
  const API = 'https://apiv3.fansly.com/api/v1';
  const CDN_BASE = 'https://cdn3.fansly.com';
  const PAGE_SIZE = 10;
  const ID_RE = /^[0-9]{15,21}$/;
  const MEDIA_CACHE_TTL = 60000;
  const STORE_TOKEN = '__auth_fansly_token';
  const STORE_SESSION_ID = '__auth_fansly_session_id';
  const STORE_CLIENT_ID = '__auth_fansly_client_id';
  const LEGACY_STORE_TOKEN = 'fanslyToken';
  const LEGACY_STORE_SESSION_ID = 'fanslySessionId';
  const LEGACY_STORE_CLIENT_ID = 'fanslyClientId';
  const STORE_LOGGED_IN = 'fanslyLoggedIn';

  async function readAuthKey(ctx, key, legacyKey) {
    const val = await ctx.store.get(key);
    if (val !== undefined && val !== null && val !== '') return val;
    if (!legacyKey) return val;
    const legacy = await ctx.store.get(legacyKey);
    if (legacy !== undefined && legacy !== null && legacy !== '') {
      await ctx.store.set(key, legacy);
      await ctx.store.remove(legacyKey);
      return legacy;
    }
    return val;
  }

  const mediaCache = Jmlis.utils.lruMap(300);
  let clockInitialized = false;
  let serverTimeOffset = 0;
  let timestampIdentity = '';
  let lastClientTimestamp = 0;
  let clientInitPromise = null;

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '视频编号无效');
    return id;
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local')) return false;
    if (h.startsWith('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    return h.includes('.');
  }

  function cleanUrl(value) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return '';
    const u = Jmlis.url.parse(s, CDN_BASE);
    if (!u || u.username || u.password || u.port) return '';
    if (u.protocol !== 'https:' || !isPublicHost(u.hostname)) return '';
    u.hash = '';
    return u.href;
  }

  function apiUrl(path, params = {}) {
    const u = Jmlis.url.parse(API + path);
    if (!u) throw Jmlis.error('CONFIG', 'Fansly 请求地址无效');
    const merged = { ...params, 'ngsw-bypass': 'true' };
    for (const [k, v] of Object.entries(merged)) {
      if (v !== undefined && v !== null) {
        u.searchParams.set(k, String(v));
      }
    }
    return u.href;
  }

  function clientCheck(path, clientId = '') {
    // Fansly web interceptor cyrb53 hash of request path + device ID
    const value = `necvac-govry3-tybkYz_${path}_${clientId}`;
    let h1 = 3735928559;
    let h2 = 1103547991;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }

  async function nextClientTimestamp(ctx) {
    const token = await readAuthKey(ctx, STORE_TOKEN, LEGACY_STORE_TOKEN);
    const sessionId = await readAuthKey(ctx, STORE_SESSION_ID, LEGACY_STORE_SESSION_ID);
    const clientId = await readAuthKey(ctx, STORE_CLIENT_ID, LEGACY_STORE_CLIENT_ID);
    const identity = String((token && sessionId) || clientId || '');
    if (!ID_RE.test(identity)) throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
    const prefix = String(Date.now() + serverTimeOffset).slice(0, -4);
    let suffix = String(Number(identity.slice(-2, -1)) ^ Number(prefix.slice(-1)));
    if (suffix.length < 2) suffix += identity.slice(-1);
    let middle = String(Number(identity.slice(-1)) ^ Number(prefix.slice(-2, -1)));
    if (middle.length < 2) middle += identity.slice(-3, -2);
    const next = Number(prefix + middle + suffix);
    if (timestampIdentity !== identity) lastClientTimestamp = 0;
    timestampIdentity = identity;
    lastClientTimestamp = Math.max(lastClientTimestamp, next);
    return lastClientTimestamp;
  }

  async function initializeClient(ctx) {
    if (!clientInitPromise) {
      clientInitPromise = (async () => {
        if (!clockInitialized) {
          const version = await apiRequest(ctx, '/versioning', {}, false);
          if (!version || !Number.isSafeInteger(version.ts) || version.ts <= 0) {
            throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
          }
          const offset = version.ts - Date.now();
          serverTimeOffset = Math.abs(offset) > 30000 ? offset : 0;
          clockInitialized = true;
        }
        const savedClientId = String((await readAuthKey(ctx, STORE_CLIENT_ID, LEGACY_STORE_CLIENT_ID)) || '');
        if (!ID_RE.test(savedClientId)) {
          const id = await apiRequest(ctx, '/device/id', {}, false);
          if (typeof id !== 'string' || !ID_RE.test(id)) {
            throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
          }
          await ctx.store.set(STORE_CLIENT_ID, id);
        }
      })();
    }
    try {
      await clientInitPromise;
    } finally {
      clientInitPromise = null;
    }
  }

  async function apiRequest(ctx, path, params = {}, initialize = true) {
    if (initialize) await initializeClient(ctx);
    const url = apiUrl(path, params);
    const parsed = Jmlis.url.parse(url);
    const headers = { Accept: 'application/json' };
    if (initialize) {
      const token = await readAuthKey(ctx, STORE_TOKEN, LEGACY_STORE_TOKEN);
      const clientId = String((await readAuthKey(ctx, STORE_CLIENT_ID, LEGACY_STORE_CLIENT_ID)) || '');
      const sessionId = String((await readAuthKey(ctx, STORE_SESSION_ID, LEGACY_STORE_SESSION_ID)) || '');
      headers['fansly-client-ts'] = String(await nextClientTimestamp(ctx));
      headers['fansly-client-check'] = clientCheck(parsed ? parsed.pathname : `/api/v1${path}`, clientId);
      if (clientId) headers['fansly-client-id'] = clientId;
      if (sessionId) headers['fansly-session-id'] = sessionId;
      if (typeof token === 'string' && token) headers.authorization = token;
    }
    const r = await ctx.http.get(url, { timeout: 30000, headers });
    if (!r || typeof r.status !== 'number') {
      throw Jmlis.error('NETWORK', 'Fansly 请求失败');
    }
    if (r.status < 200 || r.status >= 300) {
      const unauth = r.status === 401 || r.status === 403;
      throw Jmlis.error(
        unauth ? 'LOGIN_REQUIRED' : 'HTTP',
        unauth ? '请先登录 Fansly 后查看此内容' : 'Fansly 请求失败',
        { statusCode: r.status },
      );
    }
    let data;
    try {
      data = JSON.parse(String(r.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
    }
    if (
      !data ||
      data.success !== true ||
      !data.response ||
      (typeof data.response !== 'object' && !(path === '/device/id' && typeof data.response === 'string'))
    ) {
      const unauthorized = [401, 403].includes(Number(data && data.error && data.error.code));
      throw Jmlis.error(
        unauthorized ? 'LOGIN_REQUIRED' : 'PARSE',
        unauthorized ? '请先登录 Fansly 后查看此内容' : 'Fansly 返回的数据无效',
      );
    }
    return data.response;
  }

  function rememberEntries(entries) {
    for (const entry of entries) {
      if (entry && entry.id && entry.media) {
        mediaCache.set(entry.id, entry);
      }
    }
  }

  function formatDuration(seconds) {
    const sec = Math.floor(Number(seconds) || 0);
    if (sec <= 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function parseMetaObj(value) {
    if (!value) return null;
    if (typeof value === 'object') return value;
    try {
      const parsed = JSON.parse(String(value));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function extractMediaDuration(raw) {
    if (!raw) return '';
    let sec = Number(raw.duration);
    if (!Number.isFinite(sec) || sec <= 0) {
      const meta = parseMetaObj(raw.metadata);
      if (meta && Number(meta.duration) > 0) sec = Number(meta.duration);
    }
    if ((!Number.isFinite(sec) || sec <= 0) && Array.isArray(raw.variants)) {
      for (const v of raw.variants) {
        const meta = v ? parseMetaObj(v.metadata) : null;
        if (meta && Number(meta.duration) > 0) {
          sec = Number(meta.duration);
          break;
        }
      }
    }
    return formatDuration(sec);
  }

  function extractAspect(raw, fallback) {
    const w = Number(raw && raw.width);
    const h = Number(raw && raw.height);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      const ratio = w / h;
      if (ratio > 0.2 && ratio < 5.0) return ratio;
    }
    return fallback;
  }

  function firstLocationUrl(obj) {
    const rawLoc =
      (obj && obj.locations && obj.locations[0] && obj.locations[0].location) ||
      (obj && obj.location) ||
      '';
    return cleanUrl(rawLoc);
  }

  function previewLocationUrl(variants) {
    const list = Array.isArray(variants) ? variants : [];
    const preview =
      list.find((v) => v && v.type === 3 && firstLocationUrl(v)) ||
      list.find((v) => v && v.type === 1 && /^image\//i.test(String(v.mimetype || '')) && firstLocationUrl(v)) ||
      list.find((v) => v && v.type === 4 && firstLocationUrl(v)) ||
      list.find((v) => v && /^image\//i.test(String(v.mimetype || '')) && firstLocationUrl(v));
    return preview ? { url: firstLocationUrl(preview), width: Number(preview.width) || 0, height: Number(preview.height) || 0 } : { url: '', width: 0, height: 0 };
  }

  function buildWork(suggestion, data, loggedIn) {
    const offer = String((suggestion && suggestion.mediaOfferId) || '');
    const accountMedia = Array.isArray(data && data.accountMedia) ? data.accountMedia : [];
    const posts = Array.isArray(data && data.posts) ? data.posts : [];
    const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
    const media = accountMedia.find((x) => x && String(x.id) === offer);
    const postId = String((suggestion && suggestion.correlationId) || '');
    const post = posts.find((x) => x && String(x.id) === postId);
    if (!media || !media.media || !ID_RE.test(offer)) {
      return null;
    }
    const raw = media.media;
    const mediaTypeNum = Number(raw.type);
    const mimeStr = String(raw.mimetype || '');
    const isVideo = mediaTypeNum === 2 && /^video\//i.test(mimeStr);
    const isImage = mediaTypeNum === 1 && (!mimeStr || /^image\//i.test(mimeStr));
    if (!isVideo && !isImage) {
      return null;
    }
    const sensitive = (Number(raw.flags) & 128) !== 0;
    const variants = Array.isArray(raw.variants) ? raw.variants : [];
    const location = firstLocationUrl(raw);
    const paid = media.access !== true;
    const playable = isVideo
      ? Boolean(location || variants.some((v) => v && firstLocationUrl(v) && !/^image\//i.test(String(v.mimetype || ''))))
      : Boolean(location);
    const access =
      !paid &&
      media.deleted !== true &&
      (!sensitive || loggedIn) &&
      playable;
    const needsLogin = !paid && !loggedIn && !access;
    const previewInfo = previewLocationUrl(variants);
    const cover = previewInfo.url || (isImage ? location : '');
    const coverAspect = extractAspect(
      previewInfo.width && previewInfo.height ? previewInfo : raw,
      isVideo ? 9 / 16 : 3 / 4,
    );
    const duration = isVideo ? extractMediaDuration(raw) : '';
    const account = accounts.find((x) => x && String(x.id) === String(media.accountId));
    const accountName = String((account && (account.displayName || account.username)) || '');
    const accountHandle = String((account && account.username) || '').trim();
    const accountAvatar = firstLocationUrl(account && account.avatar);
    const rawContent = String((post && post.content) || '').trim();
    const fallbackTitle = isImage ? 'Fansly 图片' : 'Fansly 视频';
    const title = String(rawContent || accountName || fallbackTitle)
      .trim()
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, '') || fallbackTitle;
    const tagNames = (Array.isArray(suggestion && suggestion.postTags) ? suggestion.postTags : [])
      .map((x) => x && x.tag)
      .filter((x) => typeof x === 'string' && x.trim() && x.length < 80)
      .map((x) => x.trim());

    const attachmentsOut = [];
    const imageUrls = [];
    if (post && Array.isArray(post.attachments) && post.attachments.length) {
      for (const att of post.attachments) {
        if (!att || att.contentType !== 1) continue;
        const am = accountMedia.find((x) => x && String(x.id) === String(att.contentId));
        if (!am || !am.media) continue;
        const amRaw = am.media;
        const amType = Number(amRaw.type);
        if (amType !== 1 && amType !== 2) continue;
        const amLoc = firstLocationUrl(amRaw);
        const amPrev = previewLocationUrl(amRaw.variants);
        const amLocked = am.access !== true || am.deleted === true;
        const amAspect = extractAspect(amPrev.width && amPrev.height ? amPrev : amRaw, amType === 2 ? 9 / 16 : 3 / 4);
        const attItem = {
          type: amType === 1 ? 'image' : 'video',
          aspect: amAspect,
          chapterId: String(am.id),
        };
        if (amType === 1 && amLoc) {
          attItem.url = amLoc;
          if (!amLocked) imageUrls.push(amLoc);
        }
        if (amPrev.url || (amType === 1 && amLoc)) {
          attItem.preview = amPrev.url || amLoc;
        }
        if (Number(amRaw.width) > 0) attItem.width = Math.round(Number(amRaw.width));
        if (Number(amRaw.height) > 0) attItem.height = Math.round(Number(amRaw.height));
        if (amType === 2) {
          const d = extractMediaDuration(amRaw);
          if (d) attItem.duration = d;
        }
        if (amLocked) attItem.blurred = true;
        attachmentsOut.push(attItem);
      }
    }
    if (!attachmentsOut.length && (cover || location)) {
      const single = {
        type: isImage ? 'image' : 'video',
        aspect: coverAspect,
        chapterId: offer,
      };
      if (isImage && location) single.url = location;
      if (cover) single.preview = cover;
      if (Number(raw.width) > 0) single.width = Math.round(Number(raw.width));
      if (Number(raw.height) > 0) single.height = Math.round(Number(raw.height));
      if (duration) single.duration = duration;
      if (!access) single.blurred = true;
      attachmentsOut.push(single);
    }
    if (isImage && location && !imageUrls.length && access) {
      imageUrls.push(location);
    }

    const sanitizedVariants = variants
      .map((v) => {
        if (!v) return null;
        const vUrl = firstLocationUrl(v);
        if (!vUrl) return null;
        return {
          type: Number(v.type) || 0,
          mimetype: String(v.mimetype || ''),
          width: Number(v.width) || 0,
          height: Number(v.height) || 0,
          location: vUrl,
        };
      })
      .filter(Boolean);

    const entry = {
      id: offer,
      accountId: String(media.accountId || ''),
      access,
      paid,
      needsLogin,
      sensitive,
      fetchedAt: Date.now(),
      images: imageUrls,
      media: {
        id: String(raw.id || ''),
        type: mediaTypeNum,
        mimetype: mimeStr,
        width: Number(raw.width) || 0,
        height: Number(raw.height) || 0,
        location,
        variants: sanitizedVariants,
      },
    };
    const publishedMs = Number(post && post.createdAt) * 1000;
    const publishedAt = Number.isFinite(publishedMs) && publishedMs > 0 && publishedMs < 8640000000000000
      ? new Date(publishedMs).toISOString()
      : '';
    const work = {
      id: offer,
      title,
      description: rawContent,
      subtitle: accountName,
      authors: accountName ? [accountName] : [],
      cover,
      coverAspect,
      url: postId ? `${BASE}/post/${postId}` : `${BASE}/media/${offer}`,
      locked: !access,
      tags: tagNames.length
        ? [{ namespace: 'tag', label: '标签', tags: tagNames.map((name) => ({ name, keyword: name })) }]
        : [],
      mediaType: isImage ? 'comic' : 'video',
      chapters: null,
      singleChapterId: offer,
    };
    if (duration) work.duration = duration;
    if (publishedAt) {
      work.publishedAt = publishedAt;
      work.uploaded = publishedAt;
    }
    if (attachmentsOut.length) work.media = attachmentsOut;
    if (isImage && imageUrls.length) work.pages = imageUrls.length;
    if (accountName || accountHandle) {
      const authorObj = { name: accountName || accountHandle };
      if (accountHandle) {
        authorObj.handle = accountHandle;
        authorObj.search = { keyword: accountHandle };
        work.authorSearch = { keyword: accountHandle };
      }
      if (accountAvatar) authorObj.avatar = accountAvatar;
      work.author = authorObj;
    }
    const stats = {};
    const likeCount = Number(post && (post.likeCount ?? post.likes));
    const viewCount = Number(post && (post.viewCount ?? post.views));
    const commentCount = Number(post && (post.replyCount ?? post.commentCount));
    if (Number.isFinite(likeCount) && likeCount > 0) {
      stats.likes = Math.floor(likeCount);
      work.likes = String(Math.floor(likeCount));
    }
    if (Number.isFinite(viewCount) && viewCount > 0) {
      stats.views = Math.floor(viewCount);
      work.views = Math.floor(viewCount);
    }
    if (Number.isFinite(commentCount) && commentCount > 0) {
      stats.comments = Math.floor(commentCount);
    }
    if (Object.keys(stats).length) work.stats = stats;
    if (
      ID_RE.test(postId) &&
      Array.isArray(post && post.attachments) &&
      post.attachments.some((a) => a && a.contentType === 1 && String(a.contentId) === offer)
    ) {
      entry.postId = postId;
    }
    entry.preview = work;
    return { entry, work };
  }

  async function listSuggestions(ctx, tagIds, after, limit, action) {
    const response = await apiRequest(ctx, '/contentdiscovery/media/suggestionsnew', {
      before: 0,
      after,
      tagIds: (tagIds || []).join(','),
      limit,
      offset: 0,
    });
    if (!Array.isArray(response.mediaOfferSuggestions)) {
      throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
    }
    if (!response.mediaOfferSuggestions.length) {
      ctx.log('info', { action, reason: 'UPSTREAM_EMPTY' });
      return { items: [], hasNext: false, cursor: undefined };
    }
    if (!Array.isArray(response.aggregationData && response.aggregationData.accountMedia)) {
      throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
    }
    const loggedIn = (await ctx.store.get(STORE_LOGGED_IN)) === true;
    const built = response.mediaOfferSuggestions
      .map((s) => buildWork(s, response.aggregationData, loggedIn))
      .filter(Boolean);
    if (!built.length) {
      ctx.log('info', { action, reason: 'NO_VIDEO' });
    }
    rememberEntries(built.map((x) => x.entry));
    const lastSuggestion = response.mediaOfferSuggestions[response.mediaOfferSuggestions.length - 1];
    const cursor = String((lastSuggestion && lastSuggestion.id) || '');
    if (!ID_RE.test(cursor)) {
      throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
    }
    return { items: built, hasNext: true, cursor };
  }

  async function searchTags(ctx, keyword) {
    const query = String(keyword || '')
      .trim()
      .replace(/^#/, '')
      .slice(0, 100)
      .replace(/[\uD800-\uDBFF]$/, '');
    if (!query) return [];
    const response = await apiRequest(ctx, '/search/mediaoffersuggestiontags', {
      query,
      limit: 10,
      offset: 0,
    });
    const rows = response && response.searchResults && response.searchResults.mediaOfferSuggestionTags;
    if (!Array.isArray(rows)) throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
    const seen = new Set();
    return rows
      .slice(0, 10)
      .map((x) => ({
        id: String((x && x.id) || ''),
        tag: String((x && (x.tag || x.label)) || '').trim(),
        label: Jmlis.utils.collapseWhitespace((x && (x.label || x.tag)) || ''),
      }))
      .filter((x) => {
        const key = x.tag.toLowerCase();
        if (
          !ID_RE.test(x.id) ||
          !x.tag ||
          x.tag.length > 100 ||
          /[\x00-\x1f\x7f]/.test(x.tag + x.label) ||
          !x.label ||
          x.label.length > 256 ||
          seen.has(key)
        ) {
          return false;
        }
        seen.add(key);
        return true;
      });
  }

  async function loadMedia(ctx, id) {
    const mediaId = validId(id);
    const previous = mediaCache.get(mediaId);
    if (previous && Date.now() - previous.fetchedAt < MEDIA_CACHE_TTL) {
      return previous;
    }
    const loggedIn = (await ctx.store.get(STORE_LOGGED_IN)) === true;
    let media = null;
    try {
      const rows = await apiRequest(ctx, '/account/media', { ids: mediaId });
      if (Array.isArray(rows)) {
        media = rows.find((row) => row && String(row.id) === mediaId) || null;
      }
    } catch (err) {
      if (!previous || (err && err.code === 'LOGIN_REQUIRED')) throw err;
    }
    let agg = { accountMedia: media ? [media] : [], posts: [], accounts: [] };
    let postId = (previous && previous.postId) || '';
    if (!media) {
      // Cold-start fallback: id may be a /post/<id> link
      try {
        const postRes = await apiRequest(ctx, '/post', { ids: mediaId });
        const post = postRes && Array.isArray(postRes.posts)
          ? postRes.posts.find((p) => p && String(p.id) === mediaId)
          : null;
        if (post && Array.isArray(postRes.accountMedia) && postRes.accountMedia.length) {
          const att = Array.isArray(post.attachments)
            ? post.attachments.find((a) => a && a.contentType === 1)
            : null;
          const targetMedia = (att && postRes.accountMedia.find((m) => m && String(m.id) === String(att.contentId)))
            || postRes.accountMedia[0];
          if (targetMedia && ID_RE.test(String(targetMedia.id || ''))) {
            media = targetMedia;
            postId = mediaId;
            agg = {
              accountMedia: postRes.accountMedia,
              posts: postRes.posts,
              accounts: Array.isArray(postRes.accounts) ? postRes.accounts : [],
            };
          }
        }
      } catch (_) {}
    } else if (!previous || !previous.preview) {
      try {
        const locRes = await apiRequest(ctx, '/mediaoffers/mediaoffers', {
          locationType: 1001,
          mediaOfferId: mediaId,
        });
        const loc = locRes && Array.isArray(locRes.data)
          ? locRes.data.find((row) => row && String(row.mediaOfferId) === mediaId && row.locationType === 1001 && ID_RE.test(String(row.correlationId || '')))
          : null;
        if (loc) {
          postId = String(loc.correlationId);
          const postRes = await apiRequest(ctx, '/post', { ids: postId });
          if (postRes && typeof postRes === 'object') {
            if (Array.isArray(postRes.posts)) agg.posts = postRes.posts;
            if (Array.isArray(postRes.accounts)) agg.accounts = postRes.accounts;
            if (Array.isArray(postRes.accountMedia)) {
              const ids = new Set(agg.accountMedia.map((x) => String(x.id)));
              for (const row of postRes.accountMedia) {
                if (row && !ids.has(String(row.id))) agg.accountMedia.push(row);
              }
            }
          }
        }
      } catch (_) {}
    }
    if (!media) {
      if (previous) return previous;
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    const result = buildWork(
      { mediaOfferId: String(media.id), correlationId: postId },
      agg,
      loggedIn,
    );
    if (!result) {
      if (previous) return previous;
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    result.entry.preview = {
      ...(previous && previous.preview ? previous.preview : {}),
      ...result.work,
      cover: result.work.cover || (previous && previous.preview && previous.preview.cover) || '',
      locked: !result.entry.access,
    };
    if (previous && previous.preview) {
      if (!result.work.description && previous.preview.description) {
        result.entry.preview.description = previous.preview.description;
      }
      if (!result.work.publishedAt && previous.preview.publishedAt) {
        result.entry.preview.publishedAt = previous.preview.publishedAt;
        result.entry.preview.uploaded = previous.preview.uploaded || previous.preview.publishedAt;
      }
      if (!result.work.author && previous.preview.author) {
        result.entry.preview.author = previous.preview.author;
        result.entry.preview.authors = previous.preview.authors;
      }
      if ((!result.work.tags || !result.work.tags.length) && previous.preview.tags && previous.preview.tags.length) {
        result.entry.preview.tags = previous.preview.tags;
      }
      if (!result.work.stats && previous.preview.stats) {
        result.entry.preview.stats = previous.preview.stats;
      }
    }
    if (!previous && !postId) result.entry.preview.url = `${BASE}/media/${String(media.id)}`;
    if (postId && !result.entry.postId) result.entry.postId = postId;
    rememberEntries([result.entry]);
    return result.entry;
  }

  function parseCookieSession(cookieHeader) {
    const raw = String(cookieHeader || '');
    const m = raw.match(/(?:^|;\s*)session_active_session=([^;]+)/);
    if (!m || !m[1]) return null;
    try {
      const decoded = decodeURIComponent(m[1].trim());
      return JSON.parse(decoded);
    } catch (_) {
      return null;
    }
  }

  async function verifySession(ctx) {
    const token = await readAuthKey(ctx, STORE_TOKEN, LEGACY_STORE_TOKEN);
    if (typeof token !== 'string' || !token) {
      await ctx.store.set(STORE_LOGGED_IN, false);
      return { loggedIn: false };
    }
    try {
      const response = await apiRequest(ctx, '/account/me');
      const account = response && response.account;
      const loggedIn = Boolean(
        account &&
        ID_RE.test(String(account.id || '')) &&
        typeof account.username === 'string' &&
        account.username.trim(),
      );
      const username = String((account && (account.displayName || account.username)) || 'Fansly');
      await ctx.store.set(STORE_LOGGED_IN, loggedIn);
      return loggedIn ? { loggedIn: true, username } : { loggedIn: false };
    } catch (err) {
      if (err && err.code === 'LOGIN_REQUIRED') {
        await ctx.store.set(STORE_LOGGED_IN, false);
        return { loggedIn: false };
      }
      throw err;
    }
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'fansly',
    name: 'Fansly',
    version: '1.1.2',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['video', 'comic'],
    category: 'shortvideo',
    language: 'en',
    color: '#00AFF0',
    description: '支持公开短视频与图片帖；敏感/付费内容标注锁定，支持标签搜索、联想、评论与 MP4/HLS 播放',
    homepage: `${BASE}/explore/foryou`,
    domains: ['fansly.com'],
    network: { mode: 'native', vpnHint: true },
    account: {
      type: 'cookies',
      loginUrl: `${BASE}/`,
      cookieUrl: `${BASE}/`,
      requiredCookies: ['session_active_session'],
    },
    idPattern: '^[0-9]{15,21}$',
    linkPatterns: [
      'fansly\\.com/media/([0-9]{15,21})(?:[/?#]|$)',
      'fansly\\.com/post/([0-9]{15,21})(?:[/?#]|$)',
    ],
    defaultFeed: 'recommend',
    layout: 'shortVideo',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [{ key: 'recommend', label: '推荐', layout: 'shortVideo', pagination: 'infinite' }],
    searchHint: '搜索标签（如 cosplay）',
    searchFilters: [
      {
        key: 'tag',
        label: '标签',
        default: '',
        dynamic: true,
        options: [{ value: '', label: '默认' }],
      },
    ],

    async feed(key, req = {}) {
      if (key !== 'recommend') throw Jmlis.error('CONFIG', '未知推荐列表');
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (page > 1 && !(req && req.cursor)) {
        throw Jmlis.error('CONFIG', '请按顺序加载推荐');
      }
      const cursor = req && req.cursor ? validId(req.cursor) : '0';
      const result = await listSuggestions(this, [], cursor, PAGE_SIZE, 'feed');
      return {
        items: result.items.map((x) => x.work),
        page,
        hasNext: result.hasNext,
        cursor: result.hasNext ? result.cursor : undefined,
      };
    },

    async searchSuggestions(keyword) {
      const rows = await searchTags(this, keyword);
      return rows.map((x) => ({ keyword: x.tag, label: x.label }));
    },

    async filterOptions(req = {}) {
      if (!req || req.scope !== 'search' || req.filter !== 'tag') {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const kw = String(req.keyword || (req.values && req.values.keyword) || '').trim();
      if (kw) {
        const rows = await searchTags(this, kw);
        return [{ value: '', label: '默认' }, ...rows.map((x) => ({ value: x.tag, label: x.label }))];
      }
      const options = [{ value: '', label: '默认' }];
      const seen = new Set();
      try {
        const response = await apiRequest(this, '/contentdiscovery/media/suggestionsnew', {
          before: 0,
          after: '0',
          tagIds: '',
          limit: 20,
          offset: 0,
        });
        const list = Array.isArray(response && response.mediaOfferSuggestions)
          ? response.mediaOfferSuggestions
          : [];
        for (const s of list) {
          const tags = Array.isArray(s && s.postTags) ? s.postTags : [];
          for (const t of tags) {
            const tag = String((t && t.tag) || '').trim();
            const lower = tag.toLowerCase();
            if (!tag || tag.length > 80 || seen.has(lower)) continue;
            seen.add(lower);
            options.push({ value: tag, label: tag });
            if (options.length >= 21) break;
          }
          if (options.length >= 21) break;
        }
      } catch (_) {}
      return options;
    },

    async search(req = {}) {
      const query = String((req && req.keyword) || '')
        .trim()
        .replace(/^#/, '')
        .slice(0, 100)
        .replace(/[\uD800-\uDBFF]$/, '');
      if (!query) return { items: [], page: 1, hasNext: false };
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (page > 1 && !(req && req.cursor)) {
        throw Jmlis.error('CONFIG', '请按顺序加载搜索');
      }
      const after = req && req.cursor ? validId(req.cursor) : '0';
      const rows = await searchTags(this, query);
      const selected = String((req && req.filters && req.filters.tag) || '');
      const match = selected
        ? rows.find((x) => x.tag === selected)
        : rows.find((x) => x.tag.toLowerCase() === query.toLowerCase()) || rows[0];
      if (selected && !match) throw Jmlis.error('CONFIG', '筛选参数无效');
      if (!match || !match.id) return { items: [], page, hasNext: false };
      const result = await listSuggestions(this, [String(match.id)], after, PAGE_SIZE, 'search');
      return {
        items: result.items.map((x) => x.work),
        page,
        hasNext: result.hasNext,
        cursor: result.hasNext ? result.cursor : undefined,
      };
    },

    async detail(id) {
      return (await loadMedia(this, id)).preview;
    },

    async chapter(id, chapterId) {
      const targetId = chapterId && chapterId !== '_' && ID_RE.test(String(chapterId))
        ? String(chapterId)
        : validId(id);
      const entry = await loadMedia(this, targetId);
      if (!entry.access) {
        if (entry.paid) {
          throw Jmlis.error('UNSUPPORTED', '此内容需要在 Fansly 订阅或购买后才能观看');
        }
        if ((await this.store.get(STORE_LOGGED_IN)) !== true) {
          throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Fansly 后查看此内容');
        }
        throw Jmlis.error('UNSUPPORTED', '此内容暂无可用图片地址');
      }
      const urls = Array.isArray(entry.images) && entry.images.length
        ? entry.images
        : (entry.media && entry.media.type === 1 && entry.media.location ? [entry.media.location] : []);
      if (!urls.length) throw Jmlis.error('UNSUPPORTED', '此内容暂无可用图片地址');
      return {
        pages: urls.map((url) => ({
          url,
          headers: { Referer: `${BASE}/` },
        })),
      };
    },

    async videos(id, episodeId) {
      const targetId = episodeId && episodeId !== '_' && ID_RE.test(String(episodeId))
        ? String(episodeId)
        : validId(id);
      const entry = await loadMedia(this, targetId);
      if (!entry.access) {
        if (entry.paid) {
          throw Jmlis.error('UNSUPPORTED', '此视频需要在 Fansly 订阅或购买后才能观看');
        }
        if ((await this.store.get(STORE_LOGGED_IN)) !== true) {
          throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Fansly 后查看此内容');
        }
        throw Jmlis.error('UNSUPPORTED', '此视频暂无可用播放地址');
      }
      const sources = [];
      const seen = new Set();
      const pushSource = (rawUrl, mime, h, isHlsHint) => {
        const url = cleanUrl(rawUrl);
        if (!url || seen.has(url)) return;
        const parsed = Jmlis.url.parse(url);
        const path = parsed ? parsed.pathname : '';
        const mimeLow = String(mime || '').toLowerCase();
        const isHls = Boolean(isHlsHint || mimeLow.includes('mpegurl') || /\.m3u8$/i.test(path));
        const isMp4 = mimeLow.includes('mp4') || mimeLow.includes('quicktime') || /\.(?:mp4|mov)$/i.test(path);
        if (!isHls && !isMp4) return;
        seen.add(url);
        const height = Number(h) > 0 ? Math.round(Number(h)) : 0;
        const format = isHls ? 'hls' : 'mp4';
        sources.push({
          url,
          format,
          quality: height > 0 ? String(height) : (isHls ? 'auto' : 'original'),
          label: height > 0 ? `${height}P${isHls ? ' HLS' : ''}` : (isHls ? 'HLS' : 'MP4'),
          headers: { Referer: `${BASE}/` },
        });
      };
      const variants = entry.media && Array.isArray(entry.media.variants) ? entry.media.variants : [];
      for (const v of variants) {
        if (!v || /^image\//i.test(String(v.mimetype || '')) || v.type === 3 || v.type === 4) continue;
        pushSource(v.location, v.mimetype, v.height, v.type === 302 || v.type === 303);
      }
      if (entry.media && entry.media.location) {
        pushSource(entry.media.location, entry.media.mimetype, entry.media.height, false);
      }
      if (!sources.length) throw Jmlis.error('UNSUPPORTED', '此视频暂无可用播放地址');
      sources.sort((a, b) => {
        const ah = /^\d+$/.test(a.quality) ? Number(a.quality) : 0;
        const bh = /^\d+$/.test(b.quality) ? Number(b.quality) : 0;
        if (bh !== ah) return bh - ah;
        return (a.format === 'hls' ? 1 : 0) - (b.format === 'hls' ? 1 : 0);
      });
      sources[0].preferred = true;
      return sources;
    },

    async comments(value, req = {}) {
      const mediaId = validId(value);
      const page = Number((req && req.page) || 1);
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        (req && req.cursor) ||
        !['default', ''].includes((req && req.sort) || 'default')
      ) {
        throw Jmlis.error('CONFIG', '分页参数无效');
      }
      let contextPost = '';
      if (req && req.context && req.context.url) {
        const u = Jmlis.url.parse(String(req.context.url));
        if (!u || u.protocol !== 'https:' || u.hostname !== 'fansly.com' || u.username || u.password || u.port) {
          throw Jmlis.error('CONFIG', '视频编号无效');
        }
        const m = /^\/post\/([0-9]{15,21})\/?$/.exec(u.pathname);
        if (m) {
          contextPost = m[1];
        } else if (!/^\/media\/([0-9]{15,21})\/?$/.test(u.pathname)) {
          throw Jmlis.error('CONFIG', '视频编号无效');
        }
      }
      const cached = mediaCache.get(mediaId);
      let postId = contextPost;
      const age = cached ? Date.now() - cached.fetchedAt : -1;
      const verified = Boolean(postId && cached && cached.id === mediaId && cached.postId === postId && age >= 0 && age < MEDIA_CACHE_TTL);
      if (!verified) {
        const locations = await apiRequest(this, '/mediaoffers/mediaoffers', {
          locationType: 1001,
          mediaOfferId: mediaId,
        });
        if (!locations || !Array.isArray(locations.data)) {
          throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
        }
        const location = locations.data.find(
          (row) =>
            row &&
            String(row.mediaOfferId) === mediaId &&
            row.locationType === 1001 &&
            ID_RE.test(String(row.correlationId || '')) &&
            (!contextPost || String(row.correlationId) === contextPost),
        );
        if (!location) throw Jmlis.error('NOT_FOUND', '视频不存在或已被删除');
        postId = String(location.correlationId);
      }
      const parentId = String((req && req.parentId) || '');
      let targetId = postId;
      if (parentId) {
        const parts = parentId.split('/');
        if (parts.length !== 2 || parts[0] !== postId) {
          throw Jmlis.error('CONFIG', '视频编号无效');
        }
        targetId = validId(parts[1]);
        const parent = await apiRequest(this, '/post', { ids: targetId });
        if (!parent || !Array.isArray(parent.posts)) {
          throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
        }
        if (!parent.posts.some((row) => row && String(row.id) === targetId && String(row.inReplyToRoot) === postId)) {
          throw Jmlis.error('NOT_FOUND', '视频不存在或已被删除');
        }
      }
      if (page > 1) return { items: [], page, hasNext: false };
      const data = await apiRequest(this, `/post/${targetId}/replies`);
      if (!data || !Array.isArray(data.posts) || !Array.isArray(data.accounts)) {
        throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
      }
      const accounts = new Map(data.accounts.map((row) => [String(row.id), row]));
      const accountMedia = Array.isArray(data.accountMedia) ? data.accountMedia : [];
      const seen = new Set();
      const items = [];
      for (const row of data.posts) {
        if (
          !row ||
          String(row.inReplyTo) !== targetId ||
          String(row.inReplyToRoot) !== postId ||
          String(row.id) === postId ||
          seen.has(String(row.id))
        ) {
          continue;
        }
        const id = validId(row.id);
        const user = accounts.get(String(row.accountId)) || {};
        if (typeof row.content !== 'string' || !Array.isArray(row.attachments)) {
          throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
        }
        seen.add(id);
        const lines = [];
        const trimmed = row.content.replace(/\r\n?/g, '\n').trim();
        if (trimmed) lines.push(trimmed);
        for (const attachment of row.attachments) {
          const media = accountMedia.find(
            (item) => item && item.id === attachment.contentId && item.access === true && !item.deleted,
          );
          if (
            !attachment ||
            attachment.contentType !== 2001 ||
            !media ||
            !media.media ||
            media.media.type !== 1 ||
            !/^image\//.test(String(media.media.mimetype || ''))
          ) {
            continue;
          }
          const rawImg = (media.media.locations && media.media.locations[0] && media.media.locations[0].location) || media.media.location;
          const imgUrl = cleanUrl(rawImg);
          if (imgUrl) lines.push(imgUrl);
        }
        if (row.attachments.length && !lines.length) {
          lines.push(`${BASE}/post/${id}`);
        }
        const body = lines.join('\n').trim();
        if (!body) continue;
        const replyCount = Math.max(0, Number(row.replyCount) || 0);
        const timestamp = Number(row.createdAt) * 1000;
        const avatarRaw = (user.avatar && user.avatar.locations && user.avatar.locations[0] && user.avatar.locations[0].location) || (user.avatar && user.avatar.location);
        const avatar = cleanUrl(avatarRaw);
        const authorName = typeof user.displayName === 'string' && user.displayName
          ? user.displayName
          : (typeof user.username === 'string' ? user.username : '');
        const entry = {
          id: `${postId}/${id}`,
          author: {
            name: authorName,
            avatar,
          },
          body,
          date: Number.isFinite(timestamp) && timestamp > 0 && timestamp < 8640000000000000
            ? new Date(timestamp).toISOString()
            : '',
          likes: Math.max(0, Number(row.likeCount) || 0),
          replyCount,
          repliesAvailable: replyCount > 0,
          replies: [],
        };
        if (parentId) entry.parentId = parentId;
        items.push(entry);
      }
      return { items, page, hasNext: false, total: items.length };
    },

    async login(values = {}) {
      let session = null;
      try {
        session = JSON.parse(String((values && values.session_active_session) || ''));
      } catch (_) {}
      const token = session && typeof session.token === 'string' ? session.token.trim() : '';
      const sessionId = session && typeof session.id === 'string' ? session.id : '';
      if (!token || token.length > 4096 || !ID_RE.test(sessionId)) {
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Fansly 后查看此内容');
      }
      const prevToken = await this.store.get(STORE_TOKEN);
      const prevSessionId = await this.store.get(STORE_SESSION_ID);
      const prevClientId = await this.store.get(STORE_CLIENT_ID);
      const prevLoggedIn = (await this.store.get(STORE_LOGGED_IN)) === true;
      await this.store.set(STORE_TOKEN, token);
      await this.store.set(STORE_SESSION_ID, sessionId);
      const clientId = String((values && values.device_device_id) || '').trim();
      await this.store.set(STORE_CLIENT_ID, ID_RE.test(clientId) ? clientId : null);
      try {
        const status = await verifySession(this);
        if (!status.loggedIn) throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Fansly 后查看此内容');
        mediaCache.clear();
        return { username: status.username };
      } catch (err) {
        await this.store.set(STORE_TOKEN, prevToken || null);
        await this.store.set(STORE_SESSION_ID, prevSessionId || null);
        await this.store.set(STORE_CLIENT_ID, prevClientId || null);
        await this.store.set(STORE_LOGGED_IN, prevLoggedIn);
        throw err;
      }
    },

    async checkAccount() {
      let token = await readAuthKey(this, STORE_TOKEN, LEGACY_STORE_TOKEN);
      if (typeof token !== 'string' || !token) {
        // Fallback: check cookie header if host stored session_active_session as a cookie
        try {
          const cookieHeader = await this.cookies.get(`${BASE}/`);
          const session = parseCookieSession(cookieHeader);
          if (session && typeof session.token === 'string' && session.token.trim() && ID_RE.test(String(session.id || ''))) {
            token = session.token.trim();
            await this.store.set(STORE_TOKEN, token);
            await this.store.set(STORE_SESSION_ID, String(session.id));
          }
        } catch (_) {}
      }
      return verifySession(this);
    },

    async logout() {
      try {
        await this.cookies.clear();
      } catch (_) {}
      await this.store.set(STORE_TOKEN, null);
      await this.store.set(STORE_SESSION_ID, null);
      await this.store.set(STORE_CLIENT_ID, null);
      await this.store.remove(LEGACY_STORE_TOKEN);
      await this.store.remove(LEGACY_STORE_SESSION_ID);
      await this.store.remove(LEGACY_STORE_CLIENT_ID);
      await this.store.set(STORE_LOGGED_IN, false);
      mediaCache.clear();
      return { ok: true };
    },
  });
})();
