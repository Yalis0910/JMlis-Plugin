(() => {
  'use strict';

  const HOME = 'https://x.com';
  const FAIL = '站点接口已变化，请稍后重试';
  const BOOTSTRAP_TTL_MS = 15 * 60 * 1000;
  const AUTH_PREFIX = 'Bearer ';
  const WRITE_OPS = new Set([
    'FavoriteTweet',
    'UnfavoriteTweet',
    'CreateBookmark',
    'DeleteBookmark',
  ]);
  const VALID_MEDIA_TYPES = new Set(['all', 'image', 'video', 'text', 'mediaOnly']);

  const MEDIA_FILTER = {
    key: 'mediaType',
    label: '媒体类型',
    default: 'all',
    options: [
      { value: 'all', label: '全部' },
      { value: 'image', label: '图片' },
      { value: 'video', label: '视频' },
      { value: 'text', label: '纯文本' },
      { value: 'mediaOnly', label: '仅有媒体' },
    ],
  };

  let bootstrap = null;

  function parseJsonSafe(raw) {
    try {
      return JSON.parse(String(raw || ''));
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

  function safeHttpUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const u = Jmlis.url.parse(s, HOME);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return '';
    if (u.username || u.password) return '';
    return u.href;
  }

  function walk(v, predicate) {
    const out = [];
    if (v && typeof v === 'object') {
      if (predicate(v)) out.push(v);
      const vals = Object.values(v);
      for (let i = 0; i < vals.length; i++) {
        const sub = walk(vals[i], predicate);
        for (let j = 0; j < sub.length; j++) out.push(sub[j]);
      }
    }
    return out;
  }

  function initialState(html) {
    const marker = /(?:window\.)?__INITIAL_STATE__\s*=\s*/.exec(html);
    if (!marker) throw Jmlis.error('PARSE', FAIL);
    const start = marker.index + marker[0].length;
    let depth = 0;
    let quote = false;
    let escape = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (quote) {
        if (escape) escape = false;
        else if (c === '\\') escape = true;
        else if (c === '"') quote = false;
      } else {
        if (c === '"') quote = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
          return parseJsonSafe(html.slice(start, i + 1));
        }
      }
    }
    throw Jmlis.error('PARSE', FAIL);
  }

  function registerOperations(state, text) {
    const registry = /\bid\s*:\s*[\x60"']([\w-]{4,128})[\x60"']\s*,\s*metadata\s*:\s*\{[^{}]{0,256}\}\s*,\s*name\s*:\s*[\x60"'](\w+)[\x60"']\s*,\s*operationKind\s*:\s*[\x60"'](query|mutation)[\x60"']/g;
    for (const match of text.matchAll(registry)) {
      const id = match[1];
      const name = match[2];
      const kind = match[3];
      const tail = text.slice(match.index + match[0].length, match.index + match[0].length + 4096);
      const providers = /^\s*,\s*text\s*:\s*null\s*,\s*providedVariables\s*:\s*\{([^{}]+)\}/.exec(tail);
      const flags = providers ? (providers[1].match(/__relay_internal__pv__\w+(?=\s*:)/g) || []) : [];
      state.operations.set(name, { id, kind, flags });
    }
  }

  function clientAssets(entry, url) {
    const paths = new Set();
    function add(relPath) {
      if (/^(?:\.\/)?(?:assets\/)?[\w.-]+\.js$/.test(String(relPath || ''))) {
        const resolved = Jmlis.url.resolve(url, relPath);
        if (resolved) paths.add(resolved);
      }
    }
    const manifest = /\.f\s*=\s*(\[[^\]]+\])/.exec(entry);
    const home = /preloadSavedHomeTabFirstPage[\s\S]{0,512}?__vite__mapDeps\(\[([\d,\s]+)\]/.exec(entry);
    if (manifest && home) {
      let assets = [];
      try { assets = JSON.parse(manifest[1]); } catch (_) { assets = []; }
      for (const idx of home[1].split(',')) add(assets[Number(idx)]);
    }
    for (const m of entry.matchAll(/\bfrom\s*["'\x60]([^"'\x60]+\.js)["'\x60]/g)) add(m[1]);
    for (const m of entry.matchAll(/["'\x60]((?:\.\/)?(?:assets\/)?[\w.-]+\.js)["'\x60]/g)) {
      add(m[1]);
      if (paths.size >= 256) break;
    }
    return [...paths];
  }

  function webClient(html) {
    const text = String(html || '').replace(/\\(["/])/g, '$1');
    const entry = /\/\/abs\.twimg\.com\/x-web\/(?:[\w-]+\/)*entry-client-([\w-]+)\.js\b/.exec(text);
    if (!entry) return null;
    if (entry[1].startsWith('logged-out-')) {
      throw Jmlis.error('LOGIN_REQUIRED', '登录信息无效，请重新登录');
    }
    // Extract the public web client token dynamically from the loaded HTML/bundle.
    const client = /\b(AAAAAAAA[A-Za-z0-9%_-]{50,180})\b/.exec(text);
    if (!client) throw Jmlis.error('PARSE', FAIL);
    const state = {
      time: Date.now(),
      entry: 'https:' + entry[0],
      operations: new Map(),
      assets: null,
      loading: null,
      webToken: decodeURIComponent(client[1]),
      screenName: (/"screen_name"\s*:\s*"([A-Za-z0-9_]{1,15})"/.exec(text) || [])[1] || '',
    };
    registerOperations(state, text);
    const early = /\/graphql\/([\w-]+)\/earlyActiveUserRequestQuery\b/.exec(text);
    const inline = /"(?:id|queryId)"\s*:\s*"([\w-]+)"[^{}]{0,120}"(?:name|operationName)"\s*:\s*"earlyActiveUserRequestQuery"/.exec(text);
    const match = early || inline;
    if (match) {
      state.operations.set('earlyActiveUserRequestQuery', { id: match[1], kind: 'query', flags: [] });
    }
    return state;
  }

  async function resolveOperation(ctx, state, name) {
    if (state.operations.has(name)) return state.operations.get(name);
    if (state.loading) await state.loading;
    if (state.operations.has(name)) return state.operations.get(name);
    state.loading = (async () => {
      if (!state.assets) {
        const entry = await ctx.http.text(state.entry);
        registerOperations(state, entry);
        state.assets = clientAssets(entry, state.entry);
      }
      let budget = 15;
      while (!state.operations.has(name) && state.assets.length && budget > 0) {
        const batch = state.assets.slice(0, 3);
        const scripts = await Promise.allSettled(batch.map((url) => ctx.http.text(url)));
        for (const script of scripts) {
          if (script.status === 'fulfilled' && script.value.length <= 4 * 1024 * 1024) {
            registerOperations(state, script.value);
          }
        }
        if (scripts.every((s) => s.status === 'rejected')) throw scripts[0].reason;
        state.assets.splice(0, batch.length);
        budget -= batch.length;
      }
    })();
    try {
      await state.loading;
    } finally {
      state.loading = null;
    }
    const op = state.operations.get(name);
    if (!op) throw Jmlis.error('PARSE', FAIL);
    return op;
  }

  async function prepare(ctx, refresh) {
    if (!refresh && bootstrap && Date.now() - bootstrap.time < BOOTSTRAP_TTL_MS) {
      return bootstrap;
    }
    const r = await ctx.http.get(HOME + '/home');
    if (r.status === 429) throw Jmlis.error('BLOCKED', '请求过于频繁，请稍后重试');
    if (r.status < 200 || r.status >= 300) {
      throw Jmlis.error('LOGIN_REQUIRED', '登录信息无效，请重新登录');
    }
    const client = webClient(r.body);
    if (client) {
      if (bootstrap && bootstrap.entry === client.entry && Date.now() - bootstrap.time < BOOTSTRAP_TTL_MS) {
        for (const [k, op] of bootstrap.operations) {
          if (!client.operations.has(k)) client.operations.set(k, op);
        }
        client.assets = bootstrap.assets ? bootstrap.assets.slice() : null;
        client.time = bootstrap.time;
      }
      bootstrap = client;
      return client;
    }

    const doc = await Jmlis.html.parse(r.body);
    const scripts = doc
      .select('script[src]')
      .map((n) => n.attr('src'))
      .filter((s) => {
        const u = Jmlis.url.parse(s);
        return Boolean(u && u.protocol === 'https:' && u.hostname === 'abs.twimg.com' && u.pathname.includes('/main.'));
      });
    if (scripts.length !== 1) {
      throw Jmlis.error('LOGIN_REQUIRED', '登录信息无效，请重新登录');
    }
    const js = await ctx.http.text(scripts[0], { headers: { Cookie: '' } });
    const tokenMatch = /["'](AAAAAAAA[A-Za-z0-9%_-]{50,})["']/.exec(js);
    if (!tokenMatch) throw Jmlis.error('PARSE', FAIL);
    const state = initialState(r.body);
    const features = {};
    for (const d of walk(state.featureSwitch || {}, () => true)) {
      for (const [k, v] of Object.entries(d)) {
        if (typeof v === 'boolean') features[k] = v;
        else if (v && typeof v.value === 'boolean') features[k] = v.value;
      }
    }
    const chunks = [];
    let runtime = '';
    for (const sm of String(r.body || '').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (sm[1] && sm[1].includes('.u=')) {
        runtime = sm[1];
        break;
      }
    }
    const names = {};
    const hashes = {};
    for (const m of runtime.matchAll(/(?:\{|,)(\d+):"([A-Za-z0-9_.~-]+)"/g)) {
      if (/bundle\.(?:HomeTimeline|Tweet|Bookmark|UserProfile|UserFollowLists|Search|Communities)/.test(m[2])) {
        names[m[1]] = m[2];
      } else if (/^[a-f0-9]{8,64}$/.test(m[2])) {
        hashes[m[1]] = m[2];
      }
    }
    const suffixMatch = /\}\)\[[a-zA-Z]\]\+"([a-z]*\.js)"/.exec(runtime);
    const suffix = suffixMatch ? suffixMatch[1] : '';
    const baseDir = Jmlis.url.resolve(scripts[0], '.');
    if (suffix && baseDir) {
      const sorted = Object.entries(names).sort(
        (a, b) => (a[1] === 'bundle.HomeTimeline' ? -1 : 1) - (b[1] === 'bundle.HomeTimeline' ? -1 : 1)
      );
      for (const [id, name] of sorted) {
        if (hashes[id]) {
          const chunkUrl = Jmlis.url.resolve(baseDir, name + '.' + hashes[id] + suffix);
          if (chunkUrl) chunks.push(chunkUrl);
        }
      }
    }
    bootstrap = {
      time: Date.now(),
      js,
      webToken: decodeURIComponent(tokenMatch[1]),
      features,
      chunks,
      chunkLoad: null,
    };
    return bootstrap;
  }

  async function api(ctx, name, variables) {
    const cookies = await readCookies(ctx);
    if (!cookies.auth_token || !cookies.ct0) {
      throw Jmlis.error('LOGIN_REQUIRED', '请先登录 X 后使用推荐和搜索');
    }
    const b = await prepare(ctx, name === 'Viewer');
    let opName = name;
    let vars = Object.assign({}, variables || {});
    let url;
    let payload;
    let write;

    if (b.entry) {
      if (opName === 'Viewer') {
        opName = b.operations.has('earlyActiveUserRequestQuery')
          ? 'earlyActiveUserRequestQuery'
          : 'viewerQuery';
        vars = {};
      }
      if (opName === 'HomeTimeline' || opName === 'HomeLatestTimeline') {
        vars = {
          count: vars.count,
          requestContext: vars.cursor ? 'navigate' : 'launch',
          seenTweetIds: [],
          topicIds: [],
          tag: null,
        };
        if (variables && variables.cursor) vars.cursor = variables.cursor;
      }
      if (opName === 'UserByScreenName') {
        vars = { screenName: vars.screen_name, withIdentity: false };
      }
      const operation = await resolveOperation(ctx, b, opName);
      for (const flag of operation.flags || []) {
        vars[flag] = flag.endsWith('viewerisloggedinrelayprovider');
      }
      url = 'https://api.x.com/graphql/' + operation.id + '/' + opName;
      write = operation.kind === 'mutation';
      if (write !== WRITE_OPS.has(opName)) {
        throw Jmlis.error('PARSE', FAIL);
      }
      payload = write ? { queryId: operation.id, variables: vars } : { variables: vars };
    } else {
      const pattern = new RegExp(
        'queryId:"([A-Za-z0-9_-]+)",operationName:"' + opName + '".{0,200}?featureSwitches:(\\[[^\\]]*\\])(?:,fieldToggles:(\\[[^\\]]*\\]))?'
      );
      let m = pattern.exec(b.js);
      if (!m && (b.chunks.length || b.chunkLoad)) {
        if (!b.chunkLoad) {
          b.chunkLoad = (async () => {
            try {
              for (const chunkUrl of b.chunks) {
                const chunk = await ctx.http.text(chunkUrl, { headers: { Cookie: '', Authorization: '' } });
                if (chunk.length > 4 * 1024 * 1024) throw Jmlis.error('PARSE', FAIL);
                b.js += '\n' + chunk;
              }
              b.chunks = [];
            } catch (e) {
              bootstrap = null;
              throw e;
            }
          })();
        }
        await b.chunkLoad;
        m = pattern.exec(b.js);
      }
      if (!m) throw Jmlis.error('PARSE', FAIL);
      const featureList = parseJsonSafe(m[2]);
      const toggleList = m[3] ? parseJsonSafe(m[3]) : [];
      payload = {
        variables: vars,
        features: Object.fromEntries(featureList.map((k) => [k, b.features[k] === true])),
        fieldToggles: Object.fromEntries(toggleList.map((k) => [k, false])),
      };
      url = HOME + '/i/api/graphql/' + m[1] + '/' + opName;
      write = WRITE_OPS.has(opName);
    }

    const headers = {
      Authorization: AUTH_PREFIX + b.webToken,
      'X-CSRF-Token': cookies.ct0,
      'X-Twitter-Auth-Type': 'OAuth2Session',
      'X-Twitter-Active-User': 'yes',
      Referer: HOME + '/',
    };
    let res;
    if (write) {
      res = await ctx.http.post(url, {
        headers: Object.assign({}, headers, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
    } else {
      const params = {};
      for (const [k, v] of Object.entries(payload)) {
        params[k] = JSON.stringify(v);
      }
      res = await ctx.http.get(url, { params, headers });
    }

    if (res.status === 404) {
      bootstrap = null;
      throw Jmlis.error('PARSE', FAIL);
    }
    if (res.status === 429) {
      throw Jmlis.error('BLOCKED', '请求过于频繁，请稍后重试');
    }
    if (res.status === 401) {
      try { await ctx.store.remove('account'); } catch (_) {}
      bootstrap = null;
      throw Jmlis.error('LOGIN_REQUIRED', '登录信息无效，请重新登录');
    }
    const data = parseJsonSafe(res.body);
    const errors = Array.isArray(data && data.errors) ? data.errors : [];
    if (errors.some((e) => [32, 89, 239].includes(e && e.code))) {
      try { await ctx.store.remove('account'); } catch (_) {}
      bootstrap = null;
      throw Jmlis.error('LOGIN_REQUIRED', '登录信息无效，请重新登录');
    }
    if (errors.some((e) => e && e.code === 88)) {
      throw Jmlis.error('BLOCKED', '请求过于频繁，请稍后重试');
    }
    if (res.status < 200 || res.status >= 300 || !data || !data.data || errors.length) {
      throw Jmlis.error('BLOCKED', '访问受限，请在原站检查权限或手动关注、加入');
    }
    if (b.entry && opName === 'UserByScreenName' && data.data.user_result_by_screen_name) {
      return Object.assign({}, data.data, { user: data.data.user_result_by_screen_name });
    }
    return data.data;
  }

  async function currentUser(ctx) {
    const data = await api(ctx, 'Viewer', {
      withCommunitiesMemberships: true,
      withSubscribedTab: true,
      withCommunitiesMetadata: true,
    });
    const viewer = data.viewer || data.viewer_v2;
    const active = (viewer && viewer.user_results && viewer.user_results.result)
      || (viewer && viewer.user)
      || data.activeUser
      || (data.user && data.user.result);
    if (active && active.rest_id) return active;
    if (bootstrap && bootstrap.entry && bootstrap.screenName && viewer) {
      const profile = await api(ctx, 'UserByScreenName', { screen_name: bootstrap.screenName });
      if (profile.user && profile.user.result && profile.user.result.rest_id) {
        return profile.user.result;
      }
    } else if (!bootstrap || !bootstrap.entry) {
      const user = walk(data, (x) => x.__typename === 'User' && x.rest_id)[0];
      if (user) return user;
    }
    throw Jmlis.error('LOGIN_REQUIRED', '登录信息无效，请重新登录');
  }

  async function accountStatus(ctx) {
    const cookies = await readCookies(ctx);
    if (!cookies.auth_token || !cookies.ct0) {
      bootstrap = null;
      try { await ctx.store.remove('account'); } catch (_) {}
      return { loggedIn: false };
    }
    const user = await currentUser(ctx);
    const name = (user.core && user.core.screen_name)
      || (user.legacy && user.legacy.screen_name)
      || user.screen_name
      || 'X';
    try { await ctx.store.set('account', { name }); } catch (_) {}
    return { loggedIn: true, username: name };
  }

  function isoDate(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }

  function rawTweetId(value) {
    let s = String(value || '').trim();
    if (s.startsWith('comic:')) s = s.slice('comic:'.length);
    else if (s.startsWith('video:')) s = s.slice('video:'.length);
    if (!/^[1-9]\d{0,24}$/.test(s)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return s;
  }

  function origPhotoUrl(rawUrl) {
    const u = Jmlis.url.parse(String(rawUrl || '').trim());
    if (!u) return String(rawUrl || '');
    if (u.searchParams) {
      u.searchParams.set('name', 'orig');
      return u.href;
    }
    const sep = u.href.includes('?') ? '&' : '?';
    return /[?&]name=/.test(u.href)
      ? u.href.replace(/([?&]name=)[^&]*/, '$1orig')
      : `${u.href}${sep}name=orig`;
  }

  function expandEntitiesUrls(text, urls) {
    let out = String(text || '');
    for (const link of Array.isArray(urls) ? urls : []) {
      const target = safeHttpUrl(link && link.expanded_url);
      if (target && link && typeof link.url === 'string' && link.url) {
        out = out.split(link.url).join(target);
      }
    }
    return out;
  }

  function extractTweetMedia(t, startVideoIdx) {
    const attachments = (t && t.legacy && t.legacy.extended_entities && Array.isArray(t.legacy.extended_entities.media))
      ? t.legacy.extended_entities.media
      : [];
    const media = [];
    let videoCounter = startVideoIdx || 0;
    for (const m of attachments) {
      if (!m) continue;
      const origW = Number(m.original_info && m.original_info.width);
      const origH = Number(m.original_info && m.original_info.height);
      const photoAspect = Number.isFinite(origW) && origW > 0 && Number.isFinite(origH) && origH > 0
        ? Math.max(0.21, Math.min(4.99, origW / origH))
        : undefined;
      if (m.type === 'photo' && m.media_url_https) {
        media.push({
          id: String(m.id_str || m.id || m.media_key || media.length),
          type: 'image',
          url: origPhotoUrl(m.media_url_https),
          preview: m.media_url_https,
          aspect: photoAspect,
        });
        continue;
      }
      const ar = m.video_info && Array.isArray(m.video_info.aspect_ratio) ? m.video_info.aspect_ratio : null;
      const videoAspect = (ar && ar.length >= 2 && Number(ar[0]) > 0 && Number(ar[1]) > 0)
        ? Math.max(0.21, Math.min(4.99, Number(ar[0]) / Number(ar[1])))
        : (photoAspect || (16 / 9));
      const durMs = Number(m.video_info && m.video_info.duration_millis);
      const durSec = Number.isFinite(durMs) && durMs > 0 ? Math.round(durMs / 1000) : 0;
      const durLabel = durSec > 0
        ? `${Math.floor(durSec / 60)}:${String(durSec % 60).padStart(2, '0')}`
        : undefined;
      const variants = (m.video_info && Array.isArray(m.video_info.variants))
        ? m.video_info.variants
        : [];
      const mp4s = variants
        .filter((v) => v && v.content_type === 'video/mp4' && v.url)
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const hls = variants.find((v) => v && v.content_type === 'application/x-mpegURL' && v.url);
      if (mp4s.length || hls) {
        const allVariants = mp4s.map((v) => ({
          url: v.url,
          format: 'mp4',
          quality: v.bitrate ? Math.round(v.bitrate / 1000) + 'k' : '0',
          bitrate: v.bitrate || 0,
        }));
        if (hls) {
          allVariants.push({
            url: hls.url,
            format: 'hls',
            quality: 'hls',
            bitrate: 0,
          });
        }
        const primary = allVariants[0];
        media.push({
          id: String(m.id_str || m.id || m.media_key || media.length),
          type: 'video',
          url: primary.url,
          format: primary.format,
          preview: m.media_url_https || '',
          aspect: videoAspect,
          duration: durLabel,
          chapterId: 'v:' + (videoCounter++),
          variants: allVariants,
        });
      }
    }
    return { media, nextVideoIdx: videoCounter };
  }

  function tweetPost(tweet, userId) {
    let t = (tweet && tweet.tweet) || tweet;
    if (!t || !t.rest_id || !t.legacy) return null;
    if (t.legacy.retweeted_status_result) {
      if (userId) return null;
      const original = t.legacy.retweeted_status_result.result;
      t = (original && original.tweet) || original;
      if (!t || !t.rest_id || !t.legacy) return null;
    }
    const author = t.core && t.core.user_results && t.core.user_results.result;
    if (userId && ((author && author.rest_id) !== userId || t.legacy.retweeted_status_result)) {
      return null;
    }
    const extracted = extractTweetMedia(t, 0);
    const media = extracted.media;
    let videoCounter = extracted.nextVideoIdx;
    const handle = (author && author.core && author.core.screen_name)
      || (author && author.legacy && author.legacy.screen_name)
      || '';
    const name = (author && author.core && author.core.name)
      || (author && author.legacy && author.legacy.name)
      || '';
    const avatar = safeHttpUrl(
      (author && author.avatar && author.avatar.image_url)
      || (author && author.legacy && author.legacy.profile_image_url_https)
      || ''
    );
    const note = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;
    const hashtags = (note && note.entity_set && note.entity_set.hashtags)
      || (t.legacy.entities && t.legacy.entities.hashtags);
    const tags = [];
    const seenTags = new Set();
    for (const h of Array.isArray(hashtags) ? hashtags : []) {
      const tag = h && typeof h.text === 'string' ? h.text.trim() : '';
      if (!tag || tag.length > 240 || seenTags.has(tag.toLowerCase())) continue;
      seenTags.add(tag.toLowerCase());
      tags.push(tag);
    }
    const mainUrls = (note && note.entity_set && note.entity_set.urls)
      || (t.legacy.entities && t.legacy.entities.urls)
      || [];
    let text = expandEntitiesUrls((note && note.text) || t.legacy.full_text || '', mainUrls);

    const quotedRaw = t.quoted_status_result && t.quoted_status_result.result;
    const quoted = (quotedRaw && quotedRaw.tweet) || quotedRaw;
    if (quoted && quoted.legacy) {
      const qAuthor = quoted.core && quoted.core.user_results && quoted.core.user_results.result;
      const qHandle = (qAuthor && qAuthor.core && qAuthor.core.screen_name)
        || (qAuthor && qAuthor.legacy && qAuthor.legacy.screen_name)
        || '';
      const qNote = quoted.note_tweet && quoted.note_tweet.note_tweet_results && quoted.note_tweet.note_tweet_results.result;
      const qUrls = (qNote && qNote.entity_set && qNote.entity_set.urls)
        || (quoted.legacy.entities && quoted.legacy.entities.urls)
        || [];
      const qText = expandEntitiesUrls((qNote && qNote.text) || quoted.legacy.full_text || '', qUrls).trim();
      if (qText) {
        const prefix = qHandle ? `@${qHandle}: ` : '';
        text = text ? `${text}\n\n> ${prefix}${qText}` : `> ${prefix}${qText}`;
      }
      const qMedia = extractTweetMedia(quoted, videoCounter);
      if (qMedia.media.length) {
        const seenIds = new Set(media.map((x) => x.id));
        for (const qm of qMedia.media) {
          if (!seenIds.has(qm.id)) {
            seenIds.add(qm.id);
            media.push(qm);
          }
        }
        videoCounter = qMedia.nextVideoIdx;
      }
    }

    const likes = Number.isSafeInteger(t.legacy.favorite_count) && t.legacy.favorite_count >= 0
      ? String(t.legacy.favorite_count)
      : '';
    const replyCount = Number.isSafeInteger(t.legacy.reply_count) && t.legacy.reply_count >= 0
      ? t.legacy.reply_count
      : undefined;
    const retweetCount = Number.isSafeInteger(t.legacy.retweet_count) && t.legacy.retweet_count >= 0
      ? t.legacy.retweet_count
      : undefined;
    const bookmarkCount = Number.isSafeInteger(t.legacy.bookmark_count) && t.legacy.bookmark_count >= 0
      ? t.legacy.bookmark_count
      : undefined;
    const viewsCount = Number(t.views && t.views.count);
    const community = (t.community_results && t.community_results.result && t.community_results.result.name)
      || (t.community && t.community.name)
      || '';
    const isSubscribed = (author && author.relationship_perspectives && typeof author.relationship_perspectives.following === 'boolean')
      ? author.relationship_perspectives.following
      : (author && author.legacy && typeof author.legacy.following === 'boolean'
        ? author.legacy.following
        : undefined);
    return {
      rawId: String(t.rest_id),
      title: name || (handle ? '@' + handle : String(t.rest_id)),
      uploader: handle,
      avatar,
      authors: handle ? [handle] : [],
      tags,
      text,
      date: isoDate(t.legacy.created_at),
      url: HOME + '/i/status/' + t.rest_id,
      media,
      likes,
      replyCount,
      retweetCount,
      bookmarkCount,
      views: Number.isFinite(viewsCount) && viewsCount > 0 ? Math.floor(viewsCount) : undefined,
      community: community || undefined,
      isSubscribed,
      liked: typeof t.legacy.favorited === 'boolean' ? t.legacy.favorited : undefined,
      bookmarked: typeof t.legacy.bookmarked === 'boolean' ? t.legacy.bookmarked : undefined,
    };
  }

  function timelinePosts(data, userId) {
    const entries = walk(data, (d) => d.entryId && d.content);
    const tweets = [];
    for (const e of entries) {
      if (/^promoted/.test(String(e.entryId || ''))) continue;
      const c = e.content;
      const direct = c.itemContent && c.itemContent.tweet_results && c.itemContent.tweet_results.result;
      if (direct) tweets.push(direct);
      if (Array.isArray(c.items)) {
        for (const item of c.items) {
          const nested = item && item.item && item.item.itemContent
            && item.item.itemContent.tweet_results && item.item.itemContent.tweet_results.result;
          if (nested) tweets.push(nested);
        }
      }
    }
    const map = new Map();
    for (const raw of tweets) {
      const post = tweetPost(raw, userId);
      if (post && !map.has(post.rawId)) map.set(post.rawId, post);
    }
    return [...map.values()];
  }

  async function fetchTweet(ctx, id) {
    const cleanId = rawTweetId(id);
    const data = await api(ctx, 'TweetResultByRestId', {
      tweetId: cleanId,
      withCommunity: true,
      includePromotedContent: false,
      withVoice: true,
    });
    const result = walk(data, (v) => v.rest_id === cleanId && v.legacy)[0];
    if (!result) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    return result;
  }

  async function homeTimeline(ctx, req) {
    const vars = {
      count: 20,
      includePromotedContent: false,
      latestControlAvailable: true,
      requestContext: 'launch',
      withCommunity: true,
    };
    if (req && req.cursor) vars.cursor = String(req.cursor);
    return api(ctx, 'HomeTimeline', vars);
  }

  async function homeLatestTimeline(ctx, req) {
    const vars = {
      count: 20,
      includePromotedContent: false,
      latestControlAvailable: true,
      requestContext: 'launch',
      withCommunity: true,
    };
    if (req && req.cursor) vars.cursor = String(req.cursor);
    try {
      return await api(ctx, 'HomeLatestTimeline', vars);
    } catch (err) {
      if (err && err.code === 'PARSE') {
        throw Jmlis.error('UNSUPPORTED', '当前网页版本暂不支持关注时间线，请稍后重试');
      }
      throw err;
    }
  }

  function toAttachmentList(list) {
    return (Array.isArray(list) ? list : []).map((m) => ({
      type: m.type === 'video' ? 'video' : 'image',
      url: m.type === 'image' ? m.url : undefined,
      preview: m.preview || (m.type === 'image' ? m.url : undefined),
      aspect: m.aspect,
      duration: m.duration,
      chapterId: m.chapterId,
    }));
  }

  function toWorkItem(post, filteredMedia) {
    const list = filteredMedia || post.media;
    const first = list[0];
    const mediaType = first && first.type === 'video' ? 'video' : 'comic';
    const id = mediaType + ':' + post.rawId;
    const images = list.filter((m) => m.type === 'image');
    const handle = post.uploader ? '@' + post.uploader : '';
    return {
      id,
      mediaType,
      detailLayout: 'post',
      title: post.title,
      subtitle: post.text,
      content: post.text,
      authors: post.authors,
      author: {
        name: post.title,
        handle: handle || undefined,
        avatar: post.avatar || undefined,
        search: handle ? { keyword: handle } : undefined,
      },
      community: post.community,
      cover: (first && first.preview) || '',
      coverAspect: (first && first.aspect) || (mediaType === 'video' ? 16 / 9 : 1),
      duration: (first && first.duration) || undefined,
      pages: images.length || undefined,
      uploaded: post.date ? post.date.slice(0, 10) : '',
      publishedAt: post.date || undefined,
      views: post.views,
      likes: post.likes || undefined,
      tags: post.tags,
      media: toAttachmentList(list),
      stats: {
        views: post.views,
        likes: post.likes || undefined,
        comments: post.replyCount,
        reposts: post.retweetCount,
        bookmarks: post.bookmarkCount,
      },
      isLiked: post.liked,
      isFavorited: post.bookmarked,
    };
  }

  function workPage(data, req, mediaType = 'all') {
    if (!VALID_MEDIA_TYPES.has(mediaType)) {
      throw Jmlis.error('CONFIG', '媒体类型无效');
    }
    const bottomNodes = walk(data, (x) => x.cursorType === 'Bottom' && x.value);
    const cursor = bottomNodes.length ? String(bottomNodes[bottomNodes.length - 1].value) : '';
    const items = [];
    for (const post of timelinePosts(data)) {
      const matched = post.media.filter(
        (m) => mediaType === 'all' || mediaType === 'mediaOnly' || m.type === mediaType
      );
      if (mediaType === 'text' && post.media.length) continue;
      if (mediaType === 'mediaOnly' && !post.media.length) continue;
      if ((mediaType === 'image' || mediaType === 'video') && !matched.length) continue;
      items.push(toWorkItem(post, matched));
    }
    return {
      items,
      page: Math.max(1, Number((req && req.page) || 1)),
      cursor,
      hasNext: Boolean(cursor && cursor !== (req && req.cursor)),
    };
  }

  async function anonymousProfileMedia(ctx, username, req) {
    const params = req && req.cursor ? { cursor: String(req.cursor) } : undefined;
    const r = await ctx.http.get('https://api.fxtwitter.com/2/profile/' + encodeURIComponent(username) + '/media', {
      params,
      headers: { Cookie: '', Authorization: '' },
    });
    if (r.status < 200 || r.status >= 300) {
      throw Jmlis.error('LOGIN_REQUIRED', '匿名访问受限，请登录后重试');
    }
    const d = parseJsonSafe(r.body);
    if (!d || d.code !== 200) {
      throw Jmlis.error('LOGIN_REQUIRED', '匿名访问受限，请登录后重试');
    }
    const items = [];
    for (const t of Array.isArray(d.results) ? d.results : []) {
      const photos = (t.media && Array.isArray(t.media.photos)) ? t.media.photos : [];
      const videos = (t.media && Array.isArray(t.media.videos)) ? t.media.videos : [];
      if (!photos.length && !videos.length) continue;
      const mediaType = videos.length ? 'video' : 'comic';
      const attachments = [];
      let vIdx = 0;
      for (const v of videos) {
        const vw = Number(v && v.width) || 0;
        const vh = Number(v && v.height) || 0;
        const aspect = vw > 0 && vh > 0 ? Math.max(0.21, Math.min(4.99, vw / vh)) : undefined;
        attachments.push({
          type: 'video',
          preview: (v && v.thumbnail_url) || undefined,
          aspect,
          chapterId: 'v:' + (vIdx++),
        });
      }
      for (const p of photos) {
        if (!p || !p.url) continue;
        const pw = Number(p.width) || 0;
        const ph = Number(p.height) || 0;
        const aspect = pw > 0 && ph > 0 ? Math.max(0.21, Math.min(4.99, pw / ph)) : undefined;
        attachments.push({
          type: 'image',
          url: p.url,
          preview: p.url,
          aspect,
        });
      }
      const first = attachments[0];
      const cover = (first && first.preview) || (first && first.url) || '';
      const authorName = (t.author && (t.author.name || t.author.screen_name)) || ('@' + username);
      const handle = (t.author && t.author.screen_name) || username;
      const avatar = safeHttpUrl((t.author && t.author.avatar_url) || '');
      const date = isoDate(t.created_at);
      const text = String(t.text || '');
      const views = Number.isFinite(Number(t.views)) && Number(t.views) > 0 ? Math.floor(Number(t.views)) : undefined;
      const likes = Number.isFinite(Number(t.likes)) && Number(t.likes) >= 0 ? Math.floor(Number(t.likes)) : undefined;
      const comments = Number.isFinite(Number(t.replies)) && Number(t.replies) >= 0 ? Math.floor(Number(t.replies)) : undefined;
      const reposts = Number.isFinite(Number(t.retweets)) && Number(t.retweets) >= 0 ? Math.floor(Number(t.retweets)) : undefined;
      const bookmarks = Number.isFinite(Number(t.bookmarks)) && Number(t.bookmarks) >= 0 ? Math.floor(Number(t.bookmarks)) : undefined;
      items.push({
        id: mediaType + ':' + String(t.id),
        mediaType,
        detailLayout: 'post',
        title: authorName,
        subtitle: text,
        content: text,
        authors: handle ? [handle] : [],
        author: {
          name: authorName,
          handle: handle ? '@' + handle : undefined,
          avatar: avatar || undefined,
          search: handle ? { keyword: '@' + handle } : undefined,
        },
        cover,
        coverAspect: (first && first.aspect) || (mediaType === 'video' ? 16 / 9 : 1),
        pages: photos.length || undefined,
        uploaded: date ? date.slice(0, 10) : '',
        publishedAt: date || undefined,
        media: attachments,
        stats: { views, likes, comments, reposts, bookmarks },
      });
    }
    const bottom = (d.cursor && d.cursor.bottom) ? String(d.cursor.bottom) : '';
    return {
      items,
      page: Math.max(1, Number((req && req.page) || 1)),
      cursor: bottom,
      hasNext: Boolean(bottom && bottom !== (req && req.cursor)),
    };
  }

  function commentTimeline(data) {
    const instructions = data && data.threaded_conversation_with_injections_v2
      && data.threaded_conversation_with_injections_v2.instructions;
    if (!Array.isArray(instructions)) throw Jmlis.error('PARSE', '评论数据无效');
    const rows = [];
    const cursors = [];
    let terminated = false;
    let cleared = false;

    const add = (item) => {
      if (!item || item.itemType !== 'TimelineTweet' || item.promotedMetadata) return;
      const result = item.tweet_results && item.tweet_results.result;
      const value = (result && result.tweet) || result;
      if (value && value.rest_id && value.legacy && !value.legacy.retweeted_status_result) {
        rows.push(value);
      }
    };

    for (const instruction of instructions) {
      if (!instruction) continue;
      if (instruction.type === 'TimelineClearCache') {
        rows.length = 0;
        cursors.length = 0;
        terminated = false;
        cleared = true;
        continue;
      }
      if (instruction.type === 'TimelineTerminateTimeline' && instruction.direction === 'Bottom') {
        terminated = true;
      }
      if (instruction.type !== 'TimelineAddEntries') continue;
      const entries = instruction.entries;
      if (!Array.isArray(entries)) throw Jmlis.error('PARSE', '评论数据无效');
      for (const entry of entries) {
        const content = entry && entry.content;
        if (!content || content.promotedMetadata || /(?:^|-)promoted-/.test(entry.entryId || '')) continue;
        if (content.entryType === 'TimelineTimelineCursor' && content.cursorType === 'Bottom') {
          if (typeof content.value !== 'string' || content.value.length > 32768) {
            throw Jmlis.error('PARSE', '评论数据无效');
          }
          if (content.value) cursors.push(content.value);
        } else if (content.entryType === 'TimelineTimelineItem') {
          add(content.itemContent);
        } else if (content.entryType === 'TimelineTimelineModule') {
          if (!Array.isArray(content.items)) throw Jmlis.error('PARSE', '评论数据无效');
          for (const child of content.items) {
            if (!/(?:^|-)promoted-/.test((child && child.entryId) || '')) {
              add(child && child.item && child.item.itemContent);
            }
          }
        }
      }
    }
    if (new Set(cursors).size > 1) throw Jmlis.error('PARSE', '评论数据无效');
    return { rows, cursor: cursors[0] || '', terminated, cleared };
  }

  async function commentFocus(ctx, root, focusId, rows) {
    if (focusId === root.rest_id) return root;
    const byId = new Map(rows.map((v) => [v.rest_id, v]));
    const focus = byId.get(focusId) || await fetchTweet(ctx, focusId);
    const conversation = root.legacy.conversation_id_str;
    if (!conversation || focus.legacy.conversation_id_str !== conversation) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    if (conversation === root.rest_id) return focus;
    const visited = new Set([focusId]);
    let current = focus;
    let lookups = 0;
    for (let depth = 0; depth < 64; depth++) {
      const parent = current.legacy.in_reply_to_status_id_str;
      if (parent === root.rest_id) return focus;
      if (!parent || parent === conversation || visited.has(parent)) break;
      visited.add(parent);
      if (!byId.has(parent)) {
        if (++lookups > 8) throw Jmlis.error('UNSUPPORTED', '此内容暂不支持评论');
        byId.set(parent, await fetchTweet(ctx, parent));
      }
      current = byId.get(parent);
      if (current.legacy.conversation_id_str !== conversation) break;
      if (depth === 63) throw Jmlis.error('UNSUPPORTED', '此内容暂不支持评论');
    }
    throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
  }

  function commentItem(value, parentId) {
    const legacy = value.legacy;
    const author = value.core && value.core.user_results && value.core.user_results.result;
    const note = value.note_tweet && value.note_tweet.note_tweet_results && value.note_tweet.note_tweet_results.result;
    let text = (note && note.text !== undefined) ? note.text : (legacy.full_text || '');
    if (typeof text !== 'string') throw Jmlis.error('PARSE', '评论数据无效');
    const urls = (note && note.entity_set && note.entity_set.urls)
      || (legacy.entities && legacy.entities.urls)
      || [];
    for (const link of Array.isArray(urls) ? urls : []) {
      const target = safeHttpUrl(link && link.expanded_url);
      if (target && link && typeof link.url === 'string' && link.url) {
        text = text.split(link.url).join(target);
      }
    }
    const lines = [];
    const trimmed = text.replace(/\r\n?/g, '\n').trim();
    if (trimmed) lines.push(trimmed);
    const attachments = (legacy.extended_entities && Array.isArray(legacy.extended_entities.media))
      ? legacy.extended_entities.media
      : [];
    for (const attachment of attachments) {
      if (attachment && attachment.type === 'photo') {
        const imgUrl = safeHttpUrl(attachment.media_url_https);
        if (imgUrl) lines.push(imgUrl);
      }
    }
    if (!lines.length && attachments.length) {
      lines.push(HOME + '/i/status/' + value.rest_id);
    }
    if (!lines.length) return null;

    const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : undefined);
    const replyCount = count(legacy.reply_count) || 0;
    const avatar = safeHttpUrl(
      (author && author.avatar && author.avatar.image_url)
      || (author && author.legacy && author.legacy.profile_image_url_https)
      || ''
    );
    return {
      id: rawTweetId(value.rest_id),
      parentId: parentId || undefined,
      author: {
        name: (author && author.core && author.core.name)
          || (author && author.legacy && author.legacy.name)
          || '',
        avatar: avatar || undefined,
      },
      body: lines.join('\n'),
      date: isoDate(legacy.created_at),
      likes: count(legacy.favorite_count),
      replyCount,
      repliesAvailable: replyCount > 0,
      replies: [],
    };
  }

  function mapSearchMediaType(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'comic') return 'image';
    if (s === 'video') return 'video';
    return 'all';
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'twitter',
    name: '推特（X）',
    version: '1.1.2',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'video'],
    category: 'other',
    language: 'multi',
    color: '#1D9BF0',
    description: '推特（X）推荐、关注、图集、视频集与搜索，支持图文、视频、评论及点赞/收藏互动（需登录）',
    homepage: HOME,
    domains: [
      'x.com',
      'twitter.com',
      'api.x.com',
      'abs.twimg.com',
      'pbs.twimg.com',
      'video.twimg.com',
      'api.fxtwitter.com',
    ],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: HOME + '/' },
    linkPatterns: [
      '(?:x|twitter)\\.com/(?:[A-Za-z0-9_]+/status|i/(?:web/)?status)/(\\d+)(?:[/?#]|$)',
    ],
    idPattern: '^(?:(?:comic|video):)?([1-9]\\d{14,24})$',
    account: {
      type: 'cookies',
      loginUrl: HOME + '/i/flow/login',
      cookieUrl: HOME + '/',
      requiredCookies: ['auth_token', 'ct0'],
    },
    defaultFeed: 'recommend',
    layout: 'timeline',
    pagination: 'infinite',
    detailLayout: 'post',
    feeds: [
      {
        key: 'recommend',
        label: '推荐',
        layout: 'timeline',
        pagination: 'infinite',
        detailLayout: 'post',
        options: [MEDIA_FILTER],
      },
      {
        key: 'following',
        label: '关注',
        layout: 'timeline',
        pagination: 'infinite',
        detailLayout: 'post',
        options: [MEDIA_FILTER],
      },
      { key: 'photos', label: '图集', mediaType: 'comic', layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery' },
      { key: 'videos', label: '视频集', mediaType: 'video', layout: 'shortVideo', pagination: 'infinite', detailLayout: 'standard' },
    ],
    searchHint: '登录后搜索帖子、用户或话题（未登录可搜 @用户名 查看公开媒体）',
    searchFilters: [
      MEDIA_FILTER,
      {
        key: 'sort',
        label: '排序',
        default: 'Top',
        options: [
          { value: 'Top', label: '热门' },
          { value: 'Latest', label: '最新' },
        ],
      },
    ],
    browseLayout: 'grid',

    async feed(key, req = {}) {
      if (key !== 'recommend' && key !== 'following' && key !== 'photos' && key !== 'videos') {
        throw Jmlis.error('CONFIG', '未知推荐列表');
      }
      if (Number(req.page) > 1 && !req.cursor) {
        throw Jmlis.error('CONFIG', '请按顺序加载推荐');
      }
      const data = key === 'following'
        ? await homeLatestTimeline(this, req)
        : await homeTimeline(this, req);
      const opts = (req && req.options) || {};
      const kind = key === 'photos'
        ? 'image'
        : (key === 'videos' ? 'video' : (opts.mediaType || 'all'));
      return workPage(data, req, kind);
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };

      const cookies = await readCookies(this);
      if (!cookies.auth_token || !cookies.ct0) {
        if (/^@[A-Za-z0-9_]{1,15}$/.test(keyword)) {
          return anonymousProfileMedia(this, keyword.slice(1).toLowerCase(), req);
        }
        throw Jmlis.error('LOGIN_REQUIRED', '请先登录 X 后使用推荐和搜索');
      }

      if (Number(req.page) > 1 && !req.cursor) {
        throw Jmlis.error('CONFIG', '请按顺序加载搜索');
      }
      const filters = (req && req.filters) || {};
      const rawFilterType = String(filters.mediaType || 'all');
      const type = rawFilterType === 'all' && req.mediaType
        ? mapSearchMediaType(req.mediaType)
        : rawFilterType;
      if (!VALID_MEDIA_TYPES.has(type)) {
        throw Jmlis.error('CONFIG', '媒体类型无效');
      }
      const sort = String(filters.sort || 'Top');
      if (sort !== 'Top' && sort !== 'Latest') {
        throw Jmlis.error('CONFIG', '搜索排序无效');
      }
      const vars = {
        rawQuery: keyword,
        count: 20,
        querySource: 'typed_query',
        product: type === 'image' ? 'Photos' : (type === 'video' ? 'Videos' : sort),
        withGrokTranslatedBio: false,
      };
      if (req.cursor) vars.cursor = String(req.cursor);
      const data = await api(this, 'SearchTimeline', vars);
      return workPage(data, req, type);
    },

    async detail(workId) {
      const raw = await fetchTweet(this, workId);
      const post = tweetPost(raw);
      if (!post) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      const first = post.media[0];
      const mediaType = first && first.type === 'video' ? 'video' : 'comic';
      const images = post.media.filter((m) => m.type === 'image');
      const videos = post.media.filter((m) => m.type === 'video');
      const chapters = [];
      if (videos.length) {
        videos.forEach((_, idx) => {
          chapters.push({
            id: 'v:' + idx,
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
      const bookmarked = typeof (raw.legacy && raw.legacy.bookmarked) === 'boolean'
        ? raw.legacy.bookmarked
        : undefined;
      const handle = post.uploader ? '@' + post.uploader : '';
      return {
        id: mediaType + ':' + post.rawId,
        mediaType,
        detailLayout: 'post',
        title: post.title,
        subtitle: post.text,
        content: post.text,
        description: post.text,
        authors: post.authors,
        author: {
          name: post.title,
          handle: handle || undefined,
          avatar: post.avatar || undefined,
          search: handle ? { keyword: handle } : undefined,
        },
        uploader: post.uploader,
        community: post.community,
        url: post.url,
        cover: (first && first.preview) || '',
        coverAspect: (first && first.aspect) || (mediaType === 'video' ? 16 / 9 : 1),
        pages: images.length || undefined,
        uploaded: post.date ? post.date.slice(0, 10) : '',
        publishedAt: post.date || undefined,
        views: post.views,
        likes: post.likes || undefined,
        media: toAttachmentList(post.media),
        stats: {
          views: post.views,
          likes: post.likes || undefined,
          comments: post.replyCount,
          reposts: post.retweetCount,
          bookmarks: post.bookmarkCount,
        },
        tags: post.tags.length
          ? [{ namespace: 'tag', label: '标签', tags: post.tags.map((name) => ({ name, keyword: '#' + name })) }]
          : [],
        chapters,
        isLiked: post.liked,
        isFavorited: bookmarked,
        isSubscribed: post.isSubscribed,
      };
    },

    async chapter(workId) {
      const post = tweetPost(await fetchTweet(this, workId));
      if (!post) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      return {
        pages: post.media.filter((m) => m.type === 'image' && m.url).map((m) => ({ url: m.url })),
      };
    },

    async videos(workId, chapterId) {
      const post = tweetPost(await fetchTweet(this, workId));
      if (!post) throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      const videos = post.media.filter((m) => m.type === 'video');
      if (!videos.length) throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      let targetIdx = 0;
      const cid = String(chapterId || '');
      if (/^v:\d+$/.test(cid)) {
        const parsed = Number(cid.slice(2));
        if (parsed >= 0 && parsed < videos.length) targetIdx = parsed;
      }
      const chosen = videos[targetIdx];
      if (Array.isArray(chosen.variants) && chosen.variants.length) {
        return chosen.variants.map((v, i) => ({
          url: v.url,
          quality: v.quality || '0',
          label: v.quality || String(i + 1),
          format: v.format || 'mp4',
          preferred: i === 0,
        }));
      }
      return [
        {
          url: chosen.url,
          quality: chosen.format === 'hls' ? 'hls' : '0',
          label: String(targetIdx + 1),
          format: chosen.format || 'mp4',
          preferred: true,
        },
      ];
    },

    async comments(workId, req = {}) {
      const id = rawTweetId(workId);
      const parent = req.parentId == null || req.parentId === '' ? null : rawTweetId(req.parentId);
      const focus = parent || id;
      const page = Number(req.page || 1);
      if (!Number.isSafeInteger(page) || page < 1 || !['default', ''].includes(req.sort || 'default')) {
        throw Jmlis.error('CONFIG', '评论数据无效');
      }
      let previous = '';
      if (req.cursor) {
        let cursor;
        try {
          if (typeof req.cursor !== 'string' || req.cursor.length > 65536) throw new Error();
          cursor = JSON.parse(req.cursor);
        } catch (_) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        if (
          !cursor
          || cursor.work !== id
          || cursor.focus !== focus
          || cursor.kind !== 'Bottom'
          || typeof cursor.value !== 'string'
          || !cursor.value
          || cursor.value.length > 32768
          || /[\x00-\x1f\x7f]/.test(cursor.value)
        ) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        previous = cursor.value;
      } else if (page !== 1) {
        throw Jmlis.error('CONFIG', '评论数据无效');
      }

      const root = await fetchTweet(this, id);
      const vars = {
        focalTweetId: focus,
        referrer: 'tweet',
        with_rux_injections: false,
        rankingMode: 'Relevance',
        includePromotedContent: false,
        withCommunity: true,
        withQuickPromoteEligibilityTweetFields: true,
        withBirdwatchNotes: true,
        withVoice: true,
        isReaderMode: false,
      };
      if (previous) vars.cursor = previous;
      const data = await api(this, 'TweetDetail', vars);
      const timeline = commentTimeline(data);
      const focal = await commentFocus(this, root, focus, timeline.rows);
      const seen = new Set();
      const items = [];
      for (const row of timeline.rows) {
        if (
          row.rest_id === focus
          || row.legacy.in_reply_to_status_id_str !== focus
          || row.legacy.conversation_id_str !== focal.legacy.conversation_id_str
          || seen.has(row.rest_id)
        ) {
          continue;
        }
        seen.add(row.rest_id);
        const item = commentItem(row, parent);
        if (item) items.push(item);
      }
      if (items.length > 200) throw Jmlis.error('PARSE', '评论数据无效');
      const hasNext = !timeline.terminated && Boolean(timeline.cursor) && timeline.cursor !== previous;
      const reset = Boolean(previous) && timeline.cleared;
      return {
        items,
        page: reset ? 1 : page,
        reset,
        hasNext,
        cursor: hasNext ? JSON.stringify({ work: id, focus, kind: 'Bottom', value: timeline.cursor }) : '',
        total: Number.isSafeInteger(focal.legacy.reply_count) && focal.legacy.reply_count >= 0
          ? focal.legacy.reply_count
          : undefined,
      };
    },

    async interaction(workId, req = {}) {
      const id = rawTweetId(workId);
      let result = await fetchTweet(this, id);
      const readStates = () => {
        if (
          typeof (result.legacy && result.legacy.favorited) !== 'boolean'
          || typeof (result.legacy && result.legacy.bookmarked) !== 'boolean'
        ) {
          throw Jmlis.error('PARSE', '原站互动数据无效');
        }
        return {
          liked: result.legacy.favorited,
          favorited: result.legacy.bookmarked,
        };
      };
      let current = readStates();
      if (req.value !== undefined) {
        if ((req.type !== 'like' && req.type !== 'favorite') || typeof req.value !== 'boolean') {
          throw Jmlis.error('CONFIG', '原站互动数据无效');
        }
        const currVal = req.type === 'like' ? current.liked : current.favorited;
        if (currVal !== req.value) {
          const opName = req.type === 'like'
            ? (req.value ? 'FavoriteTweet' : 'UnfavoriteTweet')
            : (req.value ? 'CreateBookmark' : 'DeleteBookmark');
          await api(this, opName, { tweet_id: id });
          result = await fetchTweet(this, id);
          current = readStates();
          const savedVal = req.type === 'like' ? current.liked : current.favorited;
          if (savedVal !== req.value) {
            throw Jmlis.error('PARSE', '原站操作未成功，请重试');
          }
        }
      }
      return {
        ok: true,
        favorited: current.favorited,
        liked: current.liked,
        states: [
          { type: 'like', value: current.liked },
          { type: 'favorite', value: current.favorited },
        ],
      };
    },

    async checkAccount() {
      return accountStatus(this);
    },

    async logout() {
      try { await this.cookies.remove(HOME + '/', 'auth_token'); } catch (_) {}
      try { await this.cookies.remove(HOME + '/', 'ct0'); } catch (_) {}
      try { await this.cookies.clear(); } catch (_) {}
      try { await this.store.remove('account'); } catch (_) {}
      bootstrap = null;
      return { ok: true };
    },
  });
})();
