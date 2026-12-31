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
      const token = await ctx.store.get(STORE_TOKEN);
      const clientId = String((await ctx.store.get(STORE_CLIENT_ID)) || '');
      const sessionId = String((await ctx.store.get(STORE_SESSION_ID)) || '');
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

  function buildWork(suggestion, data, loggedIn) {
    const offer = String((suggestion && suggestion.mediaOfferId) || '');
    const accountMedia = Array.isArray(data && data.accountMedia) ? data.accountMedia : [];
    const posts = Array.isArray(data && data.posts) ? data.posts : [];
    const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
    const media = accountMedia.find((x) => x && String(x.id) === offer);
    const postId = String((suggestion && suggestion.correlationId) || '');
    const post = posts.find((x) => x && String(x.id) === postId);
    if (
      !media ||
      !media.media ||
      Number(media.media.type) !== 2 ||
      !/^video\//i.test(String(media.media.mimetype || '')) ||
      !ID_RE.test(offer)
    ) {
      return null;
    }
    const raw = media.media;
    const sensitive = (Number(raw.flags) & 128) !== 0;
    const variants = Array.isArray(raw.variants) ? raw.variants : [];
    const rawLoc = (raw.locations && raw.locations[0] && raw.locations[0].location) || raw.location;
    const location = cleanUrl(rawLoc || '');
    const paid = media.access !== true;
    const access =
      !paid &&
      media.deleted !== true &&
      (!sensitive || loggedIn) &&
      Boolean(location) &&
      /^video\/(?:mp4|quicktime)$/i.test(String(raw.mimetype || ''));
    const needsLogin = !paid && !loggedIn && !access;
    const preview =
      variants.find((v) => v && v.type === 3) ||
      variants.find((v) => v && v.type === 1) ||
      variants.find((v) => v && v.type === 4);
    const previewLoc = preview && preview.locations && preview.locations[0] && preview.locations[0].location;
    const cover = cleanUrl(previewLoc || '');
    const account = accounts.find((x) => x && String(x.id) === String(media.accountId));
    const accountName = String((account && (account.displayName || account.username)) || '');
    const title = String((post && post.content) || accountName || 'Fansly 视频')
      .trim()
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, '') || 'Fansly 视频';
    const tagNames = (Array.isArray(suggestion && suggestion.postTags) ? suggestion.postTags : [])
      .map((x) => x && x.tag)
      .filter((x) => typeof x === 'string' && x.trim() && x.length < 80)
      .map((x) => x.trim());
    const entry = {
      id: offer,
      accountId: String(media.accountId || ''),
      access,
      paid,
      needsLogin,
      sensitive,
      fetchedAt: Date.now(),
      media: {
        id: String(raw.id || ''),
        type: Number(raw.type),
        mimetype: String(raw.mimetype || ''),
        location,
      },
    };
    const work = {
      id: offer,
      title,
      description: String((post && post.content) || '').trim(),
      subtitle: accountName,
      authors: accountName ? [accountName] : [],
      cover,
      coverAspect: 9 / 16,
      url: postId ? `${BASE}/post/${postId}` : `${BASE}/media/${offer}`,
      locked: !access,
      loginRequired: needsLogin,
      tags: tagNames.length
        ? [{ namespace: 'tag', label: '标签', tags: tagNames.map((name) => ({ name, keyword: name })) }]
        : [],
      mediaKind: 'video',
      chapters: null,
      singleChapterId: offer,
    };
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
      .filter((x) => x && (x.entry.access || x.entry.needsLogin));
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
    const rows = await apiRequest(ctx, '/account/media', { ids: mediaId });
    if (!Array.isArray(rows)) throw Jmlis.error('PARSE', 'Fansly 返回的数据无效');
    const media = rows.find((row) => row && String(row.id) === mediaId);
    const loggedIn = (await ctx.store.get(STORE_LOGGED_IN)) === true;
    const result = buildWork(
      { mediaOfferId: mediaId },
      { accountMedia: media ? [media] : [] },
      loggedIn,
    );
    if (!result) throw Jmlis.error('NOT_FOUND', '视频不存在或已被删除');
    result.entry.preview = {
      ...result.work,
      ...(previous && previous.preview ? previous.preview : {}),
      cover: result.work.cover || (previous && previous.preview && previous.preview.cover) || '',
      locked: !result.entry.access,
      loginRequired: result.entry.needsLogin,
    };
    if (!previous) result.entry.preview.url = `${BASE}/media/${mediaId}`;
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
    const token = await ctx.store.get(STORE_TOKEN);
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
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'en',
    color: '#00AFF0',
    description: '匿名可看公开短视频；敏感内容需登录，支持标签搜索、联想、评论与 MP4 播放',
    homepage: `${BASE}/explore/foryou`,
    domains: ['fansly.com'],
    network: { mode: 'native', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    account: {
      type: 'cookies',
      title: '登录 Fansly',
      hint: '在 Fansly 网页完成登录后返回应用；敏感内容仍由 Fansly 权限控制。',
      required: false,
      loginUrl: `${BASE}/`,
      cookieUrl: `${BASE}/`,
      requiredCookies: ['session_active_session'],
      loginDomains: ['twitter.com', 'x.com', 'accounts.google.com', 'id.twitch.tv', 'www.twitch.tv'],
      localStorageKeys: ['session_active_session', 'device_device_id'],
    },
    idPattern: '^[0-9]{15,21}$',
    linkPatterns: [
      'fansly\\.com/media/([0-9]{15,21})(?:[/?#]|$)',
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
        keywordDependent: true,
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
      const rows = await searchTags(this, req.keyword);
      return [{ value: '', label: '默认' }, ...rows.map((x) => ({ value: x.tag, label: x.label }))];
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

    async videos(id) {
      const mediaId = validId(id);
      const entry = await loadMedia(this, mediaId);
      if (!entry.access) {
        if (entry.paid) {
          throw Jmlis.error('UNSUPPORTED', '此视频需要在 Fansly 订阅或购买后才能观看');
        }
        if ((await this.store.get(STORE_LOGGED_IN)) !== true) {
          throw Jmlis.error('LOGIN_REQUIRED', '请先登录 Fansly 后查看此内容');
        }
        throw Jmlis.error('UNSUPPORTED', '此视频暂无可用播放地址');
      }
      const mp4 = entry.media && entry.media.location;
      if (!mp4) throw Jmlis.error('UNSUPPORTED', '此视频暂无可用播放地址');
      return [
        {
          url: mp4,
          format: 'mp4',
          label: 'MP4',
          preferred: true,
          headers: { Referer: `${BASE}/` },
        },
      ];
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
        await this.cookies.clear(`${BASE}/`);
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
