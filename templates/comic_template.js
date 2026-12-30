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

  function safeHttps(raw) {
    const u = Jmlis.url.parse(String(raw || '').trim(), BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password) return '';
    if (u.port && u.port !== '443') return '';
    return u.href;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'example_comic',
    name: '示例漫画源',
    version: '1.0.0',
    minAppVersion: '3.0.0',
    // maxAppVersion: '4.0.0', // 可选：上限版本（不含）
    type: 'comic',
    category: 'doujin', // doujin / gallery / illustration / other
    language: 'zh',
    color: '#E86F9C',
    description: '示例漫画源插件模板（请替换为实际描述）',
    homepage: BASE,
    // 必须列出所有 this.http.* 请求与过盾/登录 WebView 会访问的公网域名（父域后缀匹配，禁止 IP/内网）
    domains: ['comic.example.com'],
    network: {
      mode: 'native', // native（默认）或 browser（标记需 CF 挑战；交互 WebView 过盾后自动同步 Cookie/UA）
      vpnHint: false,
      // headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' }, // 注意：勿硬编码 UA/Cookie 以免覆盖过盾态
    },
    // 图片请求默认附加请求头（常用于防盗链 Referer）
    imageHeaders: { Referer: `${BASE}/` },
    // 可选：需要站点登录态（Cookie 或账号密码）时取消注释
    // account: {
    //   type: 'cookies',
    //   loginUrl: `${BASE}/login`,
    //   cookieUrl: `${BASE}/`,
    //   requiredCookies: [],
    // },
    // 或账号密码登录（需同步实现下方 login({ username, password }) 方法；UI 固定传 username/password）：
    // account: {
    //   type: 'password',
    //   fields: ['username', 'password'],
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
      // 可选：级联动态筛选示例（子级声明 dependsOn，客户端会自动传入 req.values 并在父级变更时重置刷新）
      // {
      //   key: 'category',
      //   label: '分类',
      //   default: '',
      //   dynamic: true,
      //   dependsOn: ['sort'],
      //   options: [{ value: '', label: '全部' }],
      // },
    ],

    // 可选：动态/级联筛选候选（req = { scope, feed?, filter, values? }）
    // async filterOptions(req = {}) {
    //   if (req.filter === 'category') {
    //     const sort = (req.values && req.values.sort) || 'new';
    //     return [{ value: '', label: `全部（${sort}）` }];
    //   }
    //   return [];
    // },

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
          cover: img ? safeHttps(img.attr('data-src') || img.attr('src')) : '',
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
        token: safeHttps(img.attr('data-src') || img.attr('src')),
        width: undefined,
        height: undefined,
        cacheKey: `example_comic:${cid}:${idx}`,
      })).filter((p) => Boolean(p.token));
      if (!pages.length) throw Jmlis.error('PARSE', '未解析到章节图片');
      return { pages };
    },

    // 单页图片真实地址解析（retry > 0 时可刷新过期地址或切换节点）
    async resolveImage(req = {}) {
      const url = safeHttps(req.token);
      if (!url) throw Jmlis.error('NOT_FOUND', '图片地址无效');
      return {
        url,
        headers: { Referer: `${BASE}/` },
      };
    },

    // ===== 可选：原站账号、书架与收藏互动（实现后客户端会自动点亮对应入口） =====
    // async login({ username, password } = {}) {
    //   // 仅用于 account.type === 'password'；将 token 存入 __auth_* 加密存储键
    //   if (!username || !password) throw Jmlis.error('LOGIN_REQUIRED', '请输入账号和密码');
    //   // await this.store.set('__auth_access_token', token);
    //   return { ok: true, username };
    // },
    //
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
