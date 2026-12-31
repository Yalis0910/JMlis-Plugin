/*
 * PicACG (哔咔漫画) plugin for JMlis (apiVersion: 1).
 * Official app API at https://picaapi.picacomic.com/.
 * Every request is signed with HMAC-SHA256(lower(path + time + nonce + METHOD + apiKey), secret).
 * All business endpoints require a logged-in account token.
 */
(() => {
  const BASE = 'https://picaapi.picacomic.com/';
  const API_KEY = 'C69BAF41DA5ABD1FFEDC6D2FEA56B';
  const SIGN_SECRET = '~d}$Q7$eIni=V)9\\RK/P.RM4;9[7|@/CA}b~OW!3?EV`:<>M7pddUBL5n|0/*Cn';
  const DEFAULT_FILE_SERVER = 'https://storage1.picacomic.com';
  const STORE_TOKEN = '__auth_access_token';
  const LEGACY_STORE_TOKEN = 'pica_token';
  const STORE_NAME = 'pica_user_name';
  const ID_RE = /^[0-9a-f]{24}$/;

  const CATEGORY_NAMES = [
    '大家都在看', '大濕推薦', '那年今天', '官方都在看', '嗶咔漢化', '全彩', '長篇', '同人', '短篇',
    '圓神領域', '碧藍幻想', 'CG雜圖', '英語 ENG', '生肉', '純愛', '百合花園', '耽美花園', '偽娘哲學',
    '後宮閃光', '扶他樂園', '單行本', '姐姐系', '妹妹系', 'SM', '性轉換', '足の恋', '人妻', 'NTR',
    '強暴', '非人類', '艦隊收藏', 'Love Live', 'SAO 刀劍神域', 'Fate', '東方', 'WEBTOON', '禁書目錄',
    '歐美', 'Cosplay', '重口地帶',
  ];

  const SORT_OPTIONS = [
    { value: 'dd', label: '新到旧' },
    { value: 'da', label: '旧到新' },
    { value: 'ld', label: '最多爱心' },
    { value: 'vd', label: '最多观看' },
  ];

  function genNonce() {
    let out = '';
    const hex = '0123456789abcdef';
    for (let i = 0; i < 32; i++) {
      out += hex[Math.floor(Math.random() * 16)];
    }
    return out;
  }

  function safeJson(raw) {
    try {
      const parsed = JSON.parse(String(raw || ''));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (_) {}
    return {};
  }

  function imageUrl(m) {
    if (!m || !m.path) return '';
    const server = String(m.fileServer || DEFAULT_FILE_SERVER).replace(/\/+$/, '');
    const p = String(m.path);
    return p.startsWith('http') ? p : server + '/static/' + p;
  }

  function toItem(c) {
    return {
      id: String(c._id),
      title: String(c.title || '').trim(),
      subtitle: String(c.author || '').trim(),
      cover: imageUrl(c.thumb),
      coverAspect: 0.72,
      pages: Number(c.pagesCount) || 0,
      likes: Number(c.totalLikes !== undefined ? c.totalLikes : c.likesCount) || 0,
      views: Number(c.totalViews !== undefined ? c.totalViews : c.viewsCount) || null,
      category: (Array.isArray(c.categories) && c.categories[0]) || '',
      badge: c.finished ? '完结' : '',
      tags: Array.isArray(c.tags) ? c.tags.map(String) : [],
    };
  }

  function comicList(rows) {
    if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '站点返回了无效结果');
    return rows;
  }

  function pageOf(comics, page) {
    const docs = comicList(comics && comics.docs);
    const items = docs.filter((d) => d && d._id).map((d) => toItem(d));
    const totalPages = Number(comics && comics.pages) || null;
    const totalRaw = comics && comics.total;
    const total = totalRaw != null && Number.isFinite(Number(totalRaw)) ? Number(totalRaw) : null;
    return {
      items,
      page,
      totalPages,
      total,
      hasNext: Boolean(totalPages && page < totalPages),
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'pica',
    name: '哔咔漫画',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'doujin',
    language: 'zh',
    color: '#EC97B6',
    description: '分区丰富的老牌漫画社区，支持多话连载（需要账号）',
    homepage: 'https://manhuabika.com',
    domains: ['manhuabika.com', 'picacomic.com', 'picaapi.picacomic.com', 'storage1.picacomic.com'],
    linkPatterns: ['(?:picacomic|manhuabika|bika)[\\w.-]*/[\\w/#?=&-]*?([0-9a-f]{24})'],
    idPattern: '^([0-9a-f]{24})$',
    imageHeaders: {},
    network: { mode: 'native', vpnHint: true },

    settings: [
      {
        key: 'channel',
        type: 'select',
        label: '分流',
        default: '1',
        options: [
          { value: '1', label: '分流 1' },
          { value: '2', label: '分流 2' },
          { value: '3', label: '分流 3' },
        ],
      },
      {
        key: 'quality',
        type: 'select',
        label: '图片质量',
        default: 'original',
        options: [
          { value: 'original', label: '原图' },
          { value: 'high', label: '高' },
          { value: 'medium', label: '中' },
          { value: 'low', label: '低（省流量）' },
        ],
      },
    ],

    account: {
      type: 'password',
      fields: ['username', 'password'],
    },

    defaultFeed: 'ranking',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'ranking',
        label: '排行榜',
        layout: 'grid',
        pagination: 'paged',
        options: [
          {
            key: 'period',
            label: '周期',
            default: 'H24',
            options: [
              { value: 'H24', label: '24 小时' },
              { value: 'D7', label: '7 天' },
              { value: 'D30', label: '30 天' },
            ],
          },
        ],
      },
      { key: 'random', label: '随便看看', layout: 'grid', pagination: 'paged' },
      {
        key: 'category',
        label: '分区',
        layout: 'grid',
        pagination: 'paged',
        options: [
          {
            key: 'category',
            label: '分区',
            default: '全彩',
            dynamic: true,
            options: CATEGORY_NAMES.map((c) => ({ value: c, label: c })),
          },
          {
            key: 'sort',
            label: '排序',
            default: 'dd',
            options: SORT_OPTIONS,
          },
        ],
      },
    ],

    searchHint: '关键词为普通文字，可配合分区与排序筛选',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'dd',
        options: SORT_OPTIONS,
      },
      {
        key: 'category',
        label: '分区',
        default: '',
        dynamic: true,
        options: [{ value: '', label: '全部' }].concat(
          CATEGORY_NAMES.map((c) => ({ value: c, label: c }))
        ),
      },
    ],

    async _getToken() {
      const token = await this.store.get(STORE_TOKEN);
      if (token) return String(token);
      const legacy = await this.store.get(LEGACY_STORE_TOKEN);
      if (legacy) {
        const value = String(legacy);
        await this.store.set(STORE_TOKEN, value);
        await this.store.remove(LEGACY_STORE_TOKEN);
        await this.store.flush();
        return value;
      }
      return '';
    },

    async _headersFor(method, path, token) {
      const time = String(Math.floor(Date.now() / 1000));
      const nonce = genNonce();
      const raw = (path + time + nonce + method + API_KEY).toLowerCase();
      const signature = await Jmlis.crypto.hmacSha256(raw, SIGN_SECRET);
      const configuredChannel = this.settings && this.settings.channel;
      const channel = path.startsWith('auth/')
        ? '1'
        : ['1', '2', '3'].indexOf(configuredChannel) >= 0
          ? configuredChannel
          : '1';
      const quality = (this.settings && this.settings.quality) || 'original';
      const headers = {
        'api-key': API_KEY,
        accept: 'application/vnd.picacomic.com.v1+json',
        'app-channel': channel,
        time,
        nonce,
        signature,
        'app-version': '2.2.1.3.3.4',
        'app-uuid': 'defaultUuid',
        'image-quality': quality,
        'app-platform': 'android',
        'app-build-version': '45',
        'User-Agent': 'okhttp/3.8.1',
        'Content-Type': 'application/json; charset=UTF-8',
      };
      if (token) headers.authorization = token;
      return headers;
    },

    async _send(method, path, body, token) {
      const headers = await this._headersFor(method, path, token);
      const opts = { headers, followRedirects: false, timeout: 15000 };
      let res;
      if (method === 'POST') {
        opts.body = body === undefined ? '{}' : JSON.stringify(body);
        res = await this.http.post(BASE + path, opts);
      } else {
        res = await this.http.get(BASE + path, opts);
      }
      const status = Number(res && res.status) || 0;
      const json = safeJson(res && res.body);
      if (path === 'auth/sign-in') {
        const code = Number.isInteger(json.code) ? json.code : '未知';
        const errCode = /^\d{1,6}$/.test(String(json.error || '')) ? String(json.error) : '无';
        this.log('info', '哔咔登录响应：HTTP ' + status + '，业务码 ' + code + '，错误码 ' + errCode);
      }
      return { status, json };
    },

    async _request(path, body) {
      const token = await this._getToken();
      if (!token) throw Jmlis.error('LOGIN_REQUIRED', '哔咔需要登录后才能使用');
      const method = body === undefined ? 'GET' : 'POST';
      const result = await this._send(method, path, body, token);
      const status = result.status;
      const json = result.json;
      if (status === 401) {
        await this.store.remove(STORE_TOKEN);
        await this.store.remove(LEGACY_STORE_TOKEN);
        await this.store.flush();
        throw Jmlis.error('LOGIN_REQUIRED', '哔咔登录状态失效');
      }
      if (status === 400 || status === 404) {
        throw Jmlis.error('NOT_FOUND', '哔咔：' + (json.message || '内容不存在'));
      }
      if (status !== 200) {
        throw Jmlis.error('HTTP', '哔咔请求失败：HTTP ' + status + ' ' + (json.message || ''), { statusCode: status });
      }
      if (json.code !== undefined && Number(json.code) !== 200) {
        const bizCode = Number(json.code);
        if (bizCode === 401) {
          await this.store.remove(STORE_TOKEN);
          await this.store.remove(LEGACY_STORE_TOKEN);
          await this.store.flush();
          throw Jmlis.error('LOGIN_REQUIRED', '哔咔登录状态失效');
        }
        throw Jmlis.error('HTTP', '哔咔请求失败：' + (json.message || ('code ' + json.code)), {
          statusCode: Number.isFinite(bizCode) ? bizCode : status,
        });
      }
      return json.data || {};
    },

    async login(values) {
      const v = values || {};
      const email = String(v.email || v.username || '').trim();
      const password = String(v.password || '');
      if (!email || !password) throw Jmlis.error('LOGIN_REQUIRED', '请输入账号和密码');
      const res = await this._send('POST', 'auth/sign-in', { email, password }, '');
      const token = res.json && res.json.data && res.json.data.token;
      if (res.status !== 200 || !token) {
        const reason = (res.json && (res.json.message || res.json.error)) || ('HTTP ' + res.status);
        throw Jmlis.error('LOGIN_REQUIRED', '哔咔登录失败：' + reason, { statusCode: res.status });
      }
      await this.store.set(STORE_TOKEN, String(token));
      let name = email;
      try {
        const profileRes = await this._send('GET', 'users/profile', undefined, String(token));
        if (profileRes.status === 200 && profileRes.json && profileRes.json.data && profileRes.json.data.user && profileRes.json.data.user.name) {
          name = String(profileRes.json.data.user.name);
        }
      } catch (_) {}
      await this.store.set(STORE_NAME, name);
      await this.store.flush();
      return { ok: true, username: name };
    },

    async logout() {
      await this.store.remove(STORE_TOKEN);
      await this.store.remove(LEGACY_STORE_TOKEN);
      await this.store.remove(STORE_NAME);
      await this.store.flush();
      return { ok: true };
    },

    async checkAccount() {
      const token = await this._getToken();
      if (!token) return { loggedIn: false };
      const cachedName = String((await this.store.get(STORE_NAME)) || '');
      try {
        const profile = await this._request('users/profile');
        const name = (profile && profile.user && profile.user.name) || cachedName || '已登录';
        if (name && name !== cachedName) {
          await this.store.set(STORE_NAME, String(name));
          await this.store.flush();
        }
        return { loggedIn: true, username: String(name) };
      } catch (err) {
        if (err && err.code === 'LOGIN_REQUIRED') {
          return { loggedIn: false };
        }
        throw err;
      }
    },

    async favorites(req) {
      const r = req || {};
      const page = Number(r.page === undefined ? 1 : r.page);
      if (r.folder != null && r.folder !== '') {
        throw Jmlis.error('CONFIG', '原站互动数据无效');
      }
      if (!Number.isSafeInteger(page) || page < 1) {
        throw Jmlis.error('CONFIG', '原站互动数据无效');
      }
      const data = await this._request('users/favourite?page=' + page + '&s=dd');
      return pageOf(data.comics, page);
    },

    async feed(key, req) {
      const r = req || {};
      const page = Math.max(1, Number(r.page) || 1);
      const o = r.options || {};
      if (key === 'ranking') {
        const period = o.period || 'H24';
        const data = await this._request('comics/leaderboard?tt=' + encodeURIComponent(period) + '&ct=VC');
        return {
          items: comicList(data.comics).map((c) => toItem(c)),
          page: 1,
          totalPages: 1,
          hasNext: false,
        };
      }
      if (key === 'random') {
        const data = await this._request('comics/random');
        return {
          items: comicList(data.comics).map((c) => toItem(c)),
          page,
          hasNext: true,
        };
      }
      if (key !== 'category') {
        throw Jmlis.error('CONFIG', '未知漫画列表');
      }
      const cat = encodeURIComponent(o.category || '全彩');
      const sort = encodeURIComponent(o.sort || 'dd');
      const data = await this._request('comics?page=' + page + '&c=' + cat + '&s=' + sort);
      return pageOf(data.comics, page);
    },

    async search(req) {
      const r = req || {};
      const page = Math.max(1, Number(r.page) || 1);
      const f = r.filters || {};
      const body = {
        keyword: String(r.keyword || '').trim(),
        sort: f.sort || 'dd',
      };
      if (f.category) body.categories = [String(f.category)];
      const data = await this._request('comics/advanced-search?page=' + page, body);
      return pageOf(data.comics, page);
    },

    async comments(value, req) {
      const r = req || {};
      const id = String(value || '').trim();
      const parent = r.parentId != null && r.parentId !== '' ? String(r.parentId).trim() : null;
      let page = Math.max(1, Math.floor(Number(r.page) || 1));
      if (r.cursor) {
        let cursor;
        try {
          cursor = JSON.parse(String(r.cursor));
        } catch (_) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        if (!cursor || cursor.id !== id || cursor.parent !== parent || !Number.isSafeInteger(cursor.page)) {
          throw Jmlis.error('CONFIG', '评论数据无效');
        }
        page = cursor.page;
      }
      if (!ID_RE.test(id) || (parent && !ID_RE.test(parent)) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
        throw Jmlis.error('CONFIG', '评论数据无效');
      }
      const data = await this._request(
        parent ? 'comments/' + parent + '/childrens?page=' + page : 'comics/' + id + '/comments?page=' + page
      );
      const commentsObj = data && data.comments;
      if (
        !commentsObj ||
        !Array.isArray(commentsObj.docs) ||
        Number(commentsObj.page) !== page ||
        !Number.isSafeInteger(commentsObj.pages) ||
        commentsObj.pages < 0
      ) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const rows = !parent && page === 1
        ? [].concat(data.topComments || [], commentsObj.docs)
        : commentsObj.docs;
      const items = [];
      const seen = new Set();
      for (const row of rows) {
        const cid = String((row && (row._id || row.id)) || '');
        if (!ID_RE.test(cid) || row._comic !== id || (parent && row._parent !== parent)) {
          throw Jmlis.error('PARSE', '评论数据无效');
        }
        if (seen.has(cid) || row.hide === true) continue;
        seen.add(cid);
        const content = typeof row.content === 'string' ? row.content.replace(/\r\n/g, '\n').trim() : '';
        if (!content) continue;
        const author = row._user || {};
        const replies = Number(row.commentsCount) || 0;
        items.push({
          id: cid,
          author: {
            name: String(author.name || ''),
            avatar: author.avatar ? imageUrl(author.avatar) : '',
          },
          body: content,
          date: String(row.created_at || ''),
          likes: Number.isFinite(row.likesCount) && row.likesCount >= 0 ? row.likesCount : 0,
          replyCount: replies,
          repliesAvailable: !parent && replies > 0,
          replies: [],
        });
      }
      const hasNext = page < commentsObj.pages;
      return {
        items,
        page,
        hasNext,
        cursor: hasNext ? JSON.stringify({ id, parent, page: page + 1 }) : null,
      };
    },

    async filterOptions(req) {
      const r = req || {};
      if (r.filter !== 'category') return [];
      const fallback = () => {
        const list = CATEGORY_NAMES.map((c) => ({ value: c, label: c }));
        return r.scope === 'search' ? [{ value: '', label: '全部' }].concat(list) : list;
      };
      try {
        const data = await this._request('categories');
        const rows = Array.isArray(data && data.categories) ? data.categories : [];
        const list = rows
          .filter((cat) => cat && !cat.isWeb && typeof cat.title === 'string' && cat.title.trim())
          .map((cat) => {
            const title = String(cat.title).trim();
            return { value: title, label: title };
          });
        if (!list.length) return fallback();
        return r.scope === 'search' ? [{ value: '', label: '全部' }].concat(list) : list;
      } catch (_) {
        return fallback();
      }
    },

    async searchSuggestions(keyword) {
      const kw = String(keyword || '').trim().toLowerCase();
      try {
        const data = await this._request('keywords');
        const list = Array.isArray(data && data.keywords) ? data.keywords : [];
        const filtered = kw
          ? list.filter((k) => typeof k === 'string' && k.toLowerCase().indexOf(kw) >= 0)
          : list.filter((k) => typeof k === 'string');
        return filtered.slice(0, 10).map((k) => ({ keyword: k, label: k }));
      } catch (_) {
        return [];
      }
    },

    async _episodes(id) {
      const all = [];
      const seen = new Set();
      let total;
      for (let page = 1; ; page++) {
        const data = await this._request('comics/' + encodeURIComponent(id) + '/eps?page=' + page);
        const eps = data && data.eps;
        const pages = Number(eps && eps.pages);
        if (
          !Number.isSafeInteger(pages) ||
          pages < page ||
          pages > 10000 ||
          (total !== undefined && total !== pages) ||
          (eps.page !== undefined && Number(eps.page) !== page) ||
          !Array.isArray(eps.docs) ||
          !eps.docs.length
        ) {
          throw Jmlis.error('PARSE', '站点返回了无效结果');
        }
        total = pages;
        for (const episode of eps.docs) {
          const order = Number(episode && episode.order);
          if (!Number.isSafeInteger(order) || order < 1 || seen.has(order)) {
            throw Jmlis.error('PARSE', '站点返回了无效结果');
          }
          seen.add(order);
          all.push({ order, title: episode.title || '' });
        }
        if (page === total) break;
      }
      return all
        .sort((a, b) => a.order - b.order)
        .map((e) => ({ id: String(e.order), title: e.title || '第 ' + e.order + ' 话' }));
    },

    async interaction(id, req) {
      const r = req || {};
      const key = String(id || '').trim();
      const read = async () => {
        const data = await this._request('comics/' + encodeURIComponent(key));
        const comic = data && data.comic;
        if (!comic || typeof comic.isLiked !== 'boolean' || typeof comic.isFavourite !== 'boolean') {
          throw Jmlis.error('PARSE', '原站互动数据无效');
        }
        return { liked: comic.isLiked, favorited: comic.isFavourite };
      };
      let state = await read();
      if (r.value !== undefined) {
        if ((r.type !== 'like' && r.type !== 'favorite') || typeof r.value !== 'boolean') {
          throw Jmlis.error('CONFIG', '原站互动数据无效');
        }
        const curVal = r.type === 'like' ? state.liked : state.favorited;
        if (curVal !== r.value) {
          await this._request(
            'comics/' + encodeURIComponent(key) + (r.type === 'like' ? '/like' : '/favourite'),
            {}
          );
          state = await read();
          const newVal = r.type === 'like' ? state.liked : state.favorited;
          if (newVal !== r.value) {
            throw Jmlis.error('HTTP', '原站操作未成功，请重试');
          }
        }
      }
      return { ok: true, liked: state.liked, favorited: state.favorited };
    },

    async detail(id) {
      const key = String(id || '').trim();
      if (!ID_RE.test(key)) throw Jmlis.error('NOT_FOUND', '哔咔作品 ' + key + ' 不存在');
      const results = await Promise.all([
        this._request('comics/' + encodeURIComponent(key)),
        this._episodes(key),
        this._request('comics/' + encodeURIComponent(key) + '/recommendation').catch(() => ({})),
      ]);
      const info = results[0];
      const chapters = results[1];
      const relatedData = results[2];
      const c = info && info.comic;
      if (!c || !c._id) throw Jmlis.error('NOT_FOUND', '哔咔作品 ' + key + ' 不存在');

      const item = toItem(c);
      const makeGroup = (ns, label, list) =>
        Array.isArray(list) && list.length
          ? { namespace: ns, label, tags: list.map((name) => ({ name: String(name), keyword: String(name) })) }
          : null;

      const viewsCount = Number(c.totalViews !== undefined ? c.totalViews : c.viewsCount) || 0;
      const likesCount = Number(c.totalLikes !== undefined ? c.totalLikes : c.likesCount) || 0;
      const commentsCount = Number(c.totalComments || c.commentsCount) || 0;
      const creator = c._creator && typeof c._creator === 'object' ? c._creator : null;
      const authorKeyword = String(c.author || (creator && creator.name) || '').trim();
      const authorSearch = authorKeyword ? { keyword: authorKeyword } : undefined;
      const authorName = String((creator && creator.name) || c.author || '').trim();
      const authorAvatar = creator && creator.avatar ? imageUrl(creator.avatar) : '';
      const author = authorName
        ? {
            name: authorName,
            avatar: authorAvatar || undefined,
            search: authorSearch,
          }
        : undefined;

      return Object.assign(item, {
        url: '',
        authors: [c.author, c.chineseTeam].filter(Boolean).map(String),
        author,
        authorSearch,
        description: String(c.description || '').trim(),
        uploaded: String(c.updated_at || c.created_at || '').slice(0, 10),
        likes: String(likesCount),
        stats: {
          views: viewsCount || undefined,
          likes: likesCount || undefined,
          comments: commentsCount || undefined,
        },
        isLiked: Boolean(c.isLiked),
        isFavorited: Boolean(c.isFavourite),
        tags: [makeGroup('categories', '分区', c.categories), makeGroup('tags', '标签', c.tags)].filter(Boolean),
        chapters: chapters.length > 1 ? chapters : null,
        singleChapterId: chapters.length === 1 ? chapters[0].id : '1',
        related: Array.isArray(relatedData.comics) ? relatedData.comics.map((r) => toItem(r)) : [],
      });
    },

    async chapter(id, chapterId) {
      const key = String(id || '').trim();
      const order = String(chapterId || '1');
      const firstRes = await this._request('comics/' + encodeURIComponent(key) + '/order/' + encodeURIComponent(order) + '/pages?page=1');
      const first = firstRes && firstRes.pages;
      const total = Number(first && first.pages);
      if (!Number.isSafeInteger(total) || total < 1 || total > 10000) {
        throw Jmlis.error('PARSE', '站点返回了无效结果');
      }
      const readPage = (data, page) => {
        if (
          !data ||
          Number(data.pages) !== total ||
          (data.page !== undefined && Number(data.page) !== page) ||
          !Array.isArray(data.docs) ||
          !data.docs.length
        ) {
          throw Jmlis.error('PARSE', '站点返回了无效结果');
        }
        return data.docs.map((d) => {
          const url = imageUrl(d && d.media);
          if (!url) throw Jmlis.error('PARSE', '站点返回了无效结果');
          return { url };
        });
      };
      const firstPages = readPage(first, 1);
      const restNums = [];
      for (let i = 2; i <= total; i++) restNums.push(i);
      const rest = await Jmlis.utils.mapLimit(restNums, 4, async (p) => {
        const res = await this._request('comics/' + encodeURIComponent(key) + '/order/' + encodeURIComponent(order) + '/pages?page=' + p);
        return readPage(res && res.pages, p);
      });
      let allPages = firstPages;
      for (const chunk of rest) allPages = allPages.concat(chunk);
      return { pages: allPages };
    },
  });
})();
