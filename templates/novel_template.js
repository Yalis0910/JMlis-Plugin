/**
 * JMlis 小说插件模板（apiVersion: 1）
 *
 * 使用步骤：
 * 1. 复制本文件到 plugins/<你的插件key>/main.js
 * 2. 修改 key（小写字母/数字/_/-，须与目录名一致）、name、homepage、domains
 * 3. 实现 feed / search / detail / textChapter
 * 4. 运行校验与索引生成：node tools/publish_plugins.mjs --check-templates
 * 5. 真网联调：node tools/test_plugin.mjs <你的插件key>
 */
(() => {
  const BASE = 'https://novel.example.com';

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
    key: 'example_novel',
    name: '示例小说源',
    version: '1.0.0',
    minAppVersion: '3.0.0',
    type: 'novel',
    category: 'novel',
    language: 'zh',
    color: '#A83E40',
    description: '示例小说源插件模板（请替换为实际描述）',
    homepage: BASE,
    domains: ['novel.example.com'],
    network: { mode: 'native', vpnHint: false },
    browseLayout: 'list',
    // 可选：需要站点 Cookie 登录态时取消注释（客户端会在安全存储中隔离保存，永不上传）
    // account: {
    //   type: 'cookies',
    //   loginUrl: `${BASE}/login`,
    //   cookieUrl: `${BASE}/`,
    //   requiredCookies: [],
    // },
    defaultFeed: 'recommend',
    feeds: [
      { key: 'recommend', label: '推荐' },
      { key: 'latest', label: '最新' },
    ],
    searchHint: '搜索书名或作者',

    async feed(feedKey, req = {}) {
      const page = Math.max(1, Number(req.page) || 1);
      const res = await this.http.get(`${BASE}/list`, {
        params: { tab: feedKey, page },
      });
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const items = doc.select('.book-item a[href]').map((a) => {
        const img = a.selectFirst('img');
        return {
          id: assertId(a.attr('data-id')),
          title: Jmlis.utils.collapseWhitespace(a.text()),
          authors: [],
          cover: img ? safeHttps(img.attr('data-src') || img.attr('src')) : '',
          language: 'zh',
          mediaKind: 'novel',
        };
      });
      return {
        items,
        page,
        hasNext: doc.selectFirst('.next:not(.disabled)') !== null,
      };
    },

    async search(req = {}) {
      const page = Math.max(1, Number(req.page) || 1);
      const res = await this.http.get(`${BASE}/search`, {
        params: { q: String(req.keyword || '').trim(), page },
      });
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const items = []; // 按站点 DOM 解析
      return { items, page, hasNext: doc.selectFirst('.next') !== null };
    },

    async detail(workId) {
      const id = assertId(workId);
      const res = await this.http.get(`${BASE}/book/${id}`);
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const titleEl = doc.selectFirst('h1');
      if (!titleEl) throw Jmlis.error('NOT_FOUND', '小说不存在');

      // 短篇/单帖：chapters: null, singleChapterId: id
      // 连载小说：chapters: [{ id, title }], singleChapterId: null
      return {
        id,
        title: titleEl.text(),
        authors: [],
        cover: '',
        url: `${BASE}/book/${id}`,
        language: 'zh',
        mediaKind: 'novel',
        chapters: null,
        singleChapterId: id,
        tags: [],
        // 可选：回显原站收藏状态与所属收藏夹
        // isFavorited: null,
        // favoriteFolderId: null,
      };
    },

    async textChapter(workId, chapterId) {
      const targetId = assertId(chapterId || workId);
      const res = await this.http.get(`${BASE}/chapter/${targetId}`);
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      // 共享运行时会自动按 <p>/<br>/<pre> 换行拆分段落
      const paragraphs = Jmlis.html.paragraphs(doc, '#content');
      if (!paragraphs.length) {
        // 若需要登录查看，可抛出 LOGIN_REQUIRED 让客户端引导登录
        // throw Jmlis.error('LOGIN_REQUIRED', '正文需要登录后阅读');
        throw Jmlis.error('PARSE', '小说正文为空或受限');
      }
      const titleEl = doc.selectFirst('h1');
      return {
        title: titleEl ? titleEl.text() : targetId,
        paragraphs,
      };
    },

    // ===== 可选：原站账号、书架与收藏互动（实现后客户端会自动点亮对应入口） =====
    // async checkAccount() {
    //   // 若使用 JWT，可通过 this.store.get('__auth_access_token') 读取加密凭据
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
