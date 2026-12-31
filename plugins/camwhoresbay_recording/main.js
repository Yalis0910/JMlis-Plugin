(() => {
  const BASE = 'https://www.camwhoresbay.com';
  const ID_RE = /^[1-9]\d{0,8}\/[a-z0-9-]+$/;

  function isPublicHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') || h.includes(':')) return false;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    return h.includes('.');
  }

  function publicHttpsUrl(value, base) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const u = Jmlis.url.parse(raw, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHostname(u.hostname)) return null;
    return u;
  }

  function videoPath(value) {
    const id = String(value || '');
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '录播不存在');
    return '/videos/' + id + '/';
  }

  async function fetchText(ctx, path) {
    const res = await ctx.http.get(BASE + path, {
      timeout: 15000,
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: BASE + '/' },
    });
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '录播请求失败', { statusCode: res.status });
    }
    return String(res.body || '');
  }

  function parseCard(a) {
    const img = a && a.selectFirst('img');
    if (!a || !img) return null;
    const url = Jmlis.url.parse(a.attr('href'), BASE);
    if (!url || url.hostname !== 'www.camwhoresbay.com') return null;
    const match = url.pathname.match(/^\/videos\/([1-9]\d{0,8})\/([a-z0-9-]+)\/$/);
    if (!match) return null;
    const id = match[1] + '/' + match[2];
    const title = Jmlis.utils.collapseWhitespace(a.attr('title') || img.attr('alt') || '');
    if (!title) return null;
    const cover = publicHttpsUrl(img.attr('data-original') || img.attr('data-src') || img.attr('src'));
    return {
      id,
      title,
      cover: cover ? cover.href : '',
      coverAspect: 16 / 9,
      url: url.href,
    };
  }

  async function fetchList(ctx, path, keyword, page) {
    let requestPath = path;
    if (page > 1) {
      const params = new URLSearchParams({
        mode: 'async',
        function: 'get_block',
        block_id: 'list_videos_videos_list_search_result',
        q: keyword,
        category_ids: '',
        sort_by: '',
        from_videos: String(page).padStart(2, '0'),
        from_albums: String(page).padStart(2, '0'),
      });
      requestPath += '?' + params.toString();
    }
    const doc = await Jmlis.html.parse(await fetchText(ctx, requestPath));
    const items = doc.select('a.thumb[href*="/videos/"]').map(parseCard).filter(Boolean);
    if (!items.length && !doc.selectFirst('.pagination')) {
      const hasSkeleton = Boolean(doc.selectFirst('title, .header, .headline, .list-videos, .empty-content, form[action*="search"]'));
      if (keyword && hasSkeleton) {
        return { items: [], page, hasNext: false };
      }
      throw Jmlis.error('PARSE', '录播数据无效');
    }
    const hasNext = doc.select('.pagination a').some((a) => /next/i.test(a.text()));
    return { items, page, hasNext };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'camwhoresbay_recording',
    name: 'CamwhoresBay 亚洲录播',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'recording',
    language: 'en',
    color: '#c93443',
    description: '韩国、日本与中国主播录播，支持搜索和 MP4 播放',
    homepage: 'https://www.camwhoresbay.com/',
    domains: ['camwhoresbay.com'],
    network: { mode: 'native', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: BASE + '/' },
    idPattern: '^[1-9]\\d{0,8}/[a-z0-9-]+$',
    linkPatterns: ['camwhoresbay\\.com/videos/(([1-9]\\d{0,8})/[a-z0-9-]+)/'],
    defaultFeed: 'korean',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'korean', label: '韩国', layout: 'grid', pagination: 'paged' },
      { key: 'japanese', label: '日本', layout: 'grid', pagination: 'paged' },
      { key: 'chinese', label: '中国', layout: 'grid', pagination: 'paged' },
    ],

    async feed(key, req = {}) {
      if (key !== 'korean' && key !== 'japanese' && key !== 'chinese') {
        throw Jmlis.error('CONFIG', '录播数据无效');
      }
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      return fetchList(this, '/search/' + key + '/', key, page);
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim().slice(0, 80);
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      return fetchList(this, '/search/' + encodeURIComponent(keyword).replace(/%20/g, '+') + '/', keyword, page);
    },

    async detail(value) {
      const path = videoPath(value);
      const doc = await Jmlis.html.parse(await fetchText(this, path));
      const h1 = doc.selectFirst('h1');
      const title = h1 ? Jmlis.utils.collapseWhitespace(h1.text()) : '';
      if (!title) throw Jmlis.error('NOT_FOUND', '录播不存在');
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      const thumbMeta = doc.selectFirst('meta[itemprop="thumbnailUrl"]');
      const poster = (ogImg ? ogImg.attr('content') : '') || (thumbMeta ? thumbMeta.attr('content') : '');
      const cover = publicHttpsUrl(poster);
      return {
        id: String(value),
        title,
        cover: cover ? cover.href : '',
        coverAspect: 16 / 9,
        url: BASE + path,
        chapters: null,
      };
    },

    async videos(value) {
      const path = videoPath(value);
      const html = await fetchText(this, path);
      const match = html.match(/video_url:\s*'([^']+)'/);
      if (!match) throw Jmlis.error('UNSUPPORTED', '录播暂不可用');
      const url = publicHttpsUrl(match[1]);
      if (!url || !/\.mp4\/?$/i.test(url.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '录播暂不可用');
      }
      return [{ url: url.href, format: 'mp4', label: '原画', preferred: true, headers: { Referer: BASE + '/' } }];
    },
  });
})();
