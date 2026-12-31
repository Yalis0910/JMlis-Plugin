/*
 * nhentai plugin for JMlis (apiVersion: 1).
 * Official v2 anonymous API:
 *   GET  /api/v2/search?query=&sort=&page=   (25 per page, empty query -> "*")
 *   GET  /api/v2/galleries/{id} | /galleries/{id}/comments | /galleries/{id}/related | /cdn
 *   POST /api/v2/tags/search
 * Images come from i*.nhentai.net (thumbs from t*.nhentai.net) with Referer: https://nhentai.net/.
 */
(() => {
  const HOME = 'https://nhentai.net';
  const API = 'https://nhentai.net/api/v2';
  const LANGUAGE_TAGS = { 29963: '中文', 6346: '日文', 12227: '英文' };
  const LANGUAGE_NAME_LABELS = {
    chinese: '中文',
    japanese: '日文',
    english: '英文',
    korean: '韩文',
    translated: '翻译',
  };
  const TAG_TYPES = ['tag', 'artist', 'character', 'parody', 'group', 'language', 'category'];
  const TAG_GROUPS = [
    ['parody', '原作'],
    ['character', '角色'],
    ['artist', '作者'],
    ['group', '社团'],
    ['language', '语言'],
    ['category', '分类'],
    ['tag', '标签'],
  ];

  const browseFilters = [
    {
      key: 'sort',
      label: '排序',
      default: 'date',
      options: [
        { value: 'date', label: '最新' },
        { value: 'popular-today', label: '今日热门' },
        { value: 'popular-week', label: '本周热门' },
        { value: 'popular-month', label: '本月热门' },
        { value: 'popular', label: '总热门' },
      ],
    },
    {
      key: 'language',
      label: '语言',
      default: '@setting',
      options: [
        { value: '@setting', label: '跟随设置' },
        { value: '', label: '不限' },
        { value: 'chinese', label: '中文' },
        { value: 'japanese', label: '日文' },
        { value: 'english', label: '英文' },
        { value: 'korean', label: '韩文' },
      ],
    },
    {
      key: 'category',
      label: '分类',
      default: '',
      options: [
        { value: '', label: '全部' },
        { value: 'doujinshi', label: '同人志' },
        { value: 'manga', label: '漫画' },
        { value: 'artistcg', label: '画师CG' },
        { value: 'gamecg', label: '游戏CG' },
        { value: 'western', label: '西方' },
        { value: 'non-h', label: '非H' },
        { value: 'imageset', label: '图集' },
        { value: 'cosplay', label: 'Cosplay' },
        { value: 'asianporn', label: '亚洲' },
        { value: 'misc', label: '杂项' },
      ],
    },
  ];

  function fixPath(p) {
    return String(p || '').replace(/(\.(?:jpg|jpeg|png|webp|gif))(?:\.(?:jpg|jpeg|png|webp|gif))+$/i, '$1');
  }

  function formatDate(value) {
    let n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return String(value || '');
    if (n < 1e11) n *= 1000;
    const d = new Date(n);
    const pad = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function languageOf(tagIds) {
    for (const id of tagIds || []) {
      if (LANGUAGE_TAGS[id]) return LANGUAGE_TAGS[id];
    }
    return '';
  }

  function defaultLanguageClause(keyword, lang) {
    if (!lang || /language:/i.test(keyword || '')) return '';
    return 'language:' + lang;
  }

  function commonPageClauses(common) {
    const c = common || {};
    const pages = c.pages || {};
    const clauses = [];
    if (pages.min !== undefined) clauses.push('pages:>=' + pages.min);
    if (pages.max !== undefined) clauses.push('pages:<=' + pages.max);
    const favorites = c.favorites || {};
    if (favorites.min !== undefined) clauses.push('favorites:>=' + favorites.min);
    if (favorites.max !== undefined) clauses.push('favorites:<=' + favorites.max);
    return clauses;
  }

  function quoteTag(name) {
    return name.includes(' ') ? '"' + name + '"' : name;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'nhentai',
    name: 'nhentai',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'doujin',
    language: 'multi',
    color: '#ED2553',
    description: '海量同人志，官方 API，支持标签语法与语言过滤',
    homepage: HOME,
    domains: ['nhentai.net', 'nhentai.to', 'nhentai.xxx', 'nhentai.website'],
    linkPatterns: ['nhentai\\.(?:net|to|xxx|website)/g/(\\d+)'],
    idPattern: '^(?:nh)?(\\d{1,7})$',
    imageHeaders: { Referer: HOME + '/' },
    network: { mode: 'native', vpnHint: true, headers: { Accept: 'application/json' } },

    settings: [
      {
        key: 'language',
        type: 'select',
        label: '默认语言过滤',
        description: '应用于排行与搜索（关键词里写了 language: 时以关键词为准）',
        default: '',
        options: [
          { value: '', label: '不限' },
          { value: 'chinese', label: '中文' },
          { value: 'japanese', label: '日文' },
          { value: 'english', label: '英文' },
          { value: 'korean', label: '韩文' },
        ],
      },
    ],

    defaultFeed: 'popular',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'popular',
        label: '热门 / 排行榜',
        layout: 'grid',
        pagination: 'paged',
        options: [
          {
            key: 'period',
            label: '周期',
            default: 'popular-week',
            options: [
              { value: 'popular-today', label: '今日' },
              { value: 'popular-week', label: '本周' },
              { value: 'popular-month', label: '本月' },
              { value: 'popular', label: '总榜' },
            ],
          },
        ],
      },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'paged' },
      { key: 'category', label: '分类', options: browseFilters, layout: 'grid', pagination: 'paged' },
    ],

    searchHint: '支持 tag:"big breasts"、artist:xxx、-yaoi、pages:>20 等站内语法',
    searchFilters: browseFilters,

    async init() {
      this._ensure();
      await this._cdn().catch(() => {});
    },

    _ensure() {
      if (!this._pageCache) this._pageCache = Jmlis.utils.lruMap(8);
      if (!this._pageRequests) this._pageRequests = new Map();
    },

    async _cdn() {
      if (this._servers) return this._servers;
      let data = null;
      try {
        data = await this.http.json(API + '/cdn');
      } catch (_) {
        /* fall back to defaults */
      }
      const pick = (list, prefix) =>
        Array.isArray(list) && list.length
          ? list.map((s) => String(s || '').replace(/\/+$/, ''))
          : [1, 2, 3, 4].map((n) => 'https://' + prefix + n + '.nhentai.net');
      this._servers = {
        images: pick(data && data.image_servers, 'i'),
        thumbs: pick(data && data.thumb_servers, 't'),
      };
      return this._servers;
    },

    async _thumbUrl(p) {
      if (!p) return '';
      const raw = String(p);
      if (/^https?:/.test(raw)) return raw;
      const servers = await this._cdn();
      return servers.thumbs[0] + '/' + fixPath(raw);
    },

    async _toItem(r) {
      return {
        id: String(r.id),
        title: r.english_title || r.japanese_title || String(r.id),
        subtitle: r.japanese_title || '',
        cover: await this._thumbUrl(r.thumbnail),
        coverAspect:
          r.thumbnail_width && r.thumbnail_height
            ? r.thumbnail_width / r.thumbnail_height
            : null,
        pages: r.num_pages || 0,
        likes: r.num_favorites || 0,
        language: languageOf(r.tag_ids),
        uploaded: r.upload_date ? formatDate(r.upload_date) : undefined,
        category: r.category ? String(r.category) : undefined,
      };
    },

    async _listing(params) {
      const page = Math.max(1, Number(params.page) || 1);
      const data = await this.http.json(API + '/search', {
        params: { query: params.query || '*', sort: params.sort || 'date', page },
      });
      if (!data || !Array.isArray(data.result)) {
        throw Jmlis.error('PARSE', '站点返回了无效结果');
      }
      const items = await Promise.all(data.result.map((r) => this._toItem(r)));
      const totalPages = data.num_pages != null ? Number(data.num_pages) : null;
      return {
        items,
        page,
        totalPages,
        total: data.total != null ? Number(data.total) : null,
        hasNext: Boolean(totalPages && page < totalPages),
      };
    },

    async feed(key, req) {
      const r = req || {};
      const opts = r.options || {};
      const cfgLang = (this.settings && this.settings.language) || '';
      if (key === 'category') {
        return this.search({
          keyword: '',
          page: r.page,
          cursor: r.cursor,
          filters: opts,
          common: r.common,
        });
      }
      const lang = defaultLanguageClause('', cfgLang);
      const clauses = commonPageClauses(r.common);
      const query = [lang].concat(clauses).filter(Boolean).join(' ') || '*';
      if (key === 'latest') {
        return this._listing({ query, sort: 'date', page: r.page });
      }
      const period = opts.period || 'popular-week';
      return this._listing({ query, sort: period, page: r.page });
    },

    async search(req) {
      const r = req || {};
      const f = r.filters || {};
      const keyword = String(r.keyword || '').trim();
      const cfgLang = (this.settings && this.settings.language) || '';
      const lang = f.language === '@setting' || f.language === undefined ? cfgLang : f.language;
      const words = [keyword, defaultLanguageClause(keyword, lang)];
      if (f.category) words.push('category:' + f.category);
      const clauses = commonPageClauses(r.common);
      for (const c of clauses) words.push(c);
      const query = words.filter(Boolean).join(' ').trim();
      return this._listing({ query: query || '*', sort: f.sort || 'date', page: r.page });
    },

    async searchSuggestions(keyword) {
      const kw = String(keyword || '').trim();
      const token = /(?:^|\s)(-?(?:[a-z]+:)?(?:"[^"]*"?|[^\s"]*))$/i.exec(kw);
      if (!token || !token[1]) return [];
      const start = kw.length - token[1].length;
      const text = token[1].replace(/^-/, '').replace(/"/g, '');
      const parts = text.split(':');
      if (parts.length > 2 || (parts.length === 2 && TAG_TYPES.indexOf(parts[0]) < 0)) return [];
      const query = parts[parts.length - 1];
      if (!query) return [];
      const body = { query, limit: 10 };
      if (parts.length === 2) body.type = parts[0];

      const res = await this.http.post(API + '/tags/search', {
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      });
      this.http.ensureOk(res);
      let rows;
      try {
        rows = JSON.parse(String(res.body || ''));
      } catch (_) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      if (!Array.isArray(rows)) throw Jmlis.error('PARSE', '媒体数据无效');
      const negative = token[1].charAt(0) === '-' ? '-' : '';
      return rows
        .filter((row) => row && TAG_TYPES.indexOf(row.type) >= 0 && typeof row.name === 'string')
        .map((row) => ({
          appendable: true,
          keyword: kw.slice(0, start) + negative + row.type + ':"' + row.name.replace(/["\\]/g, '') + '"',
          label: row.type + ':' + row.name,
          subtitle: '',
        }));
    },

    async related(workId) {
      const id = String(workId || '').trim();
      if (!/^\d{1,12}$/.test(id)) return { items: [], page: 1, hasNext: false };
      try {
        const data = await this.http.json(API + '/galleries/' + encodeURIComponent(id) + '/related');
        const list = Array.isArray(data)
          ? data
          : (data && Array.isArray(data.result) ? data.result : []);
        const items = await Promise.all(
          list.filter((r) => r && r.id).map((r) => this._toItem(r))
        );
        return { items, page: 1, hasNext: false };
      } catch (_) {
        return { items: [], page: 1, hasNext: false };
      }
    },

    async comments(value, req) {
      const r = req || {};
      const id = String(value || '').trim();
      const page = Math.max(1, Math.floor(Number(r.page) || 1));
      if (!/^\d{1,12}$/.test(id)) throw Jmlis.error('NOT_FOUND', '作品编号无效');
      if (r.parentId) return { items: [], page, hasNext: false };

      const data = await this.http.json(API + '/galleries/' + id + '/comments', {
        params: { page },
      });
      if (!data || !Array.isArray(data.result) || !Number.isInteger(data.num_pages)) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const items = data.result
        .map((c) => {
          if (!c || !c.id || String(c.gallery_id) !== id || typeof c.body !== 'string') {
            throw Jmlis.error('PARSE', '评论数据无效');
          }
          const body = String(c.body || '').replace(/\r\n/g, '\n').trim();
          const poster = c.poster || {};
          return {
            id: String(c.id),
            author: {
              name: String(poster.username || ''),
              avatar: poster.avatar_url || '',
            },
            body,
            date: Number(c.post_date) ? new Date(Number(c.post_date) * 1000).toISOString() : '',
            likes: 0,
            replyCount: 0,
            repliesAvailable: false,
            replies: [],
          };
        })
        .filter((c) => c.body.length > 0);
      return {
        items,
        page,
        hasNext: page < data.num_pages,
      };
    },

    async _fetchDetail(id) {
      this._ensure();
      const key = String(id || '').trim();
      const owner = String(this.invocationId || 'default');
      let requests = this._pageRequests.get(owner);
      if (!requests) {
        requests = new Map();
        this._pageRequests.set(owner, requests);
      }
      if (requests.has(key)) return requests.get(key);
      const pending = this._loadDetail(key);
      requests.set(key, pending);
      try {
        return await pending;
      } finally {
        requests.delete(key);
        if (!requests.size) this._pageRequests.delete(owner);
      }
    },

    async _loadDetail(id) {
      const d = await this.http.json(API + '/galleries/' + encodeURIComponent(id));
      if (!d || !d.id) throw Jmlis.error('NOT_FOUND', 'nhentai ' + id + ' 不存在');
      if (String(d.id) !== String(id)) throw Jmlis.error('PARSE', '源返回了不一致的作品标识');

      const byType = {};
      for (const t of d.tags || []) {
        if (!t || !t.type) continue;
        if (!byType[t.type]) byType[t.type] = [];
        byType[t.type].push(t);
      }

      const tags = TAG_GROUPS.filter(([type]) => byType[type]).map(([type, label]) => ({
        namespace: type,
        label,
        tags: byType[type].map((t) => {
          const name = String(t.name || '');
          const keyword = type + ':' + quoteTag(name);
          const item = { name, keyword, count: t.count };
          if (name && !/["\\]/.test(name)) {
            item.searchTerm = type + ':"' + name + '"';
          }
          return item;
        }),
      }));

      const servers = await this._cdn();
      const images = servers.images;
      const thumbServer = servers.thumbs[0];
      const pages = (d.pages || []).map((p, i) => {
        const cleanPath = fixPath(p.path);
        const primaryIdx = i % images.length;
        return {
          url: images[primaryIdx] + '/' + cleanPath,
          width: p.width,
          height: p.height,
          thumb: p.thumbnail ? thumbServer + '/' + fixPath(p.thumbnail) : '',
        };
      });
      this._pageCache.set(String(id), pages);

      const authors = []
        .concat(byType.artist || [], byType.group || [])
        .map((t) => String(t.name));
      const authorSearch = (byType.artist && byType.artist.length)
        ? { keyword: 'artist:' + quoteTag(String(byType.artist[0].name)) }
        : ((byType.group && byType.group.length)
          ? { keyword: 'group:' + quoteTag(String(byType.group[0].name)) }
          : undefined);
      const languages = (byType.language || [])
        .map((t) => String(t.name))
        .filter((n) => n !== 'translated')
        .map((n) => LANGUAGE_NAME_LABELS[n] || n);
      const titleObj = d.title || {};
      const coverPath = (d.cover && d.cover.path) || (d.thumbnail && d.thumbnail.path) || '';

      return {
        pages,
        detail: {
          id: String(d.id),
          title: titleObj.english || titleObj.japanese || titleObj.pretty || String(d.id),
          subtitle: titleObj.japanese || '',
          cover: await this._thumbUrl(coverPath),
          url: HOME + '/g/' + d.id + '/',
          authors,
          author: authors.length ? { name: authors[0], search: authorSearch } : undefined,
          authorSearch,
          category: (byType.category || []).map((t) => t.name).join(', '),
          language: languages.join(', '),
          pages: d.num_pages || pages.length,
          likes: String(d.num_favorites || 0),
          uploaded: formatDate(d.upload_date),
          tags,
          chapters: null,
          thumbnails: pages.map((p) => p.thumb),
        },
      };
    },

    async detail(id) {
      return (await this._fetchDetail(id)).detail;
    },

    async chapter(id) {
      this._ensure();
      const key = String(id || '').trim();
      let pages = this._pageCache.get(key);
      if (!pages) {
        pages = (await this._fetchDetail(key)).pages;
      }
      return {
        pages: pages.map((p) => ({
          url: p.url,
          width: p.width,
          height: p.height,
        })),
      };
    },
  });
})();
