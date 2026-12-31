/*
 * E-Hentai / ExHentai plugin for JMlis (apiVersion: 1).
 * - Lists (search / popular / toplist) are HTML; (gid, token) pairs are scraped and metadata comes from gdata.
 * - Search pagination is cursor based (next=<gid>).
 * - Images: gallery thumbnail pages (?p=N) give per-page links /s/{key}/{gid}-{n}; first image page returns showkey,
 *   later pages use showpage API; retries pass nl to get a different H@H node. 509.gif means quota exhausted.
 * - All requests are rate limited to avoid temporary IP bans.
 */
(() => {
  const PUBLIC_ORIGIN = 'https://e-hentai.org';
  const RESTRICTED_ORIGIN = 'https://exhentai.org';
  const PUBLIC_API = 'https://api.e-hentai.org/api.php';
  const COOKIE_HOSTS = ['https://e-hentai.org', 'https://forums.e-hentai.org', 'https://exhentai.org'];
  const COOKIE_MEMBER = ['ipb', 'member', 'id'].join('_');
  const COOKIE_PASS = ['ipb', 'pass', 'hash'].join('_');
  const COOKIE_IGNEOUS = 'igneous';

  const browseFilters = [
    {
      key: 'categories',
      label: '分类',
      default: '',
      options: [
        { value: '', label: '全部' },
        { value: 'Doujinshi', label: '同人志' },
        { value: 'Manga', label: '漫画' },
        { value: 'Artist CG', label: '画师CG' },
        { value: 'Game CG', label: '游戏CG' },
        { value: 'Western', label: '西方' },
        { value: 'Non-H', label: '非H' },
        { value: 'Image Set', label: '图集' },
        { value: 'Cosplay', label: 'Cosplay' },
        { value: 'Asian Porn', label: '亚洲' },
        { value: 'Misc', label: '杂项' },
      ],
    },
    {
      key: 'language',
      label: '语言',
      default: '',
      options: [
        { value: '', label: '不限' },
        { value: 'chinese', label: '中文' },
        { value: 'japanese', label: '日文' },
        { value: 'english', label: '英文' },
        { value: 'korean', label: '韩文' },
      ],
    },
    {
      key: 'minRating',
      label: '最低评分',
      default: '',
      options: [
        { value: '', label: '不限' },
        { value: '2', label: '2 星以上' },
        { value: '3', label: '3 星以上' },
        { value: '4', label: '4 星以上' },
        { value: '4.5', label: '4.5 星以上' },
      ],
    },
    {
      key: 'torrent',
      label: '种子',
      default: '',
      options: [
        { value: '', label: '不限' },
        { value: '1', label: '仅有种子' },
      ],
    },
    {
      key: 'expunged',
      label: '已删除',
      default: '',
      options: [
        { value: '', label: '隐藏已删除' },
        { value: '1', label: '包含已删除' },
      ],
    },
    {
      key: 'disableLanguage',
      label: '语言排除规则',
      default: '',
      options: [
        { value: '', label: '遵循站点设置' },
        { value: '1', label: '忽略过滤' },
      ],
    },
    {
      key: 'disableUploader',
      label: '上传者排除规则',
      default: '',
      options: [
        { value: '', label: '遵循站点设置' },
        { value: '1', label: '忽略过滤' },
      ],
    },
    {
      key: 'disableTags',
      label: '标签排除规则',
      default: '',
      options: [
        { value: '', label: '遵循站点设置' },
        { value: '1', label: '忽略过滤' },
      ],
    },
  ];
  const rankingPeriod = {
    key: 'period',
    label: '周期',
    default: '15',
    options: [
      { value: '15', label: '昨日' },
      { value: '13', label: '近一月' },
      { value: '12', label: '近一年' },
      { value: '11', label: '总榜' },
    ],
  };
  // 热门和榜单只能筛选原栏目已返回的作品。
  const columnFilters = browseFilters.filter((f) => ['categories', 'language', 'minRating', 'torrent'].indexOf(f.key) >= 0);

  const CATEGORY_BITS = {
    Misc: 1,
    Doujinshi: 2,
    Manga: 4,
    'Artist CG': 8,
    'Game CG': 16,
    'Image Set': 32,
    Cosplay: 64,
    'Asian Porn': 128,
    'Non-H': 256,
    Western: 512,
  };
  const CATEGORY_LABELS = {
    Doujinshi: ['同人志', '#9E2720'],
    Manga: ['漫画', '#DB6C24'],
    'Artist CG': ['画师CG', '#D38F1D'],
    'Game CG': ['游戏CG', '#617C63'],
    Western: ['西方', '#AB9F60'],
    'Non-H': ['非H', '#5FA9CF'],
    'Image Set': ['图集', '#325CA2'],
    Cosplay: ['Cosplay', '#6A32A2'],
    'Asian Porn': ['亚洲', '#A23282'],
    Misc: ['杂项', '#777777'],
    Private: ['私有', '#777777'],
  };
  const LANGUAGE_LABELS = {
    chinese: '中文',
    japanese: '日文',
    english: '英文',
    korean: '韩文',
    spanish: '西班牙文',
    french: '法文',
    german: '德文',
    russian: '俄文',
    italian: '意大利文',
    portuguese: '葡萄牙文',
    polish: '波兰文',
    thai: '泰文',
    vietnamese: '越南文',
    dutch: '荷兰文',
    ukrainian: '乌克兰文',
  };
  const NAMESPACES = [
    ['language', '语言'],
    ['parody', '原作'],
    ['character', '角色'],
    ['artist', '作者'],
    ['group', '社团'],
    ['cosplayer', 'Coser'],
    ['female', '女性'],
    ['male', '男性'],
    ['mixed', '混合'],
    ['other', '其他'],
    ['reclass', '重分类'],
    ['temp', '临时'],
  ];

  function normalizeHost(origin) {
    return String(origin || '').replace(/\/+$/, '') + '/';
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

  async function readCookies(ctx, origin) {
    try {
      const raw = await ctx.cookies.get(normalizeHost(origin));
      if (typeof raw === 'string') return parseCookieHeader(raw);
      if (raw && typeof raw === 'object') return raw;
    } catch (_) {}
    return {};
  }

  async function writeCookies(ctx, origin, values) {
    const target = normalizeHost(origin);
    for (const key of Object.keys(values || {})) {
      const val = values[key];
      if (val === undefined || val === null || val === '') continue;
      await ctx.cookies.set(target, key + '=' + String(val));
    }
  }

  function isValidIgneous(val) {
    const s = String(val || '').trim();
    return Boolean(s) && s !== 'mystery' && s !== 'expired';
  }

  function makeRateLimiter(interval) {
    let last = 0;
    let chain = Promise.resolve();
    return function wait() {
      const run = chain.then(async () => {
        const delay = last + interval - Date.now();
        if (delay > 0 && typeof setTimeout === 'function') {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        last = Date.now();
      });
      chain = run.catch(() => {});
      return run;
    };
  }

  function unescapeHtml(text) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return String(text || '').replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#[xX][0-9a-fA-F]+);/g, (_, entity) => {
      if (entity[0] !== '#') return named[entity];
      const code = entity[1].toLowerCase() === 'x'
        ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code) : '\ufffd';
    });
  }

  function toFloat(value) {
    if (value === undefined || value === null) return null;
    const n = parseFloat(String(value).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  function formatDate(value) {
    let n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return String(value || '');
    if (n < 1e11) n *= 1000;
    const d = new Date(n);
    const pad = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function attrOf(node, name) {
    if (!node || typeof node.attr !== 'function') return '';
    return node.attr(name);
  }

  function hasAttr(node, name) {
    if (!node) return false;
    const raw = node.__raw;
    if (raw && raw.a && Object.prototype.hasOwnProperty.call(raw.a, String(name).toLowerCase())) return true;
    return String(attrOf(node, name) || '') !== '';
  }

  function textOf(node) {
    return node && typeof node.text === 'function' ? node.text() : '';
  }

  function htmlToText(html) {
    let s = String(html || '');
    s = s.replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    s = unescapeHtml(s);
    return s.replace(/\r/g, '').split('\n')
      .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
      .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function normalizeCategories(raw) {
    const list = Array.isArray(raw)
      ? raw
      : (raw === undefined || raw === null ? [] : String(raw).split(','));
    const out = [];
    for (const entry of list) {
      const name = String(entry || '').trim();
      if (!name || name === '[]' || name.toLowerCase() === 'all') continue;
      if (Object.prototype.hasOwnProperty.call(CATEGORY_BITS, name) && out.indexOf(name) < 0) {
        out.push(name);
      }
    }
    return out;
  }

  function isTruthyFlag(raw) {
    return raw === true || raw === 1 || raw === '1' || raw === 'true' || raw === 'on';
  }

  function minimumRating(filters) {
    const raw = filters ? filters.minRating : undefined;
    if (raw === undefined || raw === null || raw === '' || raw === 0 || raw === '0') return 0;
    const rating = Number(raw);
    if (!Number.isFinite(rating) || rating < 0 || rating > 5) throw Jmlis.error('CONFIG', '筛选参数无效');
    return rating;
  }

  function isHostCompatibleImageUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ''));
      const host = String(u.hostname || '').toLowerCase();
      if (!host) return false;
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
      if (host.indexOf(':') >= 0 || /^\[.*\]$/.test(host)) return false;
      return u.protocol === 'https:' && (u.port === '' || u.port === '443');
    } catch (_) {
      return false;
    }
  }

  function isCancelledError(err) {
    if (!err || err.code !== 'TIMEOUT') return false;
    return Boolean((err.extra && err.extra.cancelled) || /已取消/.test(String(err.message || '')));
  }

  function matchesColumn(meta, filters) {
    const f = filters || {};
    const categories = normalizeCategories(f.categories);
    if (categories.length && categories.indexOf(meta.category) < 0) return false;
    const lang = String(f.language || '').trim();
    if (lang && (meta.tags || []).indexOf('language:' + lang) < 0) return false;
    if (Number(meta.rating || 0) < minimumRating(f)) return false;
    const uploader = String(f.uploader || '').trim().toLowerCase();
    if (uploader && String(meta.uploader || '').toLowerCase() !== uploader) return false;
    if (isTruthyFlag(f.torrent) && Number(meta.torrentcount || 0) < 1) return false;
    return true;
  }

  function parseSinglePage(html) {
    const imgTag = /<img[^>]*\bid=["']?img["']?[^>]*>/i.exec(String(html || ''));
    let src = '';
    let width = null;
    let height = null;
    if (imgTag) {
      const srcM = /\bsrc=["']([^"']+)["']/i.exec(imgTag[0]);
      if (srcM) src = unescapeHtml(srcM[1]);
      const styleM = /\bstyle=["']([^"']*)["']/i.exec(imgTag[0]);
      if (styleM) {
        const w = /width:\s*(\d+)px/i.exec(styleM[1]);
        const h = /height:\s*(\d+)px/i.exec(styleM[1]);
        if (w) width = Number(w[1]);
        if (h) height = Number(h[1]);
      }
    }
    const nl = /nl\('([^']+)'\)/.exec(String(html || ''));
    const showkey = /showkey\s*=\s*["']([^"']+)["']/.exec(String(html || ''));
    const fullImgM = /<a[^>]*\bhref=["']([^"']*\/fullimg(?:\.php|\/)[^"']*)["']/i.exec(String(html || ''));
    return {
      url: src,
      fullimg: fullImgM ? unescapeHtml(fullImgM[1]) : '',
      width,
      height,
      nl: nl ? nl[1] : null,
      showkey: showkey ? showkey[1] : null,
    };
  }

  function parseListing(html) {
    const text = String(html || '');
    const seen = new Set();
    const pairs = [];
    const re = /\/g\/(\d+)\/([0-9a-f]{10})/g;
    let m;
    while ((m = re.exec(text))) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        pairs.push([Number(m[1]), m[2]]);
      }
    }
    const next = /id="unext"\s+href="[^"]*?(?:[?&]|&amp;)next=(\d+)/.exec(text);
    const found = /Found(?: about)? ([\d,]+) results?/.exec(text);
    return {
      pairs,
      next: next ? next[1] : null,
      total: found ? parseInt(found[1].replace(/,/g, ''), 10) : null,
    };
  }

  function tagGroups(tags) {
    const groups = {};
    for (const raw of tags || []) {
      const t = String(raw);
      const idx = t.indexOf(':');
      const ns = idx > 0 ? t.slice(0, idx) : 'misc';
      const name = idx > 0 ? t.slice(idx + 1) : t;
      (groups[ns] = groups[ns] || []).push(name);
    }
    return groups;
  }

  function thumb(raw, base) {
    const s = String(raw || '');
    if (base === RESTRICTED_ORIGIN) return s;
    return s.replace('s.exhentai.org', 'ehgt.org');
  }

  function toItem(meta, base) {
    const groups = tagGroups(meta.tags);
    const languages = groups.language || [];
    let lang = '';
    for (const value of languages) {
      if (value !== 'translated' && value !== 'rewrite') { lang = value; break; }
    }
    const cat = CATEGORY_LABELS[meta.category] || [meta.category || '', '#777777'];
    const rating = toFloat(meta.rating);
    const uploader = unescapeHtml(meta.uploader || '');
    const favCount = Number(meta.favcount) || 0;
    const ratingCount = Number(meta.rating_count) || 0;
    const authorSearch = uploader
      ? { keyword: 'uploader:"' + uploader.replace(/["\\]/g, '') + '"' }
      : undefined;
    return {
      // Keep the origin with every list item so a site setting change does not re-resolve an old id.
      id: base + '/g/' + meta.gid + '/' + meta.token + '/',
      title: unescapeHtml(meta.title),
      subtitle: unescapeHtml(meta.title_jpn || ''),
      authors: (groups.artist || []).concat(groups.group || []),
      uploader,
      authorSearch,
      cover: thumb(meta.thumb, base),
      pages: Number(meta.filecount) || 0,
      rating,
      likes: favCount > 0 ? String(favCount) : undefined,
      stats: (favCount > 0 || ratingCount > 0)
        ? {
            bookmarks: favCount > 0 ? favCount : undefined,
            likes: favCount > 0 ? favCount : undefined,
            ratingCount: ratingCount > 0 ? ratingCount : undefined,
          }
        : undefined,
      badge: rating !== null && rating > 0 ? '★' + rating.toFixed(2) : '',
      language: LANGUAGE_LABELS[lang] || lang,
      category: cat[0],
      badgeColor: cat[1],
      uploaded: formatDate(meta.posted),
      tags: (meta.tags || []).map(String),
      url: base + '/g/' + meta.gid + '/' + meta.token + '/',
    };
  }

  function extractSuggestionQuery(rawKeyword) {
    const quoted = /(?:^|\s)(-?(?:[a-z]+:)?"[^"]*"?\$?)$/i.exec(rawKeyword);
    if (quoted && quoted[1]) {
      const token = quoted[1];
      const start = rawKeyword.length - token.length;
      const negative = token.charAt(0) === '-';
      const text = token.replace(/^-/, '').replace(/["$]/g, '').trim();
      return { start, negative, text, fallbackText: '' };
    }
    const parts = rawKeyword.split(/\s+/);
    const last = parts[parts.length - 1] || '';
    if (!last) return null;
    if (last.indexOf(':') >= 0) {
      const start = rawKeyword.length - last.length;
      const negative = last.charAt(0) === '-';
      const text = last.replace(/^-/, '').replace(/["$]/g, '').trim();
      return { start, negative, text, fallbackText: '' };
    }
    // 支持未加引号的 ns:multi word 输入（例如 female:big breasts）
    let nsIdx = -1;
    for (let i = parts.length - 2; i >= 0 && i >= parts.length - 3; i--) {
      if (/^-?[a-z]+:[^\s:"]+$/i.test(parts[i])) {
        nsIdx = i;
        break;
      }
      if (parts[i].indexOf(':') >= 0 || parts[i].indexOf('"') >= 0) break;
    }
    if (nsIdx >= 0) {
      const joined = parts.slice(nsIdx).join(' ');
      const start = rawKeyword.length - joined.length;
      const negative = joined.charAt(0) === '-';
      const text = joined.replace(/^-/, '').replace(/["$]/g, '').trim();
      const fbNegative = last.charAt(0) === '-';
      const fbText = last.replace(/^-/, '').replace(/["$]/g, '').trim();
      return {
        start,
        negative,
        text,
        fallbackStart: rawKeyword.length - last.length,
        fallbackNegative: fbNegative,
        fallbackText: fbText,
      };
    }
    const start = rawKeyword.length - last.length;
    const negative = last.charAt(0) === '-';
    const text = last.replace(/^-/, '').replace(/["$]/g, '').trim();
    return { start, negative, text, fallbackText: '' };
  }

  function parseTagSuggestionsBody(rawBody) {
    let data = null;
    try { data = JSON.parse(String(rawBody || '')); } catch (_) { return []; }
    if (!data || !data.tags || typeof data.tags !== 'object') return [];
    const list = Array.isArray(data.tags) ? data.tags : Object.values(data.tags);
    return list
      .filter((t) => t && typeof t.ns === 'string' && typeof t.tn === 'string')
      .slice(0, 10);
  }

  async function favoriteForm(ctx, url) {
    const doc = await Jmlis.html.parse(await ctx.page(url.href));
    let form = null;
    for (const candidate of doc.select('form')) {
      if (candidate.selectFirst('select[name="favcat"], input[name="favcat"]')) {
        form = candidate;
        break;
      }
    }
    if (!form) throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
    const choices = form.select('select[name="favcat"] option, input[name="favcat"]');
    let selected = null;
    for (const item of choices) {
      if (hasAttr(item, 'selected') || hasAttr(item, 'checked')) { selected = item; break; }
    }
    return {
      form,
      values: choices.map((item) => attrOf(item, 'value')),
      selected: selected ? attrOf(selected, 'value') : undefined,
    };
  }

  async function favoriteListing(ctx, params) {
    const base = await ctx.siteBase();
    await ctx.ensureNoWarning(base);
    const html = await ctx.page(base + '/favorites.php', params);
    const doc = await Jmlis.html.parse(html);
    const names = new Map();
    const counts = new Map();
    for (const entry of doc.select('.fp, a[href*="favorites.php?favcat="], select[name="favcat"] option')) {
      const link = attrOf(entry, 'href') || attrOf(entry, 'onclick') || '';
      let id = attrOf(entry, 'value');
      if (!id) {
        const m = /[?&]favcat=(\d)(?!\d)/.exec(link);
        if (m) id = m[1];
      }
      if (!/^\d$/.test(id || '')) continue;
      const labels = entry.select('div');
      const target = labels.length ? labels[labels.length - 1] : entry;
      const name = textOf(target).trim();
      if (name && !names.has(id)) names.set(id, name);
      if (labels.length >= 2 && !counts.has(id)) {
        const maybeCount = textOf(labels[labels.length - 2]).trim();
        if (/^\d+$/.test(maybeCount)) counts.set(id, Number(maybeCount));
      }
    }
    if (!names.size) {
      if (/\blog[ -]?in\b|logged in|sign in/i.test(html)) throw Jmlis.error('LOGIN_REQUIRED', '请先登录');
      throw Jmlis.error('PARSE', '原站互动数据无效');
    }
    const folders = Array.from(names, ([id, name]) => {
      const item = { id, name };
      if (counts.has(id)) item.count = counts.get(id);
      return item;
    });
    return { base, html, doc, folders };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'ehentai',
    name: 'E-Hentai',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'doujin',
    language: 'multi',
    color: '#9C2A2A',
    description: '历史最悠久的画廊站，标签体系完善；登录后可切换里站 ExHentai，支持排行榜、标签搜索、原图解析、评论与收藏',
    homepage: PUBLIC_ORIGIN,
    domains: ['e-hentai.org', 'exhentai.org', 'api.e-hentai.org', 'forums.e-hentai.org', 'ehgt.org'],
    imageHeaders: { Referer: PUBLIC_ORIGIN + '/' },
    network: { mode: 'native', vpnHint: true },
    linkPatterns: ['(?:e-hentai|exhentai)\\.org/g/(\\d+/[0-9a-f]{10})'],
    idPattern: '^(\\d+)[_/ ]([0-9a-f]{10})/?$',
    account: {
      type: 'cookies',
      loginUrl: 'https://forums.e-hentai.org/index.php?act=Login&CODE=00',
      cookieUrl: PUBLIC_ORIGIN + '/',
      requiredCookies: [COOKIE_MEMBER, COOKIE_PASS],
    },
    settings: [
      {
        key: 'site',
        type: 'select',
        label: '站点',
        description: '里站 ExHentai 需要登录且账号有访问权限',
        default: 'e-hentai',
        options: [
          { value: 'e-hentai', label: 'E-Hentai（表站）' },
          { value: 'exhentai', label: 'ExHentai（里站）' },
        ],
      },
      {
        key: 'interval',
        type: 'select',
        label: '请求间隔',
        description: '间隔过短容易被临时封禁 IP',
        default: '400',
        options: [
          { value: '200', label: '0.2 秒（激进）' },
          { value: '400', label: '0.4 秒（推荐）' },
          { value: '800', label: '0.8 秒（保守）' },
        ],
      },
      {
        key: 'originalImage',
        type: 'switch',
        label: '优先原图',
        description: '开启后优先解析单页 fullimg 原图链接（可能消耗更多配额与流量），失败自动回退普通大图',
        default: false,
      },
    ],
    defaultFeed: 'toplist',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'category', label: '全部', options: browseFilters, layout: 'grid', pagination: 'paged' },
      { key: 'latest', label: '最新', options: browseFilters, layout: 'grid', pagination: 'paged' },
      { key: 'popular', label: '当前热门', options: columnFilters, layout: 'grid', pagination: 'paged' },
      { key: 'toplist', label: '排行榜', options: columnFilters.concat([rankingPeriod]), layout: 'grid', pagination: 'paged' },
    ],
    searchHint: '支持标签语法：female:"big breasts$"、artist:xxx、language:chinese、uploader:xxx',
    searchFilters: browseFilters,

    init() {
      this._galleries = Jmlis.utils.lruMap(30);
      this._showkeys = Jmlis.utils.lruMap(30);
      this._showkeyRequests = new Map();
      this._nls = Jmlis.utils.lruMap(500);
      this._nwSet = new Set();
      this._exBootstrapMember = null;
      this._throttleFn = null;
      this._throttleInterval = 0;
      this._ensure();
    },

    onSettingsChanged() {
      this._exBootstrapMember = null;
      this._throttleFn = null;
      this._throttleInterval = 0;
      this._ensure();
    },

    _ensure() {
      const interval = Number(this.settings && this.settings.interval) || 400;
      if (!this._throttleFn || this._throttleInterval !== interval) {
        this._throttleFn = makeRateLimiter(interval);
        this._throttleInterval = interval;
      }
      if (!this._galleries) this._galleries = Jmlis.utils.lruMap(30);
      if (!this._showkeys) this._showkeys = Jmlis.utils.lruMap(30);
      if (!this._showkeyRequests) this._showkeyRequests = new Map();
      if (!this._nls) this._nls = Jmlis.utils.lruMap(500);
      if (!this._nwSet) this._nwSet = new Set();
      if (this._exBootstrapMember === undefined) this._exBootstrapMember = null;
    },

    async _throttle() {
      this._ensure();
      return this._throttleFn();
    },

    async memberCookies() {
      for (const host of COOKIE_HOSTS) {
        const cookies = await readCookies(this, host);
        if (cookies[COOKIE_MEMBER] && cookies[COOKIE_PASS]) return cookies;
      }
      return null;
    },

    async siteBase(requested) {
      this._ensure();
      const wantEx = requested === RESTRICTED_ORIGIN
        || (!requested && (this.settings && this.settings.site) === 'exhentai');
      if (!wantEx) return PUBLIC_ORIGIN;

      let exCookies = await readCookies(this, RESTRICTED_ORIGIN);
      const member = await this.memberCookies();
      if (member) {
        const needMemberSync = !exCookies[COOKIE_MEMBER]
          || !exCookies[COOKIE_PASS]
          || exCookies[COOKIE_MEMBER] !== member[COOKIE_MEMBER]
          || (isValidIgneous(member[COOKIE_IGNEOUS]) && !isValidIgneous(exCookies[COOKIE_IGNEOUS]));
        if (needMemberSync) {
          const toWrite = {};
          toWrite[COOKIE_MEMBER] = member[COOKIE_MEMBER];
          toWrite[COOKIE_PASS] = member[COOKIE_PASS];
          if (isValidIgneous(member[COOKIE_IGNEOUS])) {
            toWrite[COOKIE_IGNEOUS] = member[COOKIE_IGNEOUS];
          }
          await writeCookies(this, RESTRICTED_ORIGIN, toWrite);
          exCookies = await readCookies(this, RESTRICTED_ORIGIN);
        }
        if (!isValidIgneous(exCookies[COOKIE_IGNEOUS]) && this._exBootstrapMember !== member[COOKIE_MEMBER]) {
          this._exBootstrapMember = member[COOKIE_MEMBER];
          try {
            await this._throttle();
            await this.http.get(RESTRICTED_ORIGIN + '/', { retries: 1 });
          } catch (_) {}
          exCookies = await readCookies(this, RESTRICTED_ORIGIN);
        }
      }

      if (
        member
        && exCookies[COOKIE_MEMBER] === member[COOKIE_MEMBER]
        && exCookies[COOKIE_PASS]
        && isValidIgneous(exCookies[COOKIE_IGNEOUS])
      ) {
        return RESTRICTED_ORIGIN;
      }
      if (!requested && (this.settings && this.settings.site) === 'exhentai') {
        throw Jmlis.error(
          'LOGIN_REQUIRED',
          '无法访问里站 ExHentai：请确认已登录且账号拥有里站权限，或在插件设置中切换回表站 E-Hentai'
        );
      }
      return PUBLIC_ORIGIN;
    },

    apiUrl(base) {
      return base === RESTRICTED_ORIGIN ? base + '/api.php' : PUBLIC_API;
    },

    checkResponse(res) {
      const status = Number(res && res.status) || 0;
      const headers = (res && res.headers && typeof res.headers === 'object') ? res.headers : {};
      const contentType = String(headers['content-type'] || headers['Content-Type'] || '').toLowerCase();
      const body = String((res && res.body) || '');
      if (body.indexOf('Your IP address has been temporarily banned') >= 0) {
        throw Jmlis.error('BLOCKED', 'IP 被 E-Hentai 临时封禁，请稍后再试或更换网络');
      }
      if (status === 404 || /Key missing, or incorrect key provided|This gallery has been removed/.test(body)) {
        throw Jmlis.error('NOT_FOUND', '画廊不存在或已被删除');
      }
      if (status < 200 || status >= 300) {
        throw Jmlis.error('HTTP', 'HTTP ' + status, { statusCode: status });
      }
      const head6 = body.slice(0, 6);
      if (contentType.indexOf('image/') === 0 || head6 === 'GIF89a' || head6 === 'GIF87a' || !body.trim()) {
        throw Jmlis.error('LOGIN_REQUIRED', 'ExHentai 返回空页面或受限图（Sad Panda）：请先登录，或确认账号拥有里站权限');
      }
      return body;
    },

    async page(url, params, headers) {
      await this._throttle();
      const opts = {};
      if (params) opts.params = params;
      if (headers) opts.headers = headers;
      const res = await this.http.get(url, opts);
      return this.checkResponse(res);
    },

    async ensureNoWarning(base) {
      this._ensure();
      if (this._nwSet.has(base)) return;
      await writeCookies(this, base, { nw: '1' });
      this._nwSet.add(base);
    },

    parseListing(html) {
      return parseListing(html);
    },

    async gdata(pairs, base) {
      const out = [];
      for (let i = 0; i < pairs.length; i += 25) {
        await this._throttle();
        const res = await this.http.post(this.apiUrl(base), {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'gdata', gidlist: pairs.slice(i, i + 25), namespace: 1 }),
        });
        const body = this.checkResponse(res);
        let data;
        try { data = JSON.parse(body); } catch (_) { throw Jmlis.error('PARSE', '媒体数据无效'); }
        for (const meta of data.gmetadata || []) if (!meta.error) out.push(meta);
      }
      const order = new Map(pairs.map((pair, i) => [pair[0], i]));
      return out.sort((a, b) => order.get(a.gid) - order.get(b.gid));
    },

    thumb(url, base) {
      return thumb(url, base);
    },

    tagGroups(tags) {
      return tagGroups(tags);
    },

    toItem(meta, base) {
      return toItem(meta, base);
    },

    async listPage(base, path, params, page, filters) {
      const targetOrigin = path === '/toplist.php' ? PUBLIC_ORIGIN : base;
      const url = targetOrigin + path;
      await this.ensureNoWarning(targetOrigin);
      const listing = parseListing(await this.page(url, params));
      const metas = await this.gdata(listing.pairs, base);
      const selected = filters ? metas.filter((m) => matchesColumn(m, filters)) : metas;
      return {
        items: selected.map((m) => toItem(m, base)),
        page,
        // 游标分页列表不返回 totalPages，避免分页栏出现无法直接跳转的页码按钮。
        totalPages: null,
        total: filters ? null : listing.total,
        hasNext: !!listing.next || (path === '/toplist.php' && listing.pairs.length > 0 && page < 200),
        cursor: listing.next,
      };
    },

    async feed(feedKey, req) {
      const request = req || {};
      this._ensure();
      if (feedKey === 'category') {
        return this.search({ keyword: '', page: request.page, cursor: request.cursor, filters: request.options || {}, common: request.common });
      }
      const page = Math.max(1, request.page || 1);
      if (feedKey === 'popular') {
        const res = await this.listPage(await this.siteBase(), '/popular', null, 1, request.options || {});
        return Object.assign(res, { hasNext: false, cursor: null, totalPages: 1 });
      }
      if (feedKey === 'toplist') {
        const tl = (request.options && request.options.period) || '15';
        const params = { tl };
        if (page > 1) params.p = String(page - 1);
        const res = await this.listPage(await this.siteBase(), '/toplist.php', params, page, request.options || {});
        return Object.assign(res, { hasNext: res.hasNext && page < 200, cursor: null, totalPages: 200 });
      }
      return this.search({ keyword: '', page, cursor: request.cursor, filters: request.options || {}, common: request.common });
    },

    searchParams(req) {
      const request = req || {};
      const f = request.filters || {};
      const common = request.common || {};
      const pages = common.pages || f.pages || {};
      const params = {};
      const words = [String(request.keyword || '').trim()];
      const lang = String(f.language || '').trim();
      if (lang && !/language:/i.test(words[0])) words.push('language:' + lang);
      const uploader = String(f.uploader || '').trim().replace(/["\\]/g, '');
      if (uploader) words.push('uploader:"' + uploader + '"');
      const search = words.filter(Boolean).join(' ');
      if (search) params.f_search = search;
      const cats = normalizeCategories(f.categories);
      if (cats.length) {
        let mask = 1023;
        for (const c of cats) mask &= ~(CATEGORY_BITS[c] || 0);
        if (mask < 1023) params.f_cats = String(mask);
      }
      const rating = minimumRating(f);
      if (rating >= 2) {
        params.advsearch = '1';
        params.f_srdd = String(Math.floor(Math.min(rating, 5)));
      }
      for (const pair of [['min', 'f_spf'], ['max', 'f_spt']]) {
        if (pages[pair[0]] !== undefined) {
          params.advsearch = '1';
          params[pair[1]] = String(pages[pair[0]]);
        }
      }
      for (const pair of [['torrent', 'f_sto'], ['expunged', 'f_sh'],
        ['disableLanguage', 'f_sfl'], ['disableUploader', 'f_sfu'], ['disableTags', 'f_sft']]) {
        if (isTruthyFlag(f[pair[0]])) {
          params.advsearch = '1';
          params[pair[1]] = 'on';
        }
      }
      return params;
    },

    async searchSuggestions(keyword) {
      this._ensure();
      const rawKeyword = String(keyword || '').trim();
      if (!rawKeyword) return [];
      const extracted = extractSuggestionQuery(rawKeyword);
      if (!extracted || extracted.text.length < 2) return [];

      const fetchList = async (queryText) => {
        await this._throttle();
        const res = await this.http.post(this.apiUrl(await this.siteBase()), {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'tagsuggest', text: queryText }),
        });
        if (!res || Number(res.status) < 200 || Number(res.status) >= 300) {
          const status = res ? res.status : 0;
          throw Jmlis.error('HTTP', 'HTTP ' + status, { statusCode: status });
        }
        return parseTagSuggestionsBody(res.body);
      };

      let tags = await fetchList(extracted.text);
      let start = extracted.start;
      let negative = extracted.negative;
      if (!tags.length && extracted.fallbackText && extracted.fallbackText.length >= 2) {
        tags = await fetchList(extracted.fallbackText);
        start = extracted.fallbackStart;
        negative = extracted.fallbackNegative;
      }
      return tags.map((t) => ({
        appendable: true,
        keyword: rawKeyword.slice(0, start) + (negative ? '-' : '') + t.ns + ':"' + t.tn + '$"',
        label: t.ns + ':' + t.tn,
        subtitle: '',
      }));
    },

    async search(req) {
      const request = req || {};
      this._ensure();
      const page = Math.max(1, request.page || 1);
      const params = this.searchParams(request);
      if (page > 1 && !request.cursor) throw Jmlis.error('UNSUPPORTED', 'E-Hentai 只能按顺序翻页');
      if (request.cursor) params.next = String(request.cursor);
      const minimum = minimumRating(request.filters);
      const localRating = minimum > 0 && (minimum < 2 || !Number.isInteger(minimum));
      return this.listPage(await this.siteBase(), '/', params, page, localRating ? { minRating: minimum } : null);
    },

    contentUrl(value) {
      try {
        const url = new URL(String(value));
        if (['https:', 'http:'].indexOf(url.protocol) < 0 || url.username || url.password || url.port) return null;
        if (['e-hentai.org', 'exhentai.org'].indexOf(url.hostname) < 0) return null;
        url.protocol = 'https:';
        return url;
      } catch (_) { return null; }
    },

    async comments(workId, req) {
      const request = req || {};
      if (request.parentId || Number(request.page) > 1) return { items: [], hasNext: false };
      const parts = await this.splitId(workId);
      const gid = parts[0];
      const token = parts[1];
      const base = parts[2];
      const url = base + '/g/' + gid + '/' + token + '/';
      await this.ensureNoWarning(base);
      const doc = await Jmlis.html.parse(await this.page(url, { hc: '1' }));
      if (!doc.selectFirst('#cdiv')) throw Jmlis.error('PARSE', '评论数据无效');
      const items = [];
      for (const row of doc.select('#cdiv .c1')) {
        const content = row.selectFirst('.c6');
        const author = row.selectFirst('.c3 a');
        const idSource = attrOf(content, 'id') || attrOf(row, 'id') || '';
        const idMatch = /\d+/.exec(idSource);
        const commentId = idMatch ? idMatch[0] : '';
        if (!commentId || !content) throw Jmlis.error('PARSE', '评论数据无效');
        const score = textOf(row.selectFirst('.c5'));
        const dateText = textOf(row.selectFirst('.c3'));
        const likeMatch = /-?\d+/.exec(score);
        const body = htmlToText(content.innerHtml());
        if (!body.length) continue;
        let authorName = textOf(author).trim();
        if (!authorName) {
          const byMatch = /\bby:\s*([^|]+)$/i.exec(dateText);
          authorName = byMatch ? byMatch[1].trim() : '';
        }
        items.push({
          id: commentId,
          author: { name: authorName || '匿名', url: attrOf(author, 'href') },
          body,
          date: dateText.replace(/Posted on\s*/i, '').split(' by:')[0].trim(),
          likes: likeMatch ? (Number(likeMatch[0]) || 0) : 0,
        });
      }
      return { items, hasNext: false };
    },

    async splitId(id) {
      const url = this.contentUrl(id);
      const m = url
        ? /^\/g\/(\d+)\/([0-9a-f]{10})\/?$/.exec(url.pathname)
        : /^(\d+)[_/ ]([0-9a-f]{10})\/?$/.exec(String(id));
      if (!m) throw Jmlis.error('NOT_FOUND', '无效的画廊 ID：' + id);
      return [Number(m[1]), m[2], await this.siteBase(url ? url.origin : undefined)];
    },

    async parseGalleryPage(html, gid, base) {
      const doc = await Jmlis.html.parse(html);
      const entries = [];
      for (const a of doc.select('#gdt a')) {
        const rawHref = attrOf(a, 'href') || '';
        const m = new RegExp('/s/[0-9a-f]{10}/' + gid + '-(\\d+)').exec(rawHref);
        if (!m) continue;
        let href = rawHref;
        if (base) { try { href = new URL(rawHref, base).href; } catch (_) {} }
        const div = a.selectFirst('div[style]');
        const img = a.selectFirst('img');
        let thumbInfo = null;
        if (div) {
          const style = attrOf(div, 'style') || '';
          const urlM = /url\(([^)]+)\)/.exec(style);
          const w = /width:\s*(\d+)px/.exec(style);
          const h = /height:\s*(\d+)px/.exec(style);
          const pos = /\)\s*(-?\d+)(?:px)?\s+(-?\d+)(?:px)?/.exec(style);
          if (urlM) {
            thumbInfo = {
              url: urlM[1].replace(/^['"]|['"]$/g, ''),
              width: w ? Number(w[1]) : null,
              height: h ? Number(h[1]) : null,
              offsetX: pos ? -Number(pos[1]) : 0,
              offsetY: pos ? -Number(pos[2]) : 0,
            };
          }
        } else if (img) {
          thumbInfo = { url: attrOf(img, 'src') || '', width: null, height: null, offsetX: 0, offsetY: 0 };
        }
        entries.push({ index: Number(m[1]) - 1, link: href, thumb: thumbInfo });
      }
      const pageNums = doc.select('table.ptt td a')
        .map((a) => Number(textOf(a))).filter((n) => n > 0);
      let isFavorited = null;
      let favoriteFolderId = null;
      const uidMatch = /\bapiuid\s*=\s*(-?\d+)/.exec(String(html || ''));
      if (uidMatch && Number(uidMatch[1]) >= 0) {
        const favLink = doc.selectFirst('#favoritelink');
        const favLabel = textOf(favLink).trim();
        if (favLabel) {
          isFavorited = !/^Add to Favorites$/i.test(favLabel);
          if (isFavorited) {
            const favIcon = doc.selectFirst('#fav .i');
            const favStyle = attrOf(favIcon, 'style') || '';
            const posM = /background-position\s*:\s*0(?:px)?\s+-(\d+)(?:px)?/i.exec(favStyle);
            if (posM) {
              const idx = Math.round((Number(posM[1]) - 2) / 19);
              if (idx >= 0 && idx <= 9) favoriteFolderId = String(idx);
            }
          }
        }
      }
      return {
        entries,
        thumbPages: pageNums.length ? Math.max.apply(null, pageNums) : 1,
        doc,
        isFavorited,
        favoriteFolderId,
      };
    },

    async galleryPage(gid, token, p, base) {
      this._ensure();
      const key = base + '/' + gid + '/' + token;
      let state = this._galleries.get(key);
      if (!state) {
        state = {
          links: new Map(),
          thumbs: new Map(),
          loaded: new Set(),
          pending: new Map(),
          perPage: 0,
          thumbPages: 1,
          isFavorited: null,
          favoriteFolderId: null,
        };
        this._galleries.set(key, state);
      }
      if (state.loaded.has(p)) return state;

      const applyParsed = (parsed) => {
        for (const e of parsed.entries) {
          state.links.set(e.index, e.link);
          if (e.thumb) state.thumbs.set(e.index, e.thumb);
        }
        if (p === 0) {
          state.perPage = parsed.entries.length || 20;
          state.thumbPages = parsed.thumbPages;
          state.doc = parsed.doc;
          state.isFavorited = parsed.isFavorited;
          state.favoriteFolderId = parsed.favoriteFolderId;
        }
        state.loaded.add(p);
        return state;
      };

      const fetchNow = async () => {
        await this.ensureNoWarning(base);
        const html = await this.page(base + '/g/' + gid + '/' + token + '/', p ? { p: String(p) } : null);
        const parsed = await this.parseGalleryPage(html, gid, base);
        if (!parsed.entries.length) throw Jmlis.error('PARSE', '媒体数据无效');
        return applyParsed(parsed);
      };

      if (state.pending.has(p)) {
        try {
          return await state.pending.get(p);
        } catch (err) {
          // 共享请求可能因其他并发页的取消令牌而中止，当前调用用自己的令牌重拉一次。
          if (!isCancelledError(err)) throw err;
          return fetchNow();
        }
      }

      const task = fetchNow().finally(() => state.pending.delete(p));
      state.pending.set(p, task);
      return task;
    },

    async detail(workId) {
      this._ensure();
      const parts = await this.splitId(workId);
      const gid = parts[0];
      const token = parts[1];
      const base = parts[2];
      const results = await Promise.all([
        this.gdata([[gid, token]], base),
        this.galleryPage(gid, token, 0, base),
      ]);
      const metas = results[0];
      const state = results[1];
      const meta = metas[0];
      if (!meta) throw Jmlis.error('NOT_FOUND', '画廊不存在或已被删除');
      const item = toItem(meta, base);
      const groups = tagGroups(meta.tags);
      const known = new Set(NAMESPACES.map((pair) => pair[0]));
      const ordered = NAMESPACES.filter((pair) => groups[pair[0]]);
      for (const ns of Object.keys(groups)) {
        if (!known.has(ns)) ordered.push([ns, ns]);
      }
      const tags = ordered.map((pair) => {
        const ns = pair[0];
        const label = pair[1];
        return {
          namespace: ns,
          label,
          tags: groups[ns].map((name) => {
            const keyword = ns + ':"' + name + '$"';
            const searchTerm = /^[a-z]+$/.test(ns) && !/["\\$*%]/.test(name) ? keyword : undefined;
            return { name, keyword, searchTerm };
          }),
        };
      });
      const size = meta.filesize ? (meta.filesize / 1048576).toFixed(1) + ' MB' : '';
      const favCount = Number(meta.favcount) || 0;
      const ratingCount = Number(meta.rating_count) || 0;
      const summaryParts = [];
      if (item.rating !== null && item.rating > 0) {
        summaryParts.push('评分 ★' + item.rating.toFixed(2) + (ratingCount > 0 ? '（' + ratingCount + '人）' : ''));
      }
      if (favCount > 0) summaryParts.push('收藏 ' + favCount);
      if (size) summaryParts.push('体积 ' + size);
      if (item.language) summaryParts.push('语言 ' + item.language);
      if (meta.parent_gid) summaryParts.push('父画廊 ' + meta.parent_gid);
      if (meta.expunged) summaryParts.push('状态 已删除');
      const thumbs = [];
      for (let i = 0; i < state.perPage && i < item.pages; i++) thumbs.push(state.thumbs.get(i) || null);
      const uploader = unescapeHtml(meta.uploader || '');
      const authorSearch = uploader
        ? { keyword: 'uploader:"' + uploader.replace(/["\\]/g, '') + '"' }
        : undefined;
      return Object.assign(item, {
        // A public fallback must not change the history, favorite or download key.
        id: String(workId),
        url: base + '/g/' + gid + '/' + token + '/',
        authors: (groups.artist || []).concat(groups.group || []),
        uploader,
        authorSearch,
        likes: String(favCount),
        stats: {
          bookmarks: favCount > 0 ? favCount : undefined,
          likes: favCount > 0 ? favCount : undefined,
          ratingCount: ratingCount > 0 ? ratingCount : undefined,
        },
        description: summaryParts.join(' · '),
        size,
        parentGid: meta.parent_gid ? String(meta.parent_gid) : undefined,
        parentKey: meta.parent_key ? String(meta.parent_key) : undefined,
        expunged: !!meta.expunged,
        isFavorited: state.isFavorited,
        favoriteFolderId: state.favoriteFolderId,
        tagSearchMaxTerms: 5,
        tagSearchMaxLength: 200,
        tags,
        chapters: null,
        singleChapterId: String(workId),
        thumbnails: thumbs.filter(Boolean),
        thumbnailsTotal: item.pages,
      });
    },

    async chapter(workId) {
      const parts = await this.splitId(workId);
      const gid = parts[0];
      const token = parts[1];
      const base = parts[2];
      const state = await this.galleryPage(gid, token, 0, base);
      let lengthRow = null;
      for (const row of state.doc.select('#gdd tr')) {
        const label = textOf(row.selectFirst('.gdt1')).trim();
        if (/^Length:\s*$/.test(label)) { lengthRow = row; break; }
      }
      if (!lengthRow) throw Jmlis.error('PARSE', '媒体数据无效');
      const countText = textOf(lengthRow.selectFirst('.gdt2')).replace(/,/g, '');
      const countMatch = /(\d+)\s+pages?\b/.exec(countText);
      const count = countMatch ? Number(countMatch[1]) : 0;
      if (!count) throw Jmlis.error('NOT_FOUND', '画廊没有图片');
      const pages = [];
      for (let i = 0; i < count; i++) pages.push({ token: String(i) });
      return { pages };
    },

    async pageLink(gid, token, index, base) {
      const first = await this.galleryPage(gid, token, 0, base);
      if (!first.links.has(index)) {
        await this.galleryPage(gid, token, Math.floor(index / (first.perPage || 20)), base);
      }
      const link = first.links.get(index);
      if (!link) throw Jmlis.error('NOT_FOUND', '找不到第 ' + (index + 1) + ' 页');
      return link;
    },

    async resolveImage(req) {
      const request = req || {};
      this._ensure();
      const workRef = request.workId || request.id || request.chapterId;
      const parts = await this.splitId(workRef);
      const gid = parts[0];
      const token = parts[1];
      const base = parts[2];
      const index = Number(request.token !== undefined ? request.token : request.index);
      const link = await this.pageLink(gid, token, index, base);
      const galleryKey = base + '/' + gid + '/' + token;
      const nlKey = galleryKey + '-' + index;
      const pageHeaders = { Referer: base + '/g/' + gid + '/' + token + '/' };
      const firstState = this._galleries.get(galleryKey);
      let result;

      // 首批并发页共享一次 showkey 初始化，后续直接使用 showpage API。
      if (!this._showkeys.has(galleryKey) && !(Number(request.retry) > 0)) {
        let isInitiator = false;
        if (!this._showkeyRequests.has(galleryKey)) {
          isInitiator = true;
          this._showkeyRequests.set(galleryKey, (async () => {
            const parsed = parseSinglePage(await this.page(link, null, pageHeaders));
            if (parsed.showkey) this._showkeys.set(galleryKey, parsed.showkey);
            return { index, parsed };
          })().finally(() => this._showkeyRequests.delete(galleryKey)));
        }
        try {
          const initial = await this._showkeyRequests.get(galleryKey);
          if (initial.index === index) result = initial.parsed;
        } catch (err) {
          if (isInitiator) throw err;
          // 非发起者不因发起者被取消而连带失败，回退为自身请求。
          result = parseSinglePage(await this.page(link, null, pageHeaders));
        }
      }

      const showkey = this._showkeys.get(galleryKey);
      if (Number(request.retry) > 0 && this._nls.get(nlKey)) {
        result = parseSinglePage(await this.page(link, { nl: this._nls.get(nlKey) }, pageHeaders));
      } else if (!result && showkey) {
        await this._throttle();
        const imgkeyMatch = /\/s\/([0-9a-f]{10})\//.exec(link);
        if (imgkeyMatch) {
          const imgkey = imgkeyMatch[1];
          const previous = (index > 0 && firstState && firstState.links.get(index - 1)) || link;
          const res = await this.http.post(this.apiUrl(base), {
            headers: { 'Content-Type': 'application/json', Origin: base, Referer: previous },
            body: JSON.stringify({ method: 'showpage', gid, page: index + 1, imgkey, showkey }),
          });
          this.checkResponse(res);
          let data = null;
          try { data = JSON.parse(String((res && res.body) || '')); } catch (_) {}
          if (data && typeof data === 'object') {
            const parsed = parseSinglePage(String(data.i3 || '') + String(data.i6 || ''));
            if (parsed.url) {
              result = Object.assign(parsed, {
                width: Number(data.x) || null,
                height: Number(data.y) || null,
              });
            }
          }
        }
        if (!result) {
          // showkey 随会话失效；重新读取原图片页并更新 key。
          this._showkeys.delete(galleryKey);
          result = parseSinglePage(await this.page(link, null, pageHeaders));
        }
      } else if (!result) {
        result = parseSinglePage(await this.page(link, null, pageHeaders));
      }

      const checkAndCache = (cur) => {
        if (cur.showkey) this._showkeys.set(galleryKey, cur.showkey);
        if (cur.nl) this._nls.set(nlKey, cur.nl);
        if (!cur.url) throw Jmlis.error('PARSE', '第 ' + (index + 1) + ' 页没有图片');
        if (/\/509s?\.gif(?:[?#]|$)/i.test(cur.url)) {
          throw Jmlis.error('BLOCKED', 'E-Hentai 图片配额已用尽（509），请稍后再试或登录后重置配额');
        }
      };

      checkAndCache(result);

      // 宿主 SSRF 防护拦截非 HTTPS 或非 443 端口的图片节点，尝试用 nl 自动换节点最多 3 次。
      const triedNls = new Set();
      let tries = 0;
      while (!isHostCompatibleImageUrl(result.url) && result.nl && !triedNls.has(result.nl) && tries < 3) {
        const nextNl = result.nl;
        triedNls.add(nextNl);
        tries++;
        const nextResult = parseSinglePage(await this.page(link, { nl: nextNl }, pageHeaders));
        checkAndCache(nextResult);
        result = nextResult;
      }

      let finalUrl = result.url;
      if (this.settings && this.settings.originalImage && result.fullimg) {
        try {
          const fullUrl = new URL(result.fullimg, base).href;
          if (isHostCompatibleImageUrl(fullUrl)) {
            finalUrl = fullUrl;
          }
        } catch (_) {}
      }

      return {
        url: finalUrl,
        width: result.width,
        height: result.height,
        headers: { Referer: base + '/' },
        cacheKey: 'eh-' + gid + '-' + index,
      };
    },

    async favoriteFolders() {
      const listing = await favoriteListing(this, {});
      return listing.folders;
    },

    async favorites(req) {
      const request = req || {};
      this._ensure();
      let folder = null;
      if (request.folder !== undefined && request.folder !== null && request.folder !== '') {
        folder = String(request.folder);
      }
      let page = Math.max(1, Math.floor(Number(request.page) || 1));
      const cursor = request.cursor !== undefined && request.cursor !== null ? String(request.cursor) : null;
      const params = {};
      if (folder !== null) {
        if (folder !== 'all' && !/^\d$/.test(folder)) throw Jmlis.error('CONFIG', '原站互动数据无效');
        params.favcat = folder;
      }
      if (page > 1 && !cursor) throw Jmlis.error('UNSUPPORTED', 'E-Hentai 只能按顺序翻页');
      if (cursor !== null) {
        if (!/^\d+(?:-\d+)?$/.test(cursor)) throw Jmlis.error('CONFIG', '分页链接无效');
        params.next = cursor;
      }
      const listing = await favoriteListing(this, params);
      const base = listing.base;
      const html = listing.html;
      const doc = listing.doc;
      const folders = listing.folders;
      if (folder !== null && folder !== 'all' && !folders.some((row) => row.id === folder)) {
        throw Jmlis.error('PARSE', '原站互动数据无效');
      }
      const parsed = parseListing(html);
      const pairs = parsed.pairs;
      const linkEl = doc.selectFirst('#unext');
      const link = linkEl ? (attrOf(linkEl, 'href') || '') : '';
      let next = null;
      if (link) {
        try { next = new URL(link, base).searchParams.get('next'); } catch (_) { next = null; }
      }
      if (link && (!next || !/^\d+(?:-\d+)?$/.test(next) || next === cursor)) {
        throw Jmlis.error('PARSE', '分页链接无效');
      }
      const metas = await this.gdata(pairs, base);
      if (pairs.length && !metas.length) throw Jmlis.error('PARSE', '原站互动数据无效');
      return {
        items: metas.map((meta) => toItem(meta, base)),
        page,
        cursor: next,
        hasNext: !!next,
      };
    },

    async interaction(workId, req) {
      const request = req || {};
      this._ensure();
      if (request.type !== 'favorite') {
        throw Jmlis.error('UNSUPPORTED', '暂不支持该互动操作');
      }
      if (typeof request.value !== 'boolean') {
        throw Jmlis.error('CONFIG', '原站互动数据无效');
      }
      const folderArg = (request.folder !== undefined && request.folder !== null && request.folder !== '')
        ? String(request.folder)
        : null;
      if (folderArg !== null && !/^\d$/.test(folderArg)) {
        throw Jmlis.error('CONFIG', '原站互动数据无效');
      }

      const parts = await this.splitId(workId);
      const gid = parts[0];
      const token = parts[1];
      const base = parts[2];
      const galleryUrl = base + '/g/' + gid + '/' + token + '/';
      await this.ensureNoWarning(base);
      let html = await this.page(galleryUrl);
      const uid = /\bapiuid\s*=\s*(-?\d+)/.exec(html);
      const keyMatch = /\bapikey\s*=\s*["']([^"']+)["']/.exec(html);
      if (!uid || Number(uid[1]) < 0 || !keyMatch) throw Jmlis.error('LOGIN_REQUIRED', '请先登录');

      const readFavoriteState = async (sourceHtml) => {
        const doc = await Jmlis.html.parse(sourceHtml);
        const link = doc.selectFirst('#favoritelink');
        const label = textOf(link).trim();
        if (!label) return null;
        return !/^Add to Favorites$/i.test(label);
      };

      const currentFav = await readFavoriteState(html);
      if (currentFav === null) throw Jmlis.error('PARSE', '原站互动数据无效');
      if (!request.value && !currentFav) {
        return { ok: true, favorited: false };
      }
      if (request.value && currentFav && folderArg === null) {
        return { ok: true, favorited: true };
      }

      const popbase = /\bpopbase\s*=\s*["']([^"']+)["']/.exec(html);
      if (!popbase) throw Jmlis.error('PARSE', '原站互动数据无效');
      const url = new URL(popbase[1] + 'addfav', base);
      const formInfo = await favoriteForm(this, url);
      const form = formInfo.form;
      const values = formInfo.values;
      const selected = formInfo.selected;
      const action = new URL(attrOf(form, 'action') || url.href, url);
      let category;
      if (request.value) {
        if (folderArg !== null) category = folderArg;
        else {
          for (const value of values) if (/^\d$/.test(value)) { category = value; break; }
        }
      } else {
        category = 'favdel';
      }
      if (!category || values.indexOf(category) < 0) throw Jmlis.error('PARSE', '原站互动数据无效');
      if (request.value && currentFav && selected === category) {
        return { ok: true, favorited: true, folder: category };
      }
      const fields = {};
      for (const input of form.select('input[name], textarea[name]')) {
        const type = String(attrOf(input, 'type') || '').toLowerCase();
        if ((type === 'radio' || type === 'checkbox') && !hasAttr(input, 'checked')) continue;
        const name = attrOf(input, 'name');
        if (!name) continue;
        fields[name] = input.tag === 'textarea' ? input.rawText() : (attrOf(input, 'value') || '');
      }
      fields.favcat = category;
      const bodyParts = [];
      for (const name of Object.keys(fields)) {
        bodyParts.push(encodeURIComponent(name) + '=' + encodeURIComponent(fields[name]));
      }
      await this._throttle();
      const response = await this.http.post(action.href, {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: url.href },
        body: bodyParts.join('&'),
      });
      const status = Number(response && response.status) || 0;
      if (status < 200 || status >= 300) {
        throw Jmlis.error('HTTP', '原站操作失败 (HTTP ' + status + ')', { statusCode: status });
      }
      html = await this.page(galleryUrl);
      const savedFav = await readFavoriteState(html);
      if (savedFav === null || savedFav !== request.value) {
        throw Jmlis.error('PARSE', '原站收藏状态校验失败，请重试');
      }
      if (request.value && folderArg !== null) {
        const saved = await favoriteForm(this, url);
        if (saved.selected !== category) {
          throw Jmlis.error('PARSE', '原站收藏夹校验失败，请重试');
        }
        this._galleries.delete(base + '/' + gid + '/' + token);
        return { ok: true, favorited: true, folder: category };
      }
      this._galleries.delete(base + '/' + gid + '/' + token);
      return { ok: true, favorited: request.value };
    },

    async checkAccount() {
      const session = await this.memberCookies();
      if (!session) return { loggedIn: false };
      const exCookies = await readCookies(this, RESTRICTED_ORIGIN);
      const hasEx = exCookies[COOKIE_MEMBER] === session[COOKIE_MEMBER]
        && Boolean(exCookies[COOKIE_PASS])
        && isValidIgneous(exCookies[COOKIE_IGNEOUS]);
      return {
        loggedIn: true,
        username: '会员 ' + session[COOKIE_MEMBER] + (hasEx ? ' (含里站)' : ''),
      };
    },

    async logout() {
      this._ensure();
      for (const host of COOKIE_HOSTS) {
        for (const name of [COOKIE_MEMBER, COOKIE_PASS, COOKIE_IGNEOUS]) {
          try { await this.cookies.remove(normalizeHost(host), name); } catch (_) {}
        }
      }
      this._galleries.clear();
      this._showkeys.clear();
      this._showkeyRequests.clear();
      this._nls.clear();
      this._nwSet.clear();
      this._exBootstrapMember = null;
      return { ok: true };
    },
  });
})();
