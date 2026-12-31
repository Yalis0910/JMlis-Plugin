/*
 * Pixiv plugin for JMlis (apiVersion: 1).
 * Uses verified website JSON endpoints; supports illustrations, manga, ugoira (first frame) and novels.
 * Optional Cookie account (PHPSESSID) unlocks personalized recommendations, R-18, likes and bookmarks.
 */
(() => {
  const HOME = 'https://www.pixiv.net';
  const STORE_ACCOUNT = 'pixiv_account';
  const LOGIN_MSG = '请登录 Pixiv；Cookie 可能已过期，R-18 内容还需在站点开启显示权限';
  const PARSE_MSG = 'Pixiv 返回的数据无效，请稍后重试';
  const SESSION_RE = /^\d+_[A-Za-z0-9_-]+$/;
  const ID_RE = /^[1-9]\d{0,11}$/;

  const contentOption = {
    key: 'content',
    label: '作品类型',
    default: '@setting',
    options: [
      { value: '@setting', label: '跟随设置' },
      { value: 'manga', label: '漫画' },
      { value: 'illust', label: '插画' },
    ],
  };

  const ratingOption = {
    key: 'rating',
    label: '内容分级',
    default: 'all',
    options: [
      { value: 'all', label: '站点默认' },
      { value: 'safe', label: '全年龄' },
      { value: 'r18', label: 'R-18' },
    ],
  };

  function parseCookieHeader(header) {
    const out = {};
    for (const part of String(header || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      let val = part.slice(idx + 1).trim();
      try { val = decodeURIComponent(val); } catch (_) {}
      if (key) out[key] = val;
    }
    return out;
  }

  async function readCookies(ctx, url) {
    try {
      const raw = await ctx.cookies.get(url);
      if (typeof raw === 'string') return parseCookieHeader(raw);
      if (raw && typeof raw === 'object') return raw;
    } catch (_) {}
    return {};
  }

  function decodeEntities(text) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return String(text || '').replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#[xX][0-9a-fA-F]+);/g, (_, entity) => {
      if (entity[0] !== '#') return named[entity];
      const code = entity[1].toLowerCase() === 'x'
        ? parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : '\ufffd';
    });
  }

  function htmlToText(html) {
    let s = String(html || '');
    s = s.replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<\/(?:p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    s = decodeEntities(s);
    return s.replace(/\r/g, '')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function idValue(value) {
    const id = String(value == null ? '' : value);
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', 'Pixiv 作品编号无效');
    return id;
  }

  function parseWorkId(value) {
    const raw = String(value == null ? '' : value).trim();
    const novelPrefix = /^novel:([1-9]\d{0,11})$/.exec(raw);
    if (novelPrefix) return { isNovel: true, id: novelPrefix[1] };
    const novelLink = /novel\/show\.php\?[^#]*?id=([1-9]\d{0,11})/.exec(raw);
    if (novelLink) return { isNovel: true, id: novelLink[1] };
    if (ID_RE.test(raw)) return { isNovel: false, id: raw };
    throw Jmlis.error('NOT_FOUND', 'Pixiv 作品编号无效');
  }

  function extractTagTranslation(t) {
    const tr = t && t.translation;
    if (typeof tr === 'string') return tr.trim();
    if (tr && typeof tr === 'object') {
      const val = tr.zh || tr['zh-cn'] || tr['zh_cn'] || tr['zh-tw'] || tr.en || '';
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return '';
  }

  function safeImageUrl(value) {
    try {
      return value ? imageUrl(value) : '';
    } catch (_) {
      return '';
    }
  }

  function pageNumber(value) {
    const page = Number(value === undefined ? 1 : value);
    if (!Number.isSafeInteger(page) || page < 1) {
      throw Jmlis.error('CONFIG', 'Pixiv 筛选参数无效');
    }
    return page;
  }

  function choice(value, values, fallback) {
    const result = value === undefined || value === '' ? fallback : String(value);
    if (values.indexOf(result) < 0) {
      throw Jmlis.error('CONFIG', 'Pixiv 筛选参数无效');
    }
    return result;
  }

  function imageUrl(value) {
    const u = Jmlis.url.parse(String(value || ''));
    if (
      u &&
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.hash &&
      (!u.port || u.port === '443') &&
      (u.hostname === 'pximg.net' || u.hostname.endsWith('.pximg.net'))
    ) {
      return u.href;
    }
    throw Jmlis.error('PARSE', PARSE_MSG);
  }

  function workType(work) {
    return Number(work.illustType === undefined ? work.illust_type : work.illustType);
  }

  function ratingBadge(work) {
    const tags = Array.isArray(work.tags) ? work.tags : [];
    const rating = work.xRestrict === undefined
      ? (tags.indexOf('R-18G') >= 0 ? 2 : tags.indexOf('R-18') >= 0 ? 1 : 0)
      : Number(work.xRestrict);
    return rating === 2 ? 'R-18G' : rating === 1 ? 'R-18' : undefined;
  }

  function isVisible(work, content) {
    const t = workType(work);
    const typeOk = content === 'manga' ? t === 1 : (t === 0 || t === 2);
    return Boolean(
      work &&
      typeOk &&
      !work.isMasked &&
      !work.is_masked &&
      !work.isAdContainer &&
      /^\d+$/.test(String(work.id || work.illust_id || ''))
    );
  }

  function isAnyVisible(work) {
    const t = workType(work);
    return Boolean(
      work &&
      (t === 0 || t === 1 || t === 2) &&
      !work.isMasked &&
      !work.is_masked &&
      !work.isAdContainer &&
      /^\d+$/.test(String(work.id || work.illust_id || ''))
    );
  }

  function thumbnailList(bucket) {
    if (Array.isArray(bucket)) return bucket;
    if (bucket && typeof bucket === 'object') return Object.values(bucket);
    return [];
  }

  function orderByIds(works, ids) {
    const byId = new Map();
    for (const w of works) {
      const id = String((w && (w.id || w.illust_id)) || '');
      if (id && !byId.has(id)) byId.set(id, w);
    }
    const out = [];
    const used = new Set();
    for (const rawId of ids) {
      const id = String(rawId || '');
      if (id && !used.has(id) && byId.has(id)) {
        used.add(id);
        out.push(byId.get(id));
      }
    }
    for (const entry of byId.entries()) {
      if (!used.has(entry[0])) out.push(entry[1]);
    }
    return out;
  }

  function toItem(work, ranking) {
    const isRanking = Boolean(ranking);
    const t = workType(work);
    const author = String(work.userName || work.user_name || '');
    const authorHandle = work.userAccount
      ? String(work.userAccount)
      : (work.userId ? String(work.userId) : undefined);
    const avatarRaw = work.profileImageUrl || work.profile_img || '';
    const avatar = safeImageUrl(avatarRaw);
    const rawW = Number(work.width);
    const rawH = Number(work.height);
    const aspect = (rawW > 0 && rawH > 0)
      ? Math.max(0.25, Math.min(4.0, rawW / rawH))
      : (!isRanking ? 1 : null);
    const cover = imageUrl(work.url);
    const rb = ratingBadge(work);
    const badge = t === 2 ? (rb ? rb + ' · 动图' : '动图') : rb;
    const item = {
      id: idValue(work.id || work.illust_id),
      title: String(work.title || ''),
      subtitle: author,
      cover,
      authors: author ? [author] : [],
      author: author
        ? {
            name: author,
            handle: authorHandle,
            avatar: avatar || undefined,
            search: { keyword: author },
          }
        : undefined,
      coverAspect: aspect,
      detailLayout: 'gallery',
      media: [{ type: 'image', url: cover, preview: cover, aspect: aspect || undefined }],
      pages: Number(work.pageCount || work.illust_page_count) || 0,
      category: t === 1 ? '漫画' : t === 2 ? '动图' : '插画',
      badge,
      tags: Array.isArray(work.tags) ? work.tags.map(String) : [],
    };
    if (isRanking) {
      item.views = Number(work.view_count) || 0;
      item.stats = { views: item.views || undefined };
    }
    return item;
  }

  function toNovelItem(novel) {
    const id = idValue(novel.id);
    const author = String(novel.userName || '');
    const authorHandle = novel.userId ? String(novel.userId) : undefined;
    const avatar = safeImageUrl(novel.profileImageUrl || '');
    const cover = safeImageUrl(novel.url || '');
    const bookmarks = Number(novel.bookmarkCount) || 0;
    const item = {
      id: 'novel:' + id,
      mediaType: 'novel',
      title: String(novel.title || ''),
      subtitle: author || String(novel.seriesTitle || ''),
      cover: cover || undefined,
      authors: author ? [author] : [],
      author: author
        ? {
            name: author,
            handle: authorHandle,
            avatar: avatar || undefined,
            search: { keyword: author },
          }
        : undefined,
      category: '小说',
      badge: ratingBadge(novel),
      uploaded: novel.createDate || undefined,
      tags: Array.isArray(novel.tags) ? novel.tags.map(String) : [],
      likes: bookmarks > 0 ? String(bookmarks) : undefined,
      stats: bookmarks > 0 ? { bookmarks } : undefined,
    };
    return item;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'pixiv',
    name: 'Pixiv',
    version: '1.1.2',
    minAppVersion: '3.1.1',
    type: 'mixed',
    mediaTypes: ['comic', 'novel'],
    category: 'illustration',
    language: 'multi',
    color: '#0096FA',
    description: '插画、漫画、动图与小说社区，支持个性化推荐、排行、搜索、收藏夹和多页原图阅读',
    homepage: HOME,
    domains: ['pixiv.net', 'www.pixiv.net', 'accounts.pixiv.net', 'pximg.net', 'i.pximg.net', 's.pximg.net'],
    linkPatterns: [
      'pixiv\\.net/(?:[a-z]{2}/)?artworks/(\\d+)',
      'pixiv\\.net/(?:member_illust|i)\\.php\\?[^#]*?illust_id=(\\d+)',
      'pixiv\\.net/i/(\\d+)',
      'pixiv\\.net/(?:[a-z]{2}/)?artworks\\?[^#]*?illust_id=(\\d+)',
      'pixiv\\.net/(novel/show\\.php\\?[^#]*?id=\\d+)',
    ],
    idPattern: '^(?:pixiv)?((?:novel:)?[1-9]\\d{0,11})$',
    imageHeaders: { Referer: HOME + '/' },
    network: {
      mode: 'native',
      vpnHint: true,
      headers: {
        Referer: HOME + '/',
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      },
    },

    settings: [
      {
        key: 'content',
        type: 'select',
        label: '默认作品类型',
        default: 'manga',
        options: [
          { value: 'manga', label: '漫画' },
          { value: 'illust', label: '插画' },
        ],
      },
    ],

    account: {
      type: 'cookies',
      loginUrl: 'https://accounts.pixiv.net/login?return_to=https%3A%2F%2Fwww.pixiv.net%2F',
      cookieUrl: HOME + '/',
      requiredCookies: ['PHPSESSID'],
    },

    defaultFeed: 'recommended',
    layout: 'masonry',
    pagination: 'infinite',
    detailLayout: 'gallery',
    browseLayout: 'grid',
    feeds: [
      { key: 'recommended', label: '推荐', mediaType: 'comic', layout: 'masonry', pagination: 'infinite', detailLayout: 'gallery', options: [contentOption, ratingOption] },
      {
        key: 'ranking',
        label: '排行榜',
        mediaType: 'comic',
        layout: 'masonry',
        pagination: 'infinite',
        detailLayout: 'gallery',
        options: [
          contentOption,
          ratingOption,
          {
            key: 'period',
            label: '周期',
            default: 'daily',
            options: [
              { value: 'daily', label: '每日' },
              { value: 'weekly', label: '每周' },
              { value: 'monthly', label: '每月' },
              { value: 'rookie', label: '新人' },
              { value: 'original', label: '原创' },
              { value: 'male', label: '男性向' },
              { value: 'female', label: '女性向' },
              { value: 'weekly_r18', label: '每周 R-18' },
            ],
          },
        ],
      },
      {
        key: 'novel',
        label: '小说',
        mediaType: 'novel',
        layout: 'list',
        pagination: 'infinite',
        options: [ratingOption],
      },
    ],

    searchHint: '输入关键词或标签，可筛选漫画、插画与 R-18 内容',
    searchFilters: [
      contentOption,
      ratingOption,
      {
        key: 'match',
        label: '匹配方式',
        default: 's_tag',
        options: [
          { value: 's_tag', label: '标签部分匹配' },
          { value: 's_tag_full', label: '标签完全匹配' },
          { value: 's_tc', label: '标题与简介' },
        ],
      },
      {
        key: 'sort',
        label: '排序',
        default: 'date_d',
        options: [
          { value: 'date_d', label: '新到旧' },
          { value: 'date', label: '旧到新' },
        ],
      },
    ],

    _contentOf(options) {
      const selected = options && options.content;
      const cfg = (this.settings && this.settings.content) || 'manga';
      return choice(!selected || selected === '@setting' ? cfg : selected, ['manga', 'illust'], 'manga');
    },

    async _request(path, params, opts) {
      const o = opts || {};
      const auth = Boolean(o.auth);
      const res = await this.http.get(HOME + path, {
        params: params || {},
        headers: o.headers || {},
      });
      const status = Number(res && res.status) || 0;
      if (status === 401 || (auth && (status === 400 || status === 403))) {
        throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
      }
      if (status === 404) {
        throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      }
      if (status < 200 || status >= 300) {
        throw Jmlis.error('HTTP', 'Pixiv 请求失败，请检查网络后重试', { statusCode: status });
      }
      let data;
      try {
        data = JSON.parse(String(res.body || ''));
      } catch (_) {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      if (!data || typeof data !== 'object') {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      if (data.error) {
        const msg = String(data.message || '');
        if (auth || /login|ログイン|登录|登入|age|年齢|年龄|閲覧|浏览|权限/i.test(msg)) {
          throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
        }
        if (/not found|見つか|不存在|已删除|削除/i.test(msg)) {
          throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
        }
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      return path === '/ranking.php' ? data : data.body;
    },

    async _userId() {
      const cookies = await readCookies(this, HOME + '/');
      const session = cookies.PHPSESSID || '';
      if (!SESSION_RE.test(session)) {
        throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
      }
      return session.split('_')[0];
    },

    async _requireLogin() {
      const userId = await this._userId();
      const extra = await this._request('/ajax/user/extra', { lang: 'zh' }, { auth: true });
      if (!extra || typeof extra.following !== 'number' || !Number.isFinite(extra.following)) {
        throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
      }
      return userId;
    },

    async logout() {
      try { await this.cookies.remove(HOME + '/', 'PHPSESSID'); } catch (_) {}
      await this.store.remove(STORE_ACCOUNT);
      await this.store.flush();
      return { ok: true };
    },

    async favoriteFolders() {
      const uid = await this._requireLogin();
      const data = await this._request(
        '/ajax/user/' + uid + '/illusts/bookmark/tags',
        { lang: 'zh' },
        { auth: true }
      );
      if (!data || typeof data !== 'object') {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      const folders = [
        { id: '', name: '全部公开收藏' },
        { id: '__private__', name: '全部私密收藏' },
      ];
      if (Array.isArray(data.public)) {
        for (const t of data.public) {
          if (!t || typeof t.tag !== 'string' || !t.tag) continue;
          folders.push({ id: t.tag, name: t.tag, count: Number(t.cnt) || 0 });
        }
      }
      if (Array.isArray(data.private)) {
        for (const t of data.private) {
          if (!t || typeof t.tag !== 'string' || !t.tag) continue;
          folders.push({ id: 'priv:' + t.tag, name: '[私密] ' + t.tag, count: Number(t.cnt) || 0 });
        }
      }
      return folders;
    },

    async favorites(req) {
      const r = req || {};
      const page = pageNumber(r.page);
      const uid = await this._requireLogin();
      const limit = 48;
      const offset = (page - 1) * limit;
      const rawFolder = r.folder != null ? String(r.folder) : '';
      let rest = 'show';
      let tag = '';
      if (rawFolder === '__private__') {
        rest = 'hide';
      } else if (rawFolder.startsWith('priv:')) {
        rest = 'hide';
        tag = rawFolder.slice(5);
      } else if (rawFolder && rawFolder !== 'all') {
        tag = rawFolder;
      }
      const data = await this._request(
        '/ajax/user/' + uid + '/illusts/bookmarks',
        { tag, offset, limit, rest, lang: 'zh' },
        { auth: true }
      );
      if (!data || !Array.isArray(data.works)) {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      const works = data.works.filter((w) => isAnyVisible(w));
      const total = Number(data.total) || 0;
      const hasNext = total ? offset + data.works.length < total : data.works.length >= limit;
      return {
        items: works.map((w) => toItem(w, false)),
        page,
        totalPages: total ? Math.ceil(total / limit) : undefined,
        hasNext,
      };
    },

    async checkAccount() {
      const cookies = await readCookies(this, HOME + '/');
      if (!SESSION_RE.test(cookies.PHPSESSID || '')) {
        return { loggedIn: false };
      }
      const account = (await this.store.get(STORE_ACCOUNT)) || {};
      try {
        const extra = await this._request('/ajax/user/extra', { lang: 'zh' }, { auth: true });
        if (!extra || typeof extra.following !== 'number' || !Number.isFinite(extra.following)) {
          return { loggedIn: false };
        }
        return { loggedIn: true, username: account.name || 'Pixiv' };
      } catch (e) {
        if (e && e.code === 'LOGIN_REQUIRED') {
          return { loggedIn: false };
        }
        throw e;
      }
    },

    async searchSuggestions(keyword) {
      const kw = String(keyword || '').trim();
      if (!kw) return [];
      const res = await this.http.get(HOME + '/rpc/cps.php', {
        params: { keyword: kw, lang: 'zh' },
      });
      const status = Number(res && res.status) || 0;
      if (status < 200 || status >= 300) {
        throw Jmlis.error('HTTP', 'Pixiv 请求失败，请检查网络后重试', { statusCode: status });
      }
      let data;
      try {
        data = JSON.parse(String(res.body || ''));
      } catch (_) {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      if (!data || !Array.isArray(data.candidates)) {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      return data.candidates
        .filter((c) => c && typeof c.tag_name === 'string')
        .slice(0, 10)
        .map((c) => ({
          keyword: c.tag_name,
          label: c.tag_name,
          subtitle: c.tag_translation || '',
        }));
    },

    async _recommendedManga(page, cursor, rating) {
      let previous = [];
      let rankPage = 1;
      if (cursor) {
        let saved;
        try { saved = JSON.parse(String(cursor)); } catch (_) { throw Jmlis.error('CONFIG', PARSE_MSG); }
        previous = Array.isArray(saved) ? saved : saved && saved.seen;
        if (!Array.isArray(saved)) rankPage = saved && saved.rankPage;
        if (
          !Array.isArray(previous) ||
          previous.length > 2048 ||
          previous.some((id) => !ID_RE.test(String(id))) ||
          !Number.isSafeInteger(rankPage) ||
          rankPage < 0 ||
          rankPage > 10
        ) {
          throw Jmlis.error('CONFIG', PARSE_MSG);
        }
      } else if (page > 1) {
        throw Jmlis.error('CONFIG', PARSE_MSG);
      }

      const seen = new Set(previous.map(String));
      const items = [];
      const add = (work, ranking) => {
        const id = String((work && (work.id || work.illust_id)) || '');
        if (!id || seen.has(id) || seen.size >= 2048 || !isVisible(work, 'manga')) return;
        items.push(toItem(work, ranking));
        seen.add(id);
      };
      const optional = (error) => {
        const code = error && error.code;
        if (['NETWORK', 'TIMEOUT', 'HTTP', 'NOT_FOUND', 'PARSE'].indexOf(code) < 0) {
          throw error;
        }
      };

      if (page === 1 && rating === 'all') {
        try {
          const top = await this._request(
            '/ajax/top/manga',
            { mode: 'all', lang: 'zh' },
            { headers: { Referer: HOME + '/manga' } }
          );
          const rawThumbs = thumbnailList(top && top.thumbnails && top.thumbnails.illust);
          if (rawThumbs.length) {
            const topPage = (top && top.page) || {};
            const recIds = Array.isArray(topPage.recommend && topPage.recommend.ids)
              ? topPage.recommend.ids
              : (Array.isArray(topPage.recommend) ? topPage.recommend : []);
            const editorIds = Array.isArray(topPage.editorRecommend)
              ? topPage.editorRecommend.map((r) => r && r.illustId).filter(Boolean)
              : [];
            const rankIds = Array.isArray(topPage.ranking && topPage.ranking.items)
              ? topPage.ranking.items.map((r) => r && r.id).filter(Boolean)
              : [];
            for (const work of orderByIds(rawThumbs, [].concat(recIds, editorIds, rankIds))) {
              add(work, false);
              if (items.length >= 24) break;
            }
          }
        } catch (error) {
          optional(error);
        }
      }

      const auth = rating === 'r18';
      let exhausted = false;
      for (let batch = 0; batch < 2 && items.length < 18 && seen.size < 2048; batch++) {
        try {
          const data = await this._request(
            '/ajax/illust/discovery',
            { mode: rating, limit: 60, lang: 'zh' },
            { auth }
          );
          if (!data || !Array.isArray(data.illusts)) throw Jmlis.error('PARSE', PARSE_MSG);
          const before = items.length;
          for (const work of data.illusts) {
            add(work, false);
            if (items.length >= 24) break;
          }
          if (items.length === before) {
            exhausted = true;
            break;
          }
        } catch (error) {
          if (!items.length) throw error;
          optional(error);
          break;
        }
      }

      if (items.length < 18 && rankPage && seen.size < 2048) {
        try {
          const data = await this._request(
            '/ranking.php',
            { mode: auth ? 'daily_r18' : 'daily', content: 'manga', format: 'json', p: rankPage },
            { auth }
          );
          if (!data || !Array.isArray(data.contents)) throw Jmlis.error('PARSE', PARSE_MSG);
          let offset = 0;
          while (offset < data.contents.length && items.length < 24) {
            add(data.contents[offset++], true);
          }
          if (offset === data.contents.length) {
            rankPage = Number(data.next) > rankPage && rankPage < 10 ? rankPage + 1 : 0;
          }
        } catch (error) {
          if (!items.length) throw error;
          optional(error);
        }
      }

      const hasNext = items.length > 0 && seen.size < 2048 && (!exhausted || rankPage > 0);
      return {
        items,
        page,
        hasNext,
        cursor: hasNext ? JSON.stringify({ seen: Array.from(seen), rankPage }) : null,
      };
    },

    async _novelFeed(page, rating) {
      if (rating === 'r18') await this._requireLogin();
      const top = await this._request(
        '/ajax/top/novel',
        { mode: rating, lang: 'zh' },
        { auth: rating === 'r18', headers: { Referer: HOME + '/novel' } }
      );
      const rawThumbs = thumbnailList(top && top.thumbnails && top.thumbnails.novel);
      const topPage = (top && top.page) || {};
      const recIds = Array.isArray(topPage.recommended && topPage.recommended.ids)
        ? topPage.recommended.ids
        : (Array.isArray(topPage.recommend && topPage.recommend.ids) ? topPage.recommend.ids : []);
      const rankIds = Array.isArray(topPage.ranking && topPage.ranking.items)
        ? topPage.ranking.items.map((it) => it && it.id).filter(Boolean)
        : [];
      const ordered = orderByIds(rawThumbs, [].concat(recIds, rankIds))
        .filter((n) => n && !n.isMasked && ID_RE.test(String(n.id || '')));
      return {
        items: ordered.map((n) => toNovelItem(n)),
        page,
        hasNext: false,
      };
    },

    async feed(key, req) {
      const r = req || {};
      const page = pageNumber(r.page);
      const options = r.options || {};
      const rating = choice(options.rating, ['all', 'safe', 'r18'], 'all');

      if (key === 'novel') {
        return this._novelFeed(page, rating);
      }

      const content = this._contentOf(options);

      if (key === 'recommended') {
        if (rating === 'r18') await this._requireLogin();
        if (content === 'manga' && rating === 'all') return this._recommendedManga(page, r.cursor, rating);

        let previous = [];
        if (r.cursor) {
          try { previous = JSON.parse(String(r.cursor)); } catch (_) { throw Jmlis.error('CONFIG', PARSE_MSG); }
          if (
            !Array.isArray(previous) ||
            previous.length > 2048 ||
            previous.some((id) => !ID_RE.test(String(id)))
          ) {
            throw Jmlis.error('CONFIG', PARSE_MSG);
          }
        } else if (page > 1) {
          throw Jmlis.error('CONFIG', PARSE_MSG);
        }

        const seen = new Set(previous.map(String));
        const items = [];
        let hasNext = true;
        for (let batch = 0; batch < 3 && items.length < 18; batch++) {
          const data = await this._request(
            '/ajax/illust/discovery',
            { mode: rating, limit: 60, lang: 'zh' },
            { auth: rating === 'r18' }
          );
          if (!data || !Array.isArray(data.illusts)) throw Jmlis.error('PARSE', PARSE_MSG);
          let added = 0;
          for (const work of data.illusts) {
            const id = String((work && work.id) || '');
            if (!ID_RE.test(id) || seen.has(id)) continue;
            seen.add(id);
            added++;
            if (isVisible(work, content)) items.push(toItem(work, false));
          }
          if (!added || seen.size >= 2048) {
            hasNext = false;
            break;
          }
        }
        return {
          items,
          page,
          hasNext,
          cursor: hasNext ? JSON.stringify(Array.from(seen)) : null,
        };
      }

      if (key !== 'ranking') throw Jmlis.error('CONFIG', 'Pixiv 筛选参数无效');
      const period = choice(
        options.period,
        ['daily', 'weekly', 'monthly', 'rookie', 'original', 'male', 'female', 'weekly_r18'],
        'daily'
      );
      const isR18 = rating === 'r18' || period === 'weekly_r18';
      if (isR18) await this._requireLogin();
      const mode = period === 'weekly_r18'
        ? 'weekly_r18'
        : isR18
          ? (['daily', 'weekly', 'male', 'female'].indexOf(period) >= 0 ? period + '_r18' : 'weekly_r18')
          : period;
      const mixedRankPeriod = ['rookie', 'original', 'male', 'female', 'weekly_r18'].indexOf(period) >= 0 || mode === 'weekly_r18';
      const rankContent = mixedRankPeriod ? 'all' : (content === 'manga' ? 'manga' : 'illust');
      const params = {
        mode,
        content: rankContent,
        format: 'json',
        p: page,
      };
      if (r.cursor) {
        const cursor = /^(\d{8}):([1-9]\d*)$/.exec(String(r.cursor));
        if (!cursor || Number(cursor[2]) !== page) {
          throw Jmlis.error('CONFIG', 'Pixiv 筛选参数无效');
        }
        params.date = cursor[1];
      }
      const data = await this._request('/ranking.php', params, { auth: isR18 });
      if (!data || !Array.isArray(data.contents)) throw Jmlis.error('PARSE', PARSE_MSG);
      const items = data.contents
        .filter((w) => (rankContent === 'all' ? isAnyVisible(w) : isVisible(w, content)))
        .map((w) => toItem(w, true));
      const hasNext = Number(data.next) > page;
      const date = String(data.date || '');
      if (!/^\d{8}$/.test(date)) throw Jmlis.error('PARSE', PARSE_MSG);
      return {
        items,
        page,
        hasNext,
        cursor: hasNext ? date + ':' + (page + 1) : null,
      };
    },

    async search(req) {
      const r = req || {};
      const page = pageNumber(r.page);
      const filters = r.filters || {};
      const keyword = String(r.keyword || '').trim();
      if (!keyword) return { items: [], page, hasNext: false };

      const rating = choice(filters.rating, ['all', 'safe', 'r18'], 'all');
      if (rating === 'r18') await this._requireLogin();

      if (r.mediaType === 'novel') {
        const params = {
          word: keyword,
          order: choice(filters.sort, ['date_d', 'date'], 'date_d'),
          mode: rating,
          p: page,
          s_mode: choice(filters.match, ['s_tag', 's_tag_full', 's_tc'], 's_tag'),
          lang: 'zh',
        };
        const path = '/ajax/search/novels/' + encodeURIComponent(keyword);
        const data = await this._request(path, params, { auth: rating === 'r18' });
        const list = data && data.novel;
        if (!list || !Array.isArray(list.data) || !Number.isSafeInteger(Number(list.lastPage)) || Number(list.lastPage) < 0) {
          throw Jmlis.error('PARSE', PARSE_MSG);
        }
        const lastPage = Number(list.lastPage);
        return {
          items: list.data.filter((n) => n && !n.isMasked && ID_RE.test(String(n.id || ''))).map((n) => toNovelItem(n)),
          page,
          total: Number(list.total) || 0,
          totalPages: lastPage,
          hasNext: page < lastPage,
        };
      }

      const content = this._contentOf(filters);
      const params = {
        word: keyword,
        order: choice(filters.sort, ['date_d', 'date'], 'date_d'),
        mode: rating,
        p: page,
        s_mode: choice(filters.match, ['s_tag', 's_tag_full', 's_tc'], 's_tag'),
        type: content,
        lang: 'zh',
      };
      const path = '/ajax/search/' + (content === 'manga' ? 'manga' : 'illustrations') + '/' + encodeURIComponent(keyword);
      const data = await this._request(path, params, { auth: rating === 'r18' });
      const list = data && data[content === 'manga' ? 'manga' : 'illust'];
      if (!list || !Array.isArray(list.data) || !Number.isSafeInteger(Number(list.lastPage)) || Number(list.lastPage) < 0) {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      const lastPage = Number(list.lastPage);
      return {
        items: list.data.filter((w) => isVisible(w, content)).map((w) => toItem(w, false)),
        page,
        total: Number(list.total) || 0,
        totalPages: lastPage,
        hasNext: page < lastPage,
      };
    },

    async _artwork(id) {
      const key = idValue(id);
      const data = await this._request('/ajax/illust/' + key, { lang: 'zh' });
      if (!data || String(data.id) !== key) throw Jmlis.error('PARSE', PARSE_MSG);
      if ([0, 1, 2].indexOf(Number(data.illustType)) < 0) {
        throw Jmlis.error('UNSUPPORTED', '该作品类型暂不支持，请在站点查看');
      }
      if (data.isMasked || !data.urls || (!data.urls.original && !data.urls.regular)) {
        throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
      }
      if (data.isLoginOnly || Number(data.xRestrict) > 0) {
        await this._requireLogin();
      }
      return data;
    },

    async _novel(id) {
      const key = idValue(id);
      const data = await this._request('/ajax/novel/' + key, { lang: 'zh' });
      if (!data || String(data.id) !== key) throw Jmlis.error('PARSE', PARSE_MSG);
      if (data.isLoginOnly || Number(data.xRestrict) > 0) {
        await this._requireLogin();
      }
      if (typeof data.content !== 'string') {
        throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
      }
      return data;
    },

    async related(id, req) {
      const parsed = parseWorkId(id);
      const r = req || {};
      const page = pageNumber(r.page);
      if (parsed.isNovel) {
        return { items: [], page, hasNext: false };
      }
      const key = parsed.id;
      let data;
      let remaining;
      if (page === 1) {
        data = await this._request('/ajax/illust/' + key + '/recommend/init', { limit: 18, lang: 'zh' });
        if (!data || !Array.isArray(data.nextIds)) throw Jmlis.error('PARSE', PARSE_MSG);
        remaining = Array.from(new Set(data.nextIds.map(idValue)));
      } else {
        try { remaining = JSON.parse(String(r.cursor)); } catch (_) { throw Jmlis.error('CONFIG', PARSE_MSG); }
        if (!Array.isArray(remaining) || !remaining.length || remaining.length > 10000) {
          throw Jmlis.error('CONFIG', PARSE_MSG);
        }
        remaining = remaining.map(idValue);
        const ids = remaining.slice(0, 18);
        const qs = ids.map((v) => 'illust_ids%5B%5D=' + v).join('&');
        data = await this._request('/ajax/illust/recommend/illusts?' + qs, { lang: 'zh' });
        remaining = remaining.slice(ids.length);
      }
      if (!data || !Array.isArray(data.illusts)) throw Jmlis.error('PARSE', PARSE_MSG);
      const works = data.illusts.filter((w) => [0, 1, 2].indexOf(workType(w)) >= 0 && !w.isMasked && String(w.id) !== key);
      const seen = new Set([key].concat(works.map((w) => String(w.id))));
      remaining = remaining.filter((v) => !seen.has(v));
      return {
        items: works.map((w) => toItem(w, false)),
        page,
        hasNext: remaining.length > 0,
        cursor: remaining.length ? JSON.stringify(remaining) : null,
      };
    },

    async interaction(id, req) {
      const parsed = parseWorkId(id);
      if (parsed.isNovel) {
        throw Jmlis.error('UNSUPPORTED', '小说暂不支持此互动操作');
      }
      const key = parsed.id;
      const r = req || {};
      await this._requireLogin();
      let data = await this._artwork(key);
      if (r.value !== undefined) {
        if ((r.type !== 'like' && r.type !== 'favorite') || typeof r.value !== 'boolean') {
          throw Jmlis.error('CONFIG', '原站互动数据无效');
        }
        if (r.type === 'like' && !r.value) {
          throw Jmlis.error('UNSUPPORTED', '原站不支持取消点赞');
        }
        const current = r.type === 'like' ? data.likeData === true : Boolean(data.bookmarkData);
        if (current !== r.value) {
          const pageRes = await this.http.get(HOME + '/artworks/' + key);
          const pageStatus = Number(pageRes && pageRes.status) || 0;
          if (pageStatus < 200 || pageStatus >= 300) {
            throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
          }
          const doc = await Jmlis.html.parse(String(pageRes.body || ''));
          const node = doc.selectFirst('meta[name="global-data"], meta[id="meta-global-data"]');
          let token = '';
          try {
            const parsed = JSON.parse(node ? node.attr('content') : '');
            if (parsed && typeof parsed.token === 'string') token = parsed.token;
          } catch (_) {}
          if (!token) throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);

          const path = r.type === 'like'
            ? '/ajax/illusts/like'
            : r.value
              ? '/ajax/illusts/bookmarks/add'
              : '/ajax/illusts/bookmarks/delete';
          const payload = r.type === 'like'
            ? { illust_id: key }
            : r.value
              ? { illust_id: key, restrict: 0, comment: '', tags: [] }
              : { bookmarkIds: [String(data.bookmarkData.id)] };
          const res = await this.http.post(HOME + path, {
            headers: {
              'Content-Type': 'application/json; charset=UTF-8',
              'x-csrf-token': token,
              Referer: HOME + '/artworks/' + key,
            },
            body: JSON.stringify(payload),
          });
          const resStatus = Number(res && res.status) || 0;
          if (resStatus === 401 || resStatus === 403) {
            throw Jmlis.error('LOGIN_REQUIRED', LOGIN_MSG);
          }
          let result;
          try {
            result = JSON.parse(String(res.body || ''));
          } catch (_) {
            throw Jmlis.error('PARSE', PARSE_MSG);
          }
          if (resStatus < 200 || resStatus >= 300 || (result && result.error)) {
            throw Jmlis.error('HTTP', '原站操作未成功，请重试');
          }
          data = await this._artwork(key);
          const updated = r.type === 'like' ? data.likeData === true : Boolean(data.bookmarkData);
          if (updated !== r.value) {
            throw Jmlis.error('HTTP', '原站操作未成功，请重试');
          }
        }
      }
      if (typeof data.likeData !== 'boolean') {
        throw Jmlis.error('PARSE', '原站互动数据无效');
      }
      return {
        ok: true,
        liked: data.likeData,
        favorited: Boolean(data.bookmarkData),
      };
    },

    async comments(value, req) {
      const parsed = parseWorkId(value);
      const r = req || {};
      const page = pageNumber(r.page);
      if (parsed.isNovel) return { items: [], page, hasNext: false };
      const id = parsed.id;
      const parentId = r.parentId ? idValue(r.parentId) : null;
      const data = await this._request(
        '/ajax/illusts/comments/' + (parentId ? 'replies' : 'roots'),
        parentId ? { comment_id: parentId, page } : { illust_id: id, offset: (page - 1) * 10, limit: 10 }
      );
      if (!data || !Array.isArray(data.comments) || typeof data.hasNext !== 'boolean') {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const items = data.comments
        .map((c) => {
          if (!c || !c.id) throw Jmlis.error('PARSE', '评论数据无效');
          let body = String(c.comment || '').replace(/\r\n/g, '\n').trim();
          if (!body && c.stampId) {
            body = '[表情]';
          }
          return {
            id: String(c.id),
            author: {
              name: String(c.userName || ''),
              avatar: c.img || '',
            },
            body,
            date: String(c.commentDate || ''),
            likes: 0,
            replyCount: c.hasReplies ? 1 : 0,
            repliesAvailable: Boolean(c.hasReplies),
            replies: [],
          };
        })
        .filter((c) => c.body.length > 0);
      return { items, page, hasNext: data.hasNext };
    },

    async detail(id) {
      const parsed = parseWorkId(id);
      if (parsed.isNovel) {
        const data = await this._novel(parsed.id);
        const tagRows = (data.tags && Array.isArray(data.tags.tags)) ? data.tags.tags : [];
        const tags = tagRows.map((t) => {
          const translation = extractTagTranslation(t);
          const item = {
            name: String(t.tag),
            keyword: String(t.tag),
            filters: { match: 's_tag_full' },
          };
          if (translation) item.translation = translation;
          return item;
        });
        const authorName = String(data.userName || '');
        const authorHandle = data.userId ? String(data.userId) : undefined;
        const authorSearch = authorName ? { keyword: authorName } : undefined;
        const seriesTitle = data.seriesNavData && data.seriesNavData.title
          ? String(data.seriesNavData.title)
          : undefined;
        const bookmarks = Number(data.bookmarkCount) || 0;
        const views = Number(data.viewCount) || 0;
        const comments = Number(data.commentCount) || 0;
        const likesCount = Number(data.likeCount !== undefined ? data.likeCount : bookmarks) || 0;
        const novelId = 'novel:' + String(data.id);
        return {
          id: novelId,
          mediaType: 'novel',
          title: String(data.title || ''),
          cover: safeImageUrl(data.coverUrl || '') || undefined,
          url: HOME + '/novel/show.php?id=' + data.id,
          authors: authorName ? [authorName] : [],
          author: authorName ? { name: authorName, handle: authorHandle, search: authorSearch } : undefined,
          authorSearch,
          description: htmlToText(data.description || ''),
          category: '小说',
          seriesTitle,
          likes: String(bookmarks),
          views,
          stats: { views, likes: likesCount, comments, bookmarks },
          isLiked: Boolean(data.likeData),
          isFavorited: Boolean(data.bookmarkData),
          uploaded: data.uploadDate || data.createDate || '',
          badge: ratingBadge(data),
          tags: [{ namespace: 'tag', label: '标签', tags }],
          chapters: [{ id: novelId, title: String(data.title || '正文'), mediaType: 'novel' }],
          singleChapterId: novelId,
        };
      }

      const data = await this._artwork(parsed.id);
      const t = Number(data.illustType);
      const tagRows = (data.tags && Array.isArray(data.tags.tags)) ? data.tags.tags : [];
      const tags = tagRows.map((tagRow) => {
        const translation = extractTagTranslation(tagRow);
        const item = {
          name: String(tagRow.tag),
          keyword: String(tagRow.tag),
          filters: { match: 's_tag_full' },
        };
        if (translation) item.translation = translation;
        return item;
      });
      const urls = data.urls || {};
      const relatedWorks = Object.values(data.userIllusts || {})
        .filter((w) => w && [0, 1, 2].indexOf(workType(w)) >= 0 && !w.isMasked && String(w.id) !== String(data.id))
        .map((w) => toItem(w, false));
      const authorName = String(data.userName || '');
      const authorHandle = data.userAccount
        ? String(data.userAccount)
        : (data.userId ? String(data.userId) : undefined);
      const authorSearch = authorName ? { keyword: authorName } : undefined;
      const seriesTitle = data.seriesNavData && data.seriesNavData.title
        ? String(data.seriesNavData.title)
        : undefined;
      const bookmarks = Number(data.bookmarkCount) || 0;
      const views = Number(data.viewCount) || 0;
      const comments = Number(data.commentCount) || 0;
      const likesCount = Number(data.likeCount !== undefined ? data.likeCount : bookmarks) || 0;
      const rb = ratingBadge(data);
      const badge = t === 2 ? (rb ? rb + ' · 动图' : '动图') : rb;
      return {
        id: String(data.id),
        mediaType: 'comic',
        title: String(data.title || data.illustTitle || ''),
        cover: imageUrl(urls.regular || urls.small || urls.original),
        coverAspect:
          Number(data.width) && Number(data.height)
            ? Number(data.width) / Number(data.height)
            : null,
        url: HOME + '/artworks/' + data.id,
        authors: authorName ? [authorName] : [],
        author: authorName ? { name: authorName, handle: authorHandle, search: authorSearch } : undefined,
        authorSearch,
        description: htmlToText(data.description || data.illustComment || ''),
        category: t === 1 ? '漫画' : t === 2 ? '动图' : '插画',
        seriesTitle,
        pages: Number(data.pageCount) || 0,
        likes: String(bookmarks),
        views,
        stats: { views, likes: likesCount, comments, bookmarks },
        isLiked: Boolean(data.likeData),
        isFavorited: Boolean(data.bookmarkData),
        uploaded: data.uploadDate || data.createDate || '',
        badge,
        related: relatedWorks,
        tags: [{ namespace: 'tag', label: '标签', tags }],
        chapters: null,
      };
    },

    async chapter(id) {
      const parsed = parseWorkId(id);
      if (parsed.isNovel) {
        throw Jmlis.error('UNSUPPORTED', '小说作品请使用正文阅读器');
      }
      const data = await this._artwork(parsed.id);
      if (Number(data.illustType) === 2) {
        const urls = data.urls || {};
        const frameUrl = imageUrl(urls.original || urls.regular);
        return {
          pages: [{
            url: frameUrl,
            width: Number(data.width) || 0,
            height: Number(data.height) || 0,
            badge: '动图',
          }],
        };
      }
      const images = await this._request('/ajax/illust/' + parsed.id + '/pages', { lang: 'zh' });
      if (!Array.isArray(images) || !images.length || images.length !== Number(data.pageCount)) {
        throw Jmlis.error('PARSE', PARSE_MSG);
      }
      return {
        pages: images.map((p) => ({
          url: imageUrl(p.urls && p.urls.original),
          width: Number(p.width) || 0,
          height: Number(p.height) || 0,
        })),
      };
    },

    async textChapter(workId, chapterId) {
      const parsed = parseWorkId(chapterId || workId);
      if (!parsed.isNovel) {
        throw Jmlis.error('UNSUPPORTED', '该作品不是小说');
      }
      const data = await this._novel(parsed.id);
      const paragraphs = String(data.content || '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      return {
        title: String(data.title || ''),
        paragraphs,
      };
    },
  });
})();
