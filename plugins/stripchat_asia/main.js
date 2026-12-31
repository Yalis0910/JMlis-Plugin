(() => {
  const BASE = 'https://zh.stripchat.com';
  const STATIC_COVER_BASE = 'https://static-proxy.strpst.com';
  const ID_RE = /^[1-9]\d{5,11}$/;
  const USERNAME_RE = /^[A-Za-z0-9_-]{2,64}$/;
  const STREAM_RE = /^\d{6,12}$/;
  const PRESET_RE = /^\d{3,4}p$/;
  const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
  const HOST_RE = /^[a-z0-9.-]+$/i;
  const ROOM_TTL_MS = 15 * 60 * 1000;
  const ROOM_CACHE_LIMIT = 300;
  const HLS_DOMAIN_TTL_MS = 6 * 3600 * 1000;
  const DEFAULT_HLS_DOMAIN = 'doppiocdn.org';
  const PKEY = 'B0p93vi8Uj6AYyZb';
  const FEED_LIMIT = 30;
  const RELATED_LIMIT = 16;
  let lastChannel = 'girls';

  const RESERVED_PATHS = new Set([
    'girls', 'couples', 'men', 'trans', 'tags', 'api', 'search', 'login',
    'signup', 'favorites', 'settings', 'best', 'cam', 'categories', 'live',
    'new', 'vr', 'hd', 'mobile',
  ]);

  const ASIA_ALL_TAGS = [
    'tagLanguageChinese',
    'tagLanguageJapanese',
    'tagLanguageKorean',
    'tagLanguageVietnamese',
    'tagLanguageThai',
    'ethnicityAsian',
  ];

  const CHANNEL_LABELS = {
    girls: '女主播',
    couples: '情侣/双人',
    men: '男主播',
    trans: '跨性别',
  };

  const LANG_LABELS = {
    asia_all: '全部亚洲',
    tagLanguageChinese: '中文',
    tagLanguageJapanese: '日文',
    tagLanguageKorean: '韩文',
    tagLanguageVietnamese: '越南语',
    tagLanguageThai: '泰语',
    ethnicityAsian: '亚裔',
  };

  const COUNTRY_LABELS = {
    cn: '中国',
    tw: '中国台湾',
    hk: '中国香港',
    mo: '中国澳门',
    jp: '日本',
    kr: '韩国',
    sg: '新加坡',
    my: '马来西亚',
    vn: '越南',
    th: '泰国',
  };

  const CHANNEL_OPTIONS = [
    { value: 'girls', label: '女主播' },
    { value: 'couples', label: '情侣/双人' },
    { value: 'men', label: '男主播' },
    { value: 'trans', label: '跨性别' },
  ];

  const LANG_OPTIONS = [
    { value: 'asia_all', label: '全部亚洲' },
    { value: 'tagLanguageChinese', label: '中文' },
    { value: 'tagLanguageJapanese', label: '日文' },
    { value: 'tagLanguageKorean', label: '韩文' },
    { value: 'tagLanguageVietnamese', label: '越南语' },
    { value: 'tagLanguageThai', label: '泰语' },
    { value: 'ethnicityAsian', label: '亚裔' },
  ];

  const FEATURE_OPTIONS = [
    { value: '', label: '全部特色' },
    { value: 'autoTagHd', label: '高清 HD' },
    { value: 'autoTagNew', label: '新主播' },
    { value: 'autoTagLovense', label: 'Lovense 互动' },
    { value: 'mobile', label: '手机直播' },
    { value: 'autoTagVr', label: 'VR 直播' },
    { value: 'autoTagNonNude', label: '绿色/非裸' },
  ];

  const STYLE_OPTIONS = [
    { value: '', label: '全部风格' },
    { value: 'ageTeen', label: '18+ 青春' },
    { value: 'ageYoung', label: '年轻' },
    { value: 'ageMilf', label: '轻熟' },
    { value: 'ageMature', label: '成熟' },
    { value: 'bodyTypePetite', label: '娇小' },
    { value: 'bodyTypeCurvy', label: '丰满' },
    { value: 'bodyTypeAthletic', label: '运动体型' },
  ];

  const SORT_OPTIONS = [
    { value: 'stripRanking', label: '综合热度' },
    { value: 'trending', label: '飙升趋势' },
  ];

  const SEARCH_MODE_OPTIONS = [
    { value: 'username', label: '主播名' },
    { value: 'topic', label: '直播间主题' },
    { value: 'tipMenu', label: '互动菜单' },
    { value: 'activity', label: '活动/标签' },
  ];

  const VALID_CHANNELS = new Set(CHANNEL_OPTIONS.map((o) => o.value));
  const VALID_LANGS = new Set(LANG_OPTIONS.map((o) => o.value));
  const VALID_FEATURES = new Set(FEATURE_OPTIONS.map((o) => o.value).filter(Boolean));
  const VALID_STYLES = new Set(STYLE_OPTIONS.map((o) => o.value).filter(Boolean));
  const VALID_SORTS = new Set(SORT_OPTIONS.map((o) => o.value));
  const VALID_SEARCH_MODES = new Set(SEARCH_MODE_OPTIONS.map((o) => o.value));

  const FEED_LANG_MAP = {
    chinese: ['tagLanguageChinese'],
    japanese: ['tagLanguageJapanese'],
    korean: ['tagLanguageKorean'],
  };

  function isPrivateOrLocalHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h.includes(':')) return true;
    if (!DOMAIN_RE.test(h)) return true;
    return false;
  }

  function publicHttpsUrl(value, base) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (isPrivateOrLocalHost(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function parseTarget(value) {
    const raw = String(value || '').trim();
    if (ID_RE.test(raw)) return { type: 'id', value: raw };
    if (USERNAME_RE.test(raw) && !RESERVED_PATHS.has(raw.toLowerCase())) {
      return { type: 'username', value: raw };
    }
    throw Jmlis.error('NOT_FOUND', '直播间编号无效');
  }

  function safeCover(value) {
    const u = publicHttpsUrl(value, STATIC_COVER_BASE);
    return u ? u.href : '';
  }

  function upgradeCover(row) {
    if (!row || typeof row !== 'object') return '';
    if (row.previewUrlThumbBig) {
      const big = safeCover(row.previewUrlThumbBig);
      if (big) return big;
    }
    if (row.previewUrlThumbSmall) {
      const smallStr = String(row.previewUrlThumbSmall).trim();
      if (/-thumb-small$/i.test(smallStr)) {
        const upgraded = safeCover(smallStr.replace(/-thumb-small$/i, '-thumb-big'));
        if (upgraded) return upgraded;
      }
      const small = safeCover(smallStr);
      if (small) return small;
    }
    return safeCover(row.avatarUrl);
  }

  function extractPresets(row) {
    if (!row || !Array.isArray(row.presets)) return [];
    const seen = new Set();
    const out = [];
    for (const p of row.presets) {
      const s = String(p || '').trim();
      if (!PRESET_RE.test(s) || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    out.sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
    return out;
  }

  function formatCountry(code) {
    const c = String(code || '').trim().toLowerCase();
    if (!c) return '';
    if (COUNTRY_LABELS[c]) return COUNTRY_LABELS[c];
    if (/^[a-z]{2}$/.test(c)) return c.toUpperCase();
    return '';
  }

  function extractTags(row, extraTags = []) {
    const out = [];
    const seen = new Set();
    const add = (val) => {
      const t = String(val || '').trim();
      if (!t) return;
      const key = t.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(t);
    };

    if (row && typeof row === 'object') {
      if (row.isHd) add('HD');
      if (row.isVr) add('VR');
      if (row.isNew) add('新主播');
      if (row.isLovense) add('Lovense');
      if (row.isKiiroo) add('Kiiroo');
      if (row.isMobile) add('手机直播');
      if (row.isNonNude) add('非裸');
      const country = formatCountry(row.country);
      if (country) add(country);
    }

    if (Array.isArray(extraTags)) {
      for (const t of extraTags) add(t);
    }

    if (row && Array.isArray(row.tags)) {
      for (const t of row.tags) {
        if (typeof t === 'string') add(t);
        if (out.length >= 16) break;
      }
    }
    if (row && Array.isArray(row.tagGroups) && out.length < 16) {
      for (const grp of row.tagGroups) {
        if (grp && Array.isArray(grp.tags)) {
          for (const t of grp.tags) {
            if (typeof t === 'string') add(t);
            if (out.length >= 16) break;
          }
        }
        if (out.length >= 16) break;
      }
    }

    return out;
  }

  function extractTopic(row) {
    if (!row || typeof row !== 'object') return '';
    return Jmlis.utils.collapseWhitespace(String(row.groupShowTopic || row.topic || ''));
  }

  function buildItem(row, meta = {}) {
    const id = String((row && row.id) || '');
    if (!ID_RE.test(id) || !row || !row.username || row.isLive !== true) {
      return null;
    }
    const username = String(row.username);
    const channel = meta.channel && VALID_CHANNELS.has(meta.channel) ? meta.channel : '';
    const extraTags = [];
    if (channel && channel !== 'girls' && CHANNEL_LABELS[channel]) {
      extraTags.push(CHANNEL_LABELS[channel]);
    }
    if (Array.isArray(meta.langLabels)) {
      extraTags.push(...meta.langLabels);
    }
    const tags = extractTags(row, extraTags);
    const topic = extractTopic(row);
    const cover = upgradeCover(row);
    const avatar = safeCover(row.avatarUrl);
    const badge = row.isVr ? 'VR' : row.isNew ? 'NEW' : row.isHd ? 'HD' : '';
    const subtitle = topic || tags.slice(0, 3).join(' · ');

    const author = {
      name: username,
      handle: '@' + username,
      search: { keyword: username },
    };
    if (avatar) author.avatar = avatar;

    const out = {
      id,
      title: username,
      cover,
      coverAspect: 16 / 9,
      url: `${BASE}/${encodeURIComponent(username)}`,
      mediaType: 'video',
      chapters: null,
      isLive: true,
      authors: [username],
      author,
      tags: tags.slice(0, 4),
    };
    if (row.status !== 'public') out.locked = true;
    if (subtitle) out.subtitle = subtitle;
    if (badge) out.badge = badge;

    const viewers = Number(row.viewersCount);
    if (Number.isFinite(viewers) && viewers > 0) {
      out.views = viewers;
      out.stats = { views: Math.floor(viewers) };
    }
    return out;
  }

  function buildDetailDescription(room, extraDesc = '') {
    const lines = [];
    const topic = String((room && room.topic) || '').trim();
    const bio = String(extraDesc || '').trim();
    if (topic) lines.push(`直播主题：${topic}`);
    if (bio && bio !== topic) lines.push(bio);

    const views = Number(room && room.views);
    if (Number.isFinite(views) && views > 0) {
      lines.push(`当前在线：${Math.floor(views)} 人`);
    }

    const regionParts = [];
    if (room && room.channel && CHANNEL_LABELS[room.channel]) {
      regionParts.push(CHANNEL_LABELS[room.channel]);
    }
    const country = formatCountry(room && room.country);
    if (country) regionParts.push(country);
    if (regionParts.length) {
      lines.push(`频道/地区：${regionParts.join(' · ')}`);
    }

    const resParts = [];
    const w = Number(room && room.width);
    const h = Number(room && room.height);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      resParts.push(`${Math.floor(w)}×${Math.floor(h)}`);
    }
    if (room && Array.isArray(room.presets) && room.presets.length) {
      resParts.push(room.presets.join(' / '));
    }
    if (resParts.length) {
      lines.push(`可用画质：${resParts.join(' · ')}`);
    }

    const features = [];
    if (room && room.isHd) features.push('HD');
    if (room && room.isVr) features.push('VR');
    if (room && room.isLovense) features.push('Lovense');
    if (room && room.isMobile) features.push('手机直播');
    if (room && room.isNew) features.push('新主播');
    if (features.length) {
      lines.push(`房间特性：${features.join(' / ')}`);
    }

    return lines.join('\n');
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

  async function fetchJson(ctx, path) {
    const res = await ctx.http.get(BASE + path, {
      headers: { Referer: `${BASE}/` },
      timeout: 20000,
    });
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '直播请求失败');
    }
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '直播间不存在', { statusCode: 404 });
    }
    if (isCloudflareResponse(res)) {
      throw Jmlis.error('CLOUDFLARE', '站点触发 Cloudflare 安全验证，请完成验证后重试', {
        statusCode: res.status,
      });
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `直播请求失败 (HTTP ${res.status})`, { statusCode: res.status });
    }
    try {
      return JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '直播数据无效');
    }
  }

  function buildRoomEntry(row, meta = {}, now = Date.now()) {
    const id = String((row && row.id) || '');
    const stream = String((row && row.streamName) || id);
    if (!ID_RE.test(id) || !STREAM_RE.test(stream)) return null;
    const title = String((row && row.username) || '').trim();
    const cover = upgradeCover(row);
    const avatar = safeCover(row && row.avatarUrl);
    const viewers = Number(row && row.viewersCount);
    const presets = extractPresets(row);
    const bs = row && row.broadcastSettings && typeof row.broadcastSettings === 'object'
      ? row.broadcastSettings
      : {};
    const extraTags = [];
    const channel = meta.channel && VALID_CHANNELS.has(meta.channel) ? meta.channel : '';
    if (channel && channel !== 'girls' && CHANNEL_LABELS[channel]) {
      extraTags.push(CHANNEL_LABELS[channel]);
    }
    if (Array.isArray(meta.langLabels)) {
      extraTags.push(...meta.langLabels);
    }
    const tags = extractTags(row, extraTags);
    const topic = extractTopic(row);

    const entry = {
      id,
      stream,
      hls: String((row && row.hlsPlaylist) || ''),
      at: now,
    };
    if (title) entry.title = title;
    if (cover) entry.cover = cover;
    if (avatar) entry.avatar = avatar;
    if (Number.isFinite(viewers) && viewers > 0) entry.views = Math.floor(viewers);
    if (presets.length) entry.presets = presets;
    const w = Number(bs.width);
    const h = Number(bs.height);
    if (Number.isFinite(w) && w > 0) entry.width = Math.floor(w);
    if (Number.isFinite(h) && h > 0) entry.height = Math.floor(h);
    const country = String((row && row.country) || '').trim().toLowerCase();
    if (country) entry.country = country;
    if (channel) entry.channel = channel;
    if (Array.isArray(meta.langGroup) && meta.langGroup.length) {
      entry.langGroup = meta.langGroup;
    }
    if (tags.length) entry.tags = tags;
    if (topic) entry.topic = topic;
    if (row && typeof row.description === 'string') entry.description = row.description;
    if (row && row.status && row.status !== 'public') entry.locked = true;
    if (row && row.isHd) entry.isHd = true;
    if (row && row.isVr) entry.isVr = true;
    if (row && row.isNew) entry.isNew = true;
    if (row && row.isLovense) entry.isLovense = true;
    if (row && row.isMobile) entry.isMobile = true;
    return entry;
  }

  async function rememberRooms(ctx, rows, meta = {}) {
    if (!Array.isArray(rows) || !rows.length) return [];
    let saved = {};
    try {
      const existing = await ctx.store.get('rooms');
      if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        saved = existing;
      }
    } catch (_) {}
    const now = Date.now();
    const written = [];
    for (const row of rows) {
      const entry = buildRoomEntry(row, meta, now);
      if (!entry) continue;
      delete saved[entry.id];
      saved[entry.id] = entry;
      written.push(entry);
    }
    const ids = Object.keys(saved);
    const excess = Math.max(0, ids.length - ROOM_CACHE_LIMIT);
    for (let i = 0; i < excess; i++) {
      delete saved[ids[i]];
    }
    try {
      await ctx.store.set('rooms', saved);
    } catch (_) {}
    return written;
  }

  async function getCachedRoom(ctx, id) {
    try {
      const saved = await ctx.store.get('rooms');
      const room = saved && typeof saved === 'object' ? saved[id] : null;
      if (room && Date.now() - Number(room.at || 0) < ROOM_TTL_MS) {
        return room;
      }
    } catch (_) {}
    return null;
  }

  async function getCachedRoomByUsername(ctx, username) {
    const lower = String(username || '').trim().toLowerCase();
    if (!lower) return null;
    try {
      const saved = await ctx.store.get('rooms');
      if (!saved || typeof saved !== 'object') return null;
      const now = Date.now();
      const ids = Object.keys(saved);
      for (let i = ids.length - 1; i >= 0; i--) {
        const room = saved[ids[i]];
        if (!room || now - Number(room.at || 0) >= ROOM_TTL_MS) continue;
        if (String(room.title || '').toLowerCase() === lower) {
          return { ...room, id: room.id || ids[i] };
        }
      }
    } catch (_) {}
    return null;
  }

  async function resolveRoomByUsername(ctx, username) {
    const cached = await getCachedRoomByUsername(ctx, username);
    if (cached) return cached;

    const lower = String(username || '').toLowerCase();
    const encoded = encodeURIComponent(username);
    const findExact = (data) => {
      const rows = data && Array.isArray(data.models) ? data.models : [];
      return rows.find((r) => r && String(r.username || '').toLowerCase() === lower) || null;
    };

    const primaryData = await fetchJson(
      ctx,
      `/api/front/v4/models/search/group/username?query=${encoded}&limit=10&offset=0&primaryTag=girls`
    );
    let matched = findExact(primaryData);
    let matchedChannel = 'girls';

    if (!matched) {
      const others = ['couples', 'men', 'trans'];
      const results = await Promise.all(
        others.map(async (ch) => {
          try {
            const data = await fetchJson(
              ctx,
              `/api/front/v4/models/search/group/username?query=${encoded}&limit=10&offset=0&primaryTag=${ch}`
            );
            return { ch, row: findExact(data) };
          } catch (_) {
            return { ch, row: null };
          }
        })
      );
      const hit = results.find((r) => r.row);
      if (hit) {
        matched = hit.row;
        matchedChannel = hit.ch;
      }
    }

    if (!matched) {
      throw Jmlis.error('NOT_FOUND', '直播间不存在');
    }
    if (matched.isLive !== true) {
      throw Jmlis.error('UNSUPPORTED', '该主播当前未开播或已下线');
    }
    const saved = await rememberRooms(ctx, [matched], { channel: matchedChannel });
    if (saved.length) return saved[0];
    const fallback = buildRoomEntry(matched, { channel: matchedChannel });
    if (!fallback) throw Jmlis.error('PARSE', '直播数据无效');
    return fallback;
  }

  async function fetchRoom(ctx, id) {
    if (!ID_RE.test(id)) {
      throw Jmlis.error('NOT_FOUND', '直播间编号无效');
    }
    const data = await fetchJson(ctx, `/api/front/v2/models/${id}/cam`);
    const profile = data && data.user;
    const user = profile && profile.user;
    const cam = data && data.cam;
    if (!user || String(user.id) !== id || user.isDeleted === true) {
      throw Jmlis.error('NOT_FOUND', '直播间不存在');
    }
    if (user.isLive !== true) {
      throw Jmlis.error('UNSUPPORTED', '直播间已下线或暂不可用');
    }
    const mergedRow = {
      ...user,
      description: typeof user.description === 'string' ? user.description : '',
      tags: profile.tags || user.tags,
      tagGroups: profile.tagGroups || user.tagGroups,
      lastTagsAliases: profile.lastTagsAliases || user.lastTagsAliases,
      streamName: (cam && cam.streamName) || user.streamName || id,
      topic: (cam && cam.topic) || user.topic || user.groupShowTopic,
      viewersCount: user.viewersCount != null ? user.viewersCount : (cam && cam.viewers),
      broadcastSettings: (cam && cam.broadcastSettings) || user.broadcastSettings,
    };
    const saved = await rememberRooms(ctx, [mergedRow]);
    const room = saved[0] || buildRoomEntry(mergedRow);
    return { id, user, cam, room };
  }

  function detailFromRoom(id, room, extraDesc = '') {
    const title = String((room && room.title) || id);
    const author = {
      name: title,
      handle: '@' + title,
      search: { keyword: title },
    };
    if (room && room.avatar) author.avatar = safeCover(room.avatar);

    const channel = (room && VALID_CHANNELS.has(room.channel)) ? room.channel : 'girls';
    const rawTags = room && Array.isArray(room.tags) ? room.tags : [];
    const tags = rawTags
      .map((t) => {
        if (t && typeof t === 'object' && t.name) return t;
        const name = String(t || '').trim();
        return name ? { name, keyword: name, filters: { mode: 'activity', channel } } : null;
      })
      .filter(Boolean);

    const descText = extraDesc || (room && typeof room.description === 'string' ? room.description : '');
    const out = {
      id: String((room && room.id) || id),
      title,
      cover: safeCover(room && room.cover),
      coverAspect: 16 / 9,
      url: `${BASE}/${encodeURIComponent(title)}`,
      description: buildDetailDescription(room, descText),
      authors: [title],
      author,
      tags,
      chapters: null,
      mediaType: 'video',
      isLive: true,
    };
    if (room && room.locked) out.locked = true;
    const views = Number(room && room.views);
    if (Number.isFinite(views) && views > 0) {
      out.views = Math.floor(views);
      out.stats = { views: Math.floor(views) };
    }
    return out;
  }

  async function getHlsDomains(ctx) {
    try {
      const cached = await ctx.store.get('hlsDomains');
      if (
        cached &&
        typeof cached === 'object' &&
        Array.isArray(cached.domains) &&
        Date.now() - Number(cached.at || 0) < HLS_DOMAIN_TTL_MS
      ) {
        return cached.domains;
      }
    } catch (_) {}
    let fallback = [];
    try {
      const config = JSON.stringify(await fetchJson(ctx, '/api/front/v3/config/static'));
      const m = config.match(/"fallbackDomains":(\[[^\]]*\])/);
      const parsed = JSON.parse(m ? m[1] : '[]');
      if (Array.isArray(parsed)) {
        fallback = parsed.filter((d) => typeof d === 'string' && DOMAIN_RE.test(d));
      }
    } catch (_) {}
    const domains = [...new Set([...fallback, DEFAULT_HLS_DOMAIN])];
    try {
      await ctx.store.set('hlsDomains', { at: Date.now(), domains });
    } catch (_) {}
    return domains;
  }

  function makeFeedOptions(includeLang) {
    const opts = [];
    if (includeLang) {
      opts.push({ key: 'lang', label: '语言/地区', default: 'asia_all', options: LANG_OPTIONS });
    }
    opts.push(
      { key: 'channel', label: '频道', default: 'girls', options: CHANNEL_OPTIONS },
      { key: 'feature', label: '特色', default: '', options: FEATURE_OPTIONS },
      { key: 'style', label: '风格', default: '', options: STYLE_OPTIONS },
      { key: 'sort', label: '排序', default: 'stripRanking', options: SORT_OPTIONS }
    );
    return opts;
  }

  function buildModelsPath({ limit, offset, channel, sort, filterGroups }) {
    let path =
      `/api/front/models?limit=${limit}&offset=${offset}` +
      `&primaryTag=${encodeURIComponent(channel)}` +
      `&sortBy=${encodeURIComponent(sort)}`;
    if (Array.isArray(filterGroups) && filterGroups.length > 0) {
      path += `&filterGroupTags=${encodeURIComponent(JSON.stringify(filterGroups))}`;
    }
    return path;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'stripchat_asia',
    name: 'Stripchat 亚洲直播',
    version: '1.2.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'live',
    language: 'zh',
    color: '#ff4d7d',
    description: 'Stripchat 亚洲与全球公开直播间，支持语言/频道/标签/排序筛选、搜索、相关推荐与多画质线路',
    homepage: `${BASE}/`,
    domains: ['stripchat.com'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^(?:[1-9]\\d{5,11}|[A-Za-z0-9_-]{2,64})$',
    linkPatterns: [
      'stripchat\\.com/(?:girls|couples|men|trans)/([A-Za-z0-9_-]{2,64})(?:[/?#]|$)',
      'stripchat\\.com/([A-Za-z0-9_-]{2,64})(?:[/?#]|$)',
    ],
    searchHint: '搜索主播名、直播间主题或互动内容',
    searchFilters: [
      { key: 'mode', label: '搜索范围', default: 'username', options: SEARCH_MODE_OPTIONS },
      { key: 'channel', label: '频道', default: 'girls', options: CHANNEL_OPTIONS },
    ],
    defaultFeed: 'asia',
    layout: 'grid',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'asia', label: '亚洲', layout: 'grid', pagination: 'infinite', options: makeFeedOptions(true) },
      { key: 'chinese', label: '中文', layout: 'grid', pagination: 'infinite', options: makeFeedOptions(false) },
      { key: 'japanese', label: '日文', layout: 'grid', pagination: 'infinite', options: makeFeedOptions(false) },
      { key: 'korean', label: '韩文', layout: 'grid', pagination: 'infinite', options: makeFeedOptions(false) },
      { key: 'global', label: '全球热门', layout: 'grid', pagination: 'infinite', options: makeFeedOptions(false) },
    ],

    async feed(key, req = {}) {
      if (!['asia', 'chinese', 'japanese', 'korean', 'global'].includes(key)) {
        throw Jmlis.error('CONFIG', '未知直播列表');
      }
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const offset = (page - 1) * FEED_LIMIT;
      const opts = (req && req.options && typeof req.options === 'object') ? req.options : {};

      const rawChannel = String(opts.channel || 'girls');
      const channel = VALID_CHANNELS.has(rawChannel) ? rawChannel : 'girls';
      lastChannel = channel;

      const rawSort = String(opts.sort || 'stripRanking');
      const sort = VALID_SORTS.has(rawSort) ? rawSort : 'stripRanking';

      const rawFeature = String(opts.feature || '');
      const feature = VALID_FEATURES.has(rawFeature) ? rawFeature : '';

      const rawStyle = String(opts.style || '');
      const style = VALID_STYLES.has(rawStyle) ? rawStyle : '';

      const filterGroups = [];
      let langGroup = null;
      const langLabels = [];

      if (key === 'asia') {
        const rawLang = String(opts.lang || 'asia_all');
        const lang = VALID_LANGS.has(rawLang) ? rawLang : 'asia_all';
        if (lang === 'asia_all') {
          langGroup = [...ASIA_ALL_TAGS];
        } else {
          langGroup = [lang];
          if (LANG_LABELS[lang]) langLabels.push(LANG_LABELS[lang]);
        }
      } else if (FEED_LANG_MAP[key]) {
        langGroup = [...FEED_LANG_MAP[key]];
        const singleTag = langGroup[0];
        if (LANG_LABELS[singleTag]) langLabels.push(LANG_LABELS[singleTag]);
      }

      if (langGroup) filterGroups.push(langGroup);
      if (feature) filterGroups.push([feature]);
      if (style) filterGroups.push([style]);

      const data = await fetchJson(
        this,
        buildModelsPath({ limit: FEED_LIMIT, offset, channel, sort, filterGroups })
      );
      if (!data || !Array.isArray(data.models)) {
        throw Jmlis.error('PARSE', '直播数据无效');
      }

      const meta = { channel, langGroup, langLabels };
      const unique = new Map();
      const cacheRows = [];
      for (const row of data.models) {
        const item = buildItem(row, meta);
        if (item && !unique.has(item.id)) {
          unique.set(item.id, item);
          cacheRows.push(row);
        }
      }
      await rememberRooms(this, cacheRows, meta);

      const filteredCount = Number(data.filteredCount);
      const hasNext = Number.isFinite(filteredCount) && filteredCount >= 0
        ? offset + data.models.length < filteredCount && data.models.length >= FEED_LIMIT
        : data.models.length >= FEED_LIMIT;

      return {
        items: [...unique.values()],
        page,
        hasNext,
      };
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (!keyword) {
        return { items: [], page, hasNext: false };
      }
      const filters = (req && req.filters && typeof req.filters === 'object') ? req.filters : {};
      const rawMode = String(filters.mode || 'username');
      const mode = VALID_SEARCH_MODES.has(rawMode) ? rawMode : 'username';
      const rawChannel = String(filters.channel || 'girls');
      const channel = VALID_CHANNELS.has(rawChannel) ? rawChannel : 'girls';
      lastChannel = channel;
      const offset = (page - 1) * FEED_LIMIT;

      let data;
      try {
        data = await fetchJson(
          this,
          `/api/front/v4/models/search/group/${mode}` +
            `?query=${encodeURIComponent(keyword)}` +
            `&limit=${FEED_LIMIT}&offset=${offset}` +
            `&primaryTag=${encodeURIComponent(channel)}`
        );
      } catch (err) {
        if (err && err.extra && err.extra.statusCode === 400) {
          return { items: [], page, hasNext: false };
        }
        throw err;
      }
      if (!data || !Array.isArray(data.models)) {
        throw Jmlis.error('PARSE', '直播数据无效');
      }

      const meta = { channel };
      const unique = new Map();
      const cacheRows = [];
      for (const row of data.models) {
        const item = buildItem(row, meta);
        if (item && !unique.has(item.id)) {
          unique.set(item.id, item);
          cacheRows.push(row);
        }
      }
      await rememberRooms(this, cacheRows, meta);

      const items = [...unique.values()];
      const totalCount = Number(data.totalCount || 0);
      const hasNext =
        data.models.length >= FEED_LIMIT &&
        offset + data.models.length < totalCount &&
        items.length > 0;

      return { items, page, hasNext };
    },

    async searchSuggestions(keyword, opts) {
      const q = String(keyword || '').trim();
      if (!q) return [];
      const reqChannel = opts && typeof opts === 'object'
        ? String(opts.channel || (opts.filters && opts.filters.channel) || '')
        : '';
      const channel = VALID_CHANNELS.has(reqChannel)
        ? reqChannel
        : (VALID_CHANNELS.has(lastChannel) ? lastChannel : 'girls');
      try {
        const data = await fetchJson(
          this,
          `/api/front/v4/models/search/suggestion?query=${encodeURIComponent(q)}&primaryTag=${encodeURIComponent(channel)}`
        );
        const rows = data && Array.isArray(data.models) ? data.models : [];
        const sorted = [...rows].sort((a, b) => {
          const aLive = a && a.isLive === true && a.status === 'public' ? 1 : 0;
          const bLive = b && b.isLive === true && b.status === 'public' ? 1 : 0;
          return bLive - aLive;
        });
        const seen = new Set();
        const out = [];
        for (const r of sorted) {
          const name = String((r && r.username) || '').trim();
          if (!name) continue;
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(name);
          if (out.length >= 12) break;
        }
        return out;
      } catch (_) {
        return [];
      }
    },

    async detail(value) {
      const target = parseTarget(value);
      if (target.type === 'id') {
        const cached = await getCachedRoom(this, target.value);
        if (cached && cached.title && typeof cached.description === 'string') {
          return detailFromRoom(target.value, cached, cached.description);
        }
        try {
          const { id, user, room } = await fetchRoom(this, target.value);
          return detailFromRoom(id, room, String(user.description || ''));
        } catch (err) {
          if (cached && cached.title) {
            return detailFromRoom(target.value, cached);
          }
          throw err;
        }
      }
      const room = await resolveRoomByUsername(this, target.value);
      if (typeof room.description === 'string') {
        return detailFromRoom(room.id, room, room.description);
      }
      try {
        const { id, user, room: freshRoom } = await fetchRoom(this, room.id);
        return detailFromRoom(id, freshRoom, String(user.description || ''));
      } catch (_) {
        return detailFromRoom(room.id, room);
      }
    },

    async related(value, req = {}) {
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const offset = (page - 1) * RELATED_LIMIT;
      let currentId = '';
      let room = null;
      try {
        const target = parseTarget(value);
        if (target.type === 'id') {
          currentId = target.value;
          room = await getCachedRoom(this, target.value);
        } else {
          room = await getCachedRoomByUsername(this, target.value);
          if (room && room.id) currentId = String(room.id);
        }
      } catch (_) {}

      const channel = room && VALID_CHANNELS.has(room.channel) ? room.channel : 'girls';
      const langGroup =
        room && Array.isArray(room.langGroup) && room.langGroup.length
          ? room.langGroup
          : [...ASIA_ALL_TAGS];
      const filterGroups = [langGroup];
      const meta = { channel, langGroup };

      const data = await fetchJson(
        this,
        buildModelsPath({ limit: RELATED_LIMIT, offset, channel, sort: 'stripRanking', filterGroups })
      );
      if (!data || !Array.isArray(data.models)) {
        throw Jmlis.error('PARSE', '直播数据无效');
      }

      const unique = new Map();
      const cacheRows = [];
      for (const row of data.models) {
        const item = buildItem(row, meta);
        if (!item || item.id === currentId || unique.has(item.id)) continue;
        unique.set(item.id, item);
        cacheRows.push(row);
      }
      await rememberRooms(this, cacheRows, meta);

      const filteredCount = Number(data.filteredCount);
      const hasNext = Number.isFinite(filteredCount) && filteredCount >= 0
        ? offset + data.models.length < filteredCount && data.models.length >= RELATED_LIMIT
        : data.models.length >= RELATED_LIMIT;

      return {
        items: [...unique.values()],
        page,
        hasNext,
      };
    },

    async videos(value) {
      const target = parseTarget(value);
      let room;
      if (target.type === 'id') {
        room = await getCachedRoom(this, target.value);
        if (!room) {
          room = (await fetchRoom(this, target.value)).room;
        }
      } else {
        room = await resolveRoomByUsername(this, target.value);
      }

      if (room && room.locked) {
        throw Jmlis.error('LOGIN_REQUIRED', '该直播间当前为非公开或付费房间');
      }

      const stream = String((room && room.stream) || (room && room.id) || '');
      if (!STREAM_RE.test(stream)) {
        throw Jmlis.error('PARSE', '直播数据无效');
      }

      let current = '';
      if (room && room.hls) {
        const u = Jmlis.url.parse(room.hls);
        if (u && u.protocol === 'https:' && HOST_RE.test(u.hostname)) {
          current = u.hostname;
        }
      }
      const domains = await getHlsDomains(this);
      const hosts = [
        ...new Set([current, ...domains.map((domain) => `edge-hls.${domain}`)].filter(Boolean)),
      ];
      if (!hosts.length) {
        hosts.push(`edge-hls.${DEFAULT_HLS_DOMAIN}`);
      }

      const primaryHost = hosts[0];
      const fallbackHosts = hosts.slice(1);
      const headers = { Referer: `${BASE}/` };
      const sources = [];

      const autoSource = {
        quality: 'auto',
        label: '自动画质',
        url: `https://${primaryHost}/hls/${stream}/master/${stream}_auto.m3u8?pkey=${PKEY}`,
        format: 'hls',
        preferred: true,
        headers,
      };
      if (fallbackHosts.length) autoSource.fallbackHosts = fallbackHosts;
      sources.push(autoSource);

      const presets = room && Array.isArray(room.presets) ? room.presets : [];
      for (const preset of presets) {
        if (!PRESET_RE.test(preset)) continue;
        const src = {
          quality: preset,
          label: preset,
          url: `https://${primaryHost}/hls/${stream}/master/${stream}_${preset}.m3u8?pkey=${PKEY}`,
          format: 'hls',
          preferred: false,
          headers,
        };
        if (fallbackHosts.length) src.fallbackHosts = fallbackHosts;
        sources.push(src);
      }

      for (let i = 0; i < fallbackHosts.length; i++) {
        sources.push({
          quality: `backup-${i + 1}`,
          label: `备用线路 ${i + 1}`,
          url: `https://${fallbackHosts[i]}/hls/${stream}/master/${stream}_auto.m3u8?pkey=${PKEY}`,
          format: 'hls',
          preferred: false,
          headers,
        });
      }

      return sources;
    },
  });
})();
