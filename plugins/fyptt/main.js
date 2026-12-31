(() => {
  const BASE = 'https://fyptt.to';
  const SITE_DOMAINS = ['fyptt.to'];
  const ID_RE = /^[1-9]\d{0,11}$/;
  const SAFE_CATEGORY_RE = /^\/[a-z0-9][a-z0-9/_-]{0,80}\/$/i;
  const EXCLUDED_CATEGORY_RE = /^\/(?:wp-|feed\/|comments\/|page\/\d+\/|author\/|search\/|privacy|terms|contact|about|dmca|2257)/i;
  const EMBED_PATHS = new Set(['/fypttstr.php', '/fypttjwstrhls.php']);
  const MAX_BODY_BYTES = 4 * 1024 * 1024;

  function isValidCategoryPath(pathname) {
    const p = String(pathname || '');
    return SAFE_CATEGORY_RE.test(p) && !EXCLUDED_CATEGORY_RE.test(p) && !/\/\d+\/$/.test(p);
  }

  function isPrivateIp(host) {
    const h = String(host || '').toLowerCase();
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    if (h.startsWith('[') || h.includes(':')) return true;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  function isSiteHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    return SITE_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
  }

  function siteUrl(raw, base = BASE) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password) return null;
    if (!isSiteHost(u.hostname)) return null;
    return u;
  }

  function publicHttpsUrl(raw, base = BASE) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (isPrivateIp(u.hostname)) return null;
    return u;
  }

  function mediaUrl(raw) {
    const u = publicHttpsUrl(raw, BASE);
    return u && /\.(?:mp4|m3u8)$/i.test(u.pathname) ? u.href : '';
  }

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '影片编号无效');
    return id;
  }

  function checkListUrl(value, keyword = '', category = '') {
    const u = siteUrl(value, BASE);
    if (!u) throw Jmlis.error('CONFIG', '短视频分页数据无效');
    const path = category || '/';
    const isValidPath = u.pathname === path || (
      u.pathname.startsWith(`${path}page/`) &&
      /^[1-9]\d*\/$/.test(u.pathname.slice(`${path}page/`.length))
    );
    const sParam = u.searchParams ? (u.searchParams.get('s') || '') : '';
    if (!isValidPath || sParam !== keyword) {
      throw Jmlis.error('CONFIG', '短视频分页数据无效');
    }
    return u.href;
  }

  async function fetchDocument(ctx, url) {
    const res = await ctx.http.get(url, {
      headers: { Referer: `${BASE}/` },
      timeout: 30000,
    });
    if (res.status === 404) throw Jmlis.error('NOT_FOUND', '影片不存在');
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '短视频请求失败', { statusCode: res.status });
    }
    const finalUrl = siteUrl(res.url || url, url);
    if (!finalUrl) throw Jmlis.error('PARSE', '短视频数据解析失败');
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) throw Jmlis.error('PARSE', '短视频数据解析失败');
    return {
      doc: await Jmlis.html.parse(body),
      url: finalUrl.href,
      html: body,
    };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const c of doc.select('.fl-post-grid-post')) {
      const a = c.selectFirst('.fl-post-grid-image a');
      const img = c.selectFirst('.fl-post-grid-image img');
      if (!a || !img) continue;
      const u = siteUrl(a.attr('href'), BASE);
      if (!u) continue;
      const idMatch = /^\/([1-9]\d{0,11})\//.exec(u.pathname);
      const id = idMatch ? idMatch[1] : '';
      if (!id || seen.has(id)) continue;
      const titleEl = c.selectFirst('.fl-post-grid-title a');
      const title = Jmlis.utils.collapseWhitespace((titleEl ? titleEl.text() : '') || a.attr('title') || '');
      const coverUrl = publicHttpsUrl(img.attr('data-src') || img.attr('src') || '', u.href);
      if (!title || !coverUrl) continue;
      seen.add(id);
      const w = Number(img.attr('width'));
      const h = Number(img.attr('height'));
      const aspect = (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0 && w / h > 0.2 && w / h < 5.0)
        ? (w / h)
        : (9 / 16);
      const dateEl = c.selectFirst('.fl-post-grid-date');
      const uploaded = dateEl ? Jmlis.utils.collapseWhitespace(dateEl.text()) : '';
      const entry = {
        id,
        title,
        cover: coverUrl.href,
        coverAspect: aspect,
        url: u.href,
        mediaType: 'video',
      };
      if (uploaded) entry.uploaded = uploaded;
      items.push(entry);
    }
    return items;
  }

  async function fetchListing(ctx, req = {}, keyword = '', category = '') {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    const path = `${category || '/'}${page > 1 ? `page/${page}/` : ''}`;
    const defaultUrl = `${BASE}${path}${keyword ? `?s=${encodeURIComponent(keyword)}` : ''}`;
    const url = checkListUrl(req.cursor || defaultUrl, keyword, category);
    const { doc } = await fetchDocument(ctx, url);
    const nextEl = doc.selectFirst('a.page-numbers.next');
    const cursor = nextEl ? checkListUrl(nextEl.attr('href'), keyword, category) : undefined;
    const items = parseCards(doc);
    if (!items.length && !doc.selectFirst('.fl-post-grid, .fl-post-grid-empty')) {
      throw Jmlis.error('PARSE', '短视频数据解析失败');
    }
    return {
      items,
      page,
      hasNext: Boolean(cursor),
      cursor,
    };
  }

  async function fetchDetailDocument(ctx, value) {
    const id = validId(value);
    const result = await fetchDocument(ctx, `${BASE}/?p=${id}`);
    const u = siteUrl(result.url, BASE);
    const sParam = u && u.searchParams ? u.searchParams.get('p') : '';
    if (!u || !(u.pathname.startsWith(`/${id}/`) || (u.pathname === '/' && sParam === id))) {
      throw Jmlis.error('NOT_FOUND', '影片不存在');
    }
    return { id, ...result };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'fyptt',
    name: 'Fyptt',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'en',
    color: '#F34468',
    description: '竖屏短视频，支持连续播放和搜索',
    homepage: `${BASE}/`,
    domains: SITE_DOMAINS,
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[1-9]\\d{0,11}$',
    linkPatterns: ['fyptt\\.to/([1-9]\\d{0,11})/'],
    defaultFeed: 'latest',
    layout: 'shortVideo',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'latest', label: '最新', layout: 'shortVideo', pagination: 'infinite', detailLayout: 'standard' },
      {
        key: 'categories',
        label: '分类',
        layout: 'shortVideo',
        pagination: 'infinite',
        detailLayout: 'standard',
        options: [
          {
            key: 'category',
            label: '分类',
            default: '',
            dynamic: true,
            options: [],
          },
        ],
      },
    ],
    searchHint: '搜索作品名或标签',

    async filterOptions(req = {}) {
      if (req.scope !== 'feed' || req.feed !== 'categories' || req.filter !== 'category') {
        return [];
      }
      const { doc } = await fetchDocument(this, `${BASE}/`);
      const values = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const a of doc.select('nav a[href], #menu-menu-1 a[href]')) {
        const u = siteUrl(a.attr('href'), BASE);
        const label = Jmlis.utils.collapseWhitespace(a.text());
        if (!u || !isValidCategoryPath(u.pathname) || !label || seen.has(u.pathname)) continue;
        seen.add(u.pathname);
        values.push({ value: u.pathname, label });
      }
      if (!seen.size) throw Jmlis.error('PARSE', '未找到分类');
      return values;
    },

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req.options && req.options.category) || '');
        if (category && !isValidCategoryPath(category)) {
          throw Jmlis.error('CONFIG', '分类无效');
        }
        return fetchListing(this, req, '', category);
      }
      if (key !== 'latest') throw Jmlis.error('CONFIG', '未知视频列表');
      return fetchListing(this, req);
    },

    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      return keyword ? fetchListing(this, req, keyword) : { items: [], page: 1, hasNext: false };
    },

    async detail(value) {
      const { id, doc, url } = await fetchDetailDocument(this, value);
      const titleEl = doc.selectFirst('h1.fl-post-title, h1.entry-title');
      const ogTitle = doc.selectFirst('meta[property="og:title"]');
      const title = Jmlis.utils.collapseWhitespace(
        (titleEl ? titleEl.text() : '') || (ogTitle ? ogTitle.attr('content') : '')
      );
      const ogImage = doc.selectFirst('meta[property="og:image"]');
      const coverU = ogImage ? publicHttpsUrl(ogImage.attr('content'), url) : null;
      if (!title || !coverU) throw Jmlis.error('PARSE', '短视频数据解析失败');
      const ogW = doc.selectFirst('meta[property="og:image:width"]');
      const ogH = doc.selectFirst('meta[property="og:image:height"]');
      const featImg = doc.selectFirst('.fl-post-thumb img, .entry-content img');
      const w = Number((ogW && ogW.attr('content')) || (featImg && featImg.attr('width')) || 0);
      const h = Number((ogH && ogH.attr('content')) || (featImg && featImg.attr('height')) || 0);
      const coverAspect = (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0 && w / h > 0.2 && w / h < 5.0)
        ? (w / h)
        : (9 / 16);
      const dateMeta = doc.selectFirst('meta[property="article:published_time"]');
      const dateEl = doc.selectFirst('.fl-post-date, time[datetime], .entry-date');
      const uploaded = Jmlis.utils.collapseWhitespace(
        (dateMeta ? dateMeta.attr('content') : '') ||
        (dateEl ? (dateEl.attr('datetime') || dateEl.text()) : '') ||
        ''
      );
      const seenTags = new Set();
      const tags = [];
      for (const a of doc.select('a[rel="tag"], .fl-post-meta-terms a, .post-tags a, .entry-tags a')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        const lower = name.toLowerCase();
        if (!name || seenTags.has(lower)) continue;
        seenTags.add(lower);
        tags.push({ name, keyword: name });
      }
      const out = {
        id,
        title,
        cover: coverU.href,
        coverAspect,
        url,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
        singleChapterId: id,
        mediaType: 'video',
      };
      if (uploaded) out.uploaded = uploaded;
      return out;
    },

    async videos(value) {
      const { doc, html: detailHtml, url: detailUrl } = await fetchDetailDocument(this, value);
      let embed = '';
      let fallbackEmbed = '';
      for (const node of doc.select('iframe[src]')) {
        const u = siteUrl(node.attr('src'), detailUrl);
        if (!u) continue;
        if (EMBED_PATHS.has(u.pathname)) {
          embed = u.href;
          break;
        }
        if (!fallbackEmbed && /(?:\.php$|player|embed|str)/i.test(u.pathname)) {
          fallbackEmbed = u.href;
        }
      }
      if (!embed) embed = fallbackEmbed;

      const targets = [];
      if (embed) {
        try {
          const loaded = await fetchDocument(this, embed);
          targets.push({ doc: loaded.doc, html: loaded.html, referer: embed });
        } catch (_) {}
      }
      targets.push({ doc, html: detailHtml, referer: detailUrl });

      const videos = [];
      const seen = new Set();
      const pushMedia = (raw, referer) => {
        const url = mediaUrl(String(raw || '').replace(/\\\//g, '/'));
        if (!url || seen.has(url)) return;
        seen.add(url);
        const u = Jmlis.url.parse(url, referer);
        videos.push({
          url,
          quality: '0',
          label: '原画',
          format: u && /\.m3u8$/i.test(u.pathname) ? 'hls' : 'mp4',
          headers: { Referer: referer },
          preferred: videos.length === 0,
        });
      };

      for (const t of targets) {
        for (const s of t.doc.select('source[src], video[src]')) {
          pushMedia(s.attr('src'), t.referer);
        }
        const scriptUrlRe = /https?:\\?\/\\?\/[^'"\s<>\\]+?\.(?:m3u8|mp4)(?:\?[^'"\s<>\\]*)?/gi;
        let m;
        while ((m = scriptUrlRe.exec(t.html))) {
          pushMedia(m[0], t.referer);
        }
        if (videos.length) break;
      }
      if (!videos.length) throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
      return videos;
    },
  });
})();
