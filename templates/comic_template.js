/**
 * JMlis 漫画插件模板（apiVersion: 1）
 *
 * 使用步骤：
 * 1. 复制本文件到 plugins/<你的插件key>/main.js
 * 2. 修改 key（仅限小写字母/数字/_/-，须与目录名一致）、name、homepage、domains
 * 3. 实现 feed / search / detail / chapter / resolveImage
 * 4. 运行校验与索引生成：node tools/publish_plugins.mjs --check-templates
 * 5. 真网联调：node tools/test_plugin.mjs <你的插件key>
 */
(() => {
  const BASE = 'https://comic.example.com';

  function assertId(raw) {
    const id = String(raw || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '作品编号无效');
    }
    return id;
  }

  function safeUrl(raw) {
    const u = Jmlis.url.parse(String(raw || '').trim(), BASE);
    return u && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'example_comic',
    name: '示例漫画源',
    version: '1.0.0',
    minAppVersion: '3.0.0',
    // maxAppVersion: '4.0.0', // 可选：上限版本（不含）
    type: 'comic',
    category: 'doujin', // doujin / manga / gallery / other
    language: 'zh',
    color: '#E86F9C',
    description: '示例漫画源插件模板（请替换为实际描述）',
    homepage: BASE,
    // 必须列出插件会访问的所有公网域名，禁止 localhost/内网 IP
    domains: ['comic.example.com'],
    network: {
      mode: 'native', // native（原生 HTTP）或 browser（需要过盾/CF 挑战时使用）
      vpnHint: false,
      // headers: { 'User-Agent': '...' },
    },
    // 图片请求默认附加请求头（常用于防盗链 Referer）
    imageHeaders: { Referer: `${BASE}/` },
    // 可选：需要站点登录态（Cookie 或 JWT）时取消注释
    // account: {
    //   type: 'cookies',
    //   title: '站点账号',
    //   required: false,
    //   loginUrl: `${BASE}/login`,
    //   cookieUrl: `${BASE}/`,
    //   requiredCookies: [],
    // },
    // 可选：图片字节解密配置（目前客户端内置 xor / aes-cbc）
    // imageDecrypt: { type: 'xor', keyBase64: '...' },
    // 可选：支持粘贴链接或编号直达
    // linkPatterns: ['comic\\.example\\.com/work/(\\d+)'],
    // idPattern: '^(\\d+)$',
    defaultFeed: 'latest',
    feeds: [
      { key: 'latest', label: '最新' },
      {
        key: 'ranking',
        label: '排行榜',
        options: [
          {
            key: 'period',
            label: '周期',
            default: 'week',
            options: [
              { value: 'day', label: '日榜' },
              { value: 'week', label: '周榜' },
              { value: 'month', label: '月榜' },
            ],
          },
        ],
      },
    ],
    searchHint: '搜索漫画标题或作者',
    searchFilters: [
      {
        key: 'sort',
        label: '排序',
        default: 'new',
        options: [
          { value: 'new', label: '最新' },
          { value: 'hot', label: '热门' },
        ],
      },
    ],

    // 可选：插件初始化（可从 this.store 读取历史线路或配置）
    async init() {
      this.preferredOrigin = (await this.store.get('origin')) || BASE;
    },

    // 列表入口
    async feed(feedKey, req = {}) {
      const page = Math.max(1, Number(req.page) || 1);
      const res = await this.http.get(`${BASE}/list`, {
        params: { type: feedKey, page, ...(req.options || {}) },
      });
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);

      const items = doc.select('.card').map((card) => {
        const a = card.selectFirst('a[href]');
        const img = card.selectFirst('img');
        if (!a) return null;
        return {
          id: assertId(a.attr('data-id')),
          title: Jmlis.utils.collapseWhitespace(a.text()),
          cover: img ? safeUrl(img.attr('data-src') || img.attr('src')) : '',
          pages: undefined,
          category: '',
          language: 'zh',
        };
      }).filter(Boolean);

      return {
        items,
        page,
        hasNext: doc.selectFirst('.pagination .next') !== null,
        // cursor: '可选不透明翻页游标',
      };
    },

    // 搜索入口
    async search(req = {}) {
      const page = Math.max(1, Number(req.page) || 1);
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return this.feed('latest', { page });
      const res = await this.http.get(`${BASE}/search`, {
        params: { q: keyword, page, ...(req.filters || {}) },
      });
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const items = []; // 按站点 DOM 解析
      return { items, page, hasNext: Boolean(doc.selectFirst('.next')) };
    },

    // 详情入口
    async detail(workId) {
      const id = assertId(workId);
      const res = await this.http.get(`${BASE}/work/${id}`);
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const titleEl = doc.selectFirst('h1');
      if (!titleEl) throw Jmlis.error('NOT_FOUND', '作品不存在');

      // 单话作品：chapters: null, singleChapterId: id
      // 多话作品：chapters: [{ id, title }], singleChapterId: null
      return {
        id,
        title: titleEl.text(),
        cover: '',
        url: `${BASE}/work/${id}`,
        authors: [],
        description: '',
        chapters: null,
        singleChapterId: id,
        tags: [],
        // 可选：回显原站收藏状态与所属收藏夹
        // isFavorited: null,
        // favoriteFolderId: null,
      };
    },

    // 章节图片清单（推荐延迟解析，仅返回 token / cacheKey）
    async chapter(workId, chapterId) {
      const cid = assertId(chapterId || workId);
      const res = await this.http.get(`${BASE}/chapter/${cid}`);
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const pages = doc.select('.reader img').map((img, idx) => ({
        token: safeUrl(img.attr('data-src') || img.attr('src')),
        width: undefined,
        height: undefined,
        cacheKey: `example_comic:${cid}:${idx}`,
      })).filter((p) => Boolean(p.token));
      if (!pages.length) throw Jmlis.error('PARSE', '未解析到章节图片');
      return { pages };
    },

    // 单页图片真实地址解析（retry > 0 时可刷新过期地址或切换节点）
    async resolveImage(req = {}) {
      const url = safeUrl(req.token);
      if (!url) throw Jmlis.error('NOT_FOUND', '图片地址无效');
      return {
        url,
        headers: { Referer: `${BASE}/` },
      };
    },

    // ===== 可选：原站账号、书架与收藏互动（实现后客户端会自动点亮对应入口） =====
    // async checkAccount() {
    //   // 未登录返回 { loggedIn: false }；已登录返回 { loggedIn: true, username: '昵称' }
    //   return { loggedIn: false };
    // },
    //
    // async logout() {
    //   // 客户端退出时会自动清空 Cookie 与全部 __auth_* 安全存储键
    //   await this.store.remove('__auth_access_token');
    //   await this.store.remove('__auth_refresh_token');
    //   return { ok: true };
    // },
    //
    // async favoriteFolders() {
    //   // 未登录请抛出：throw Jmlis.error('LOGIN_REQUIRED', '请先登录站点账号');
    //   return [{ id: 'default', name: '默认书架', count: 0 }];
    // },
    //
    // async favorites(req = {}) {
    //   const page = Math.max(1, Number(req.page) || 1);
    //   // const folder = req.folder || '';
    //   // const cursor = req.cursor || '';
    //   return { items: [], page, hasNext: false }; // 可选 totalPages, cursor
    // },
    //
    // async interaction(workId, req = {}) {
    //   // 写操作请勿自行盲目重试；未登录抛出 LOGIN_REQUIRED
    //   if (!req || req.type !== 'favorite') {
    //     throw Jmlis.error('UNSUPPORTED', '暂不支持该互动操作');
    //   }
    //   return { ok: true, favorited: Boolean(req.value) };
    // },
  });
})();
