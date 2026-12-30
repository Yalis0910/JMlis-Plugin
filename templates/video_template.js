/**
 * JMlis 视频插件模板（apiVersion: 1）
 *
 * 使用步骤：
 * 1. 复制本文件到 plugins/<你的插件key>/main.js
 * 2. 修改 key（小写字母/数字/_/-，须与目录名一致）、name、homepage、domains
 * 3. 实现 feed / search / detail / videos（注意：带时效 token 的视频直链请勿缓存，每次现取）
 * 4. 运行校验与索引生成：node tools/publish_plugins.mjs --check-templates
 * 5. 真网联调：node tools/test_plugin.mjs <你的插件key>
 */
(() => {
  const BASE = 'https://video.example.com';

  function assertId(raw) {
    const id = String(raw || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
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
    key: 'example_video',
    name: '示例视频源',
    version: '1.0.0',
    minAppVersion: '3.0.0',
    type: 'video',
    // 可选值：anime / jav / adult / shortvideo / aiDrama / recording / live / asmr / other
    // 特殊交互：live 自动进入直播模式（● LIVE、隐藏下载/进度/倍速）；asmr 显示「开始收听 / 音轨分集」
    category: 'anime',
    language: 'zh',
    color: '#E5355F',
    description: '示例视频源插件模板（请替换为实际描述）',
    homepage: BASE,
    domains: ['video.example.com'],
    network: {
      // 无 CF 挑战用 native；有 CF/强风控挑战用 browser（弹出可见交互 WebView 过盾后同步 Cookie/UA 回原生 HTTP）
      mode: 'native',
      vpnHint: false,
    },
    imageHeaders: { Referer: `${BASE}/` },
    // 可选：需要站点登录态（Cookie 或 JWT）时取消注释
    // account: {
    //   type: 'cookies',
    //   loginUrl: `${BASE}/login`,
    //   cookieUrl: `${BASE}/`,
    //   requiredCookies: [],
    // },
    settings: [
      {
        key: 'quality',
        type: 'select',
        label: '默认清晰度',
        default: '1080',
        options: [
          { value: '1080', label: '1080P' },
          { value: '720', label: '720P' },
          { value: '480', label: '480P' },
        ],
      },
    ],
    defaultFeed: 'latest',
    feeds: [
      { key: 'latest', label: '最新' },
      { key: 'popular', label: '热门' },
      // 可选：级联动态筛选示例
      // {
      //   key: 'categories',
      //   label: '分类',
      //   options: [
      //     { key: 'group', label: '分组', default: 'all', options: [{ value: 'all', label: '全部' }] },
      //     { key: 'category', label: '标签', default: '', dynamic: true, dependsOn: ['group'], options: [{ value: '', label: '全部' }] },
      //   ],
      // },
    ],
    searchHint: '搜索影片标题或标签',

    // 可选：动态/级联筛选候选（父级变更时客户端自动携带 req.values 重拉并重置子项）
    // async filterOptions(req = {}) {
    //   if (req.scope === 'feed' && req.filter === 'category') {
    //     const group = (req.values && req.values.group) || 'all';
    //     return [{ value: '', label: `全部（${group}）` }];
    //   }
    //   return [];
    // },

    async feed(feedKey, req = {}) {
      const page = Math.max(1, Number(req.page) || 1);
      const res = await this.http.get(`${BASE}/videos`, {
        params: { sort: feedKey, page },
      });
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const items = doc.select('.video-card').map((card) => {
        const a = card.selectFirst('a[href]');
        const img = card.selectFirst('img');
        if (!a) return null;
        return {
          id: assertId(a.attr('data-id')),
          title: Jmlis.utils.collapseWhitespace(a.text()),
          cover: img ? safeHttps(img.attr('data-src') || img.attr('src')) : '',
          duration: '',
          mediaKind: 'video',
        };
      }).filter(Boolean);
      return {
        items,
        page,
        hasNext: doc.selectFirst('.next') !== null,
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
      const res = await this.http.get(`${BASE}/watch/${id}`);
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const titleEl = doc.selectFirst('h1');
      if (!titleEl) throw Jmlis.error('NOT_FOUND', '影片不存在');
      return {
        id,
        title: titleEl.text(),
        cover: '',
        url: `${BASE}/watch/${id}`,
        authors: [],
        description: '',
        chapters: null,
        singleChapterId: id,
        mediaKind: 'video',
        tags: [],
        // 可选：回显原站收藏状态与所属收藏夹
        // isFavorited: null,
        // favoriteFolderId: null,
      };
    },

    // 返回可用播放地址数组；客户端会通过本地回环代理播放并自动附带 headers
    async videos(workId) {
      const id = assertId(workId);
      const res = await this.http.get(`${BASE}/watch/${id}`);
      this.http.ensureOk(res);
      const doc = await Jmlis.html.parse(res.body);
      const list = doc.select('video source[src]').map((s) => {
        const url = safeHttps(s.attr('src'));
        if (!url) return null;
        const q = Number(s.attr('size')) || 0;
        return {
          quality: String(q),
          label: q ? `${q}P` : '原画',
          url,
          format: /\.m3u8(?:$|\?)/i.test(url) ? 'hls' : 'mp4',
          // 纯音频（ASMR）也可直接返回 mp3 / m4a / wav / flac / ogg / aac，客户端会自动切换音频封面界面
          // format: 'mp3',
          headers: { Referer: `${BASE}/` },
          // 可选：备用 CDN 域名，主流播放失败时客户端自动切换重试
          // fallbackHosts: ['cdn2.example.com'],
          // 可选：内存级 AES-128 HLS 密钥信封（永不落盘；代理自动重写 #EXT-X-KEY 至本地 /key 接口）
          // hls: {
          //   manifest: '#EXTM3U\n...',
          //   keys: { 'https://video.example.com/key': 'BASE64_16_BYTE_KEY' },
          // },
        };
      }).filter(Boolean);

      if (!list.length) {
        throw Jmlis.error('NOT_FOUND', '没有找到可用的视频源');
      }

      list.sort((a, b) => (Number(b.quality) || 0) - (Number(a.quality) || 0));
      const pref = Number(this.settings && this.settings.quality) || 1080;
      const best = list.find((s) => (Number(s.quality) || 0) <= pref) || list[list.length - 1];
      best.preferred = true;
      return list;
    },

    // 可选：网页播放兜底。若未实现 videos() 则直接走网页播放；若与 videos() 共存，
    // 当 videos() 抛 UNSUPPORTED / 返回空数组时自动跳转，播放器错误页亦提供「使用网页播放」按钮。
    // async webVideo(workId) {
    //   const id = assertId(workId);
    //   return {
    //     url: `${BASE}/watch/${id}`,
    //     navigationDomains: ['video.example.com'],
    //   };
    // },

    // ===== 可选：原站账号、播放清单/收藏与互动（实现后客户端会自动点亮对应入口） =====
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
    //   return [{ id: 'LL', name: '喜欢的影片' }, { id: 'WL', name: '稍后观看' }];
    // },
    //
    // async favorites(req = {}) {
    //   const page = Math.max(1, Number(req.page) || 1);
    //   // const folder = req.folder || 'LL';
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
