(() => {
  const BASE = 'https://hentaiasmr.moe';
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const CATEGORIES = {
    all: '',
    subtitled: 'category/' + encodeURIComponent('中文字幕'),
    chinese: 'category/chinese',
    english: 'category/english',
    otome: 'category/otome',
    erovoice: 'category/erovoice',
  };
  const CATEGORY_OPTIONS = [
    { value: 'subtitled', label: '中文字幕' },
    { value: 'chinese', label: '中文配音' },
    { value: 'english', label: '英语' },
    { value: 'otome', label: '乙女向' },
    { value: 'erovoice', label: '音声' },
    { value: 'all', label: '全部' },
  ];
  const SORT_OPTIONS = [
    { value: 'latest', label: '最新' },
    { value: 'popular', label: '热门' },
    { value: 'most-viewed', label: '播放量' },
    { value: 'longest', label: '时长最长' },
    { value: 'random', label: '随机' },
  ];
  const MEDIA_EXTS = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac', 'mp4', 'm3u8'];
  const SUB_EXTS = ['vtt', 'srt', 'lrc'];
  const FILTER_DEFS = [
    { key: 'category', label: '分类', default: 'all', options: CATEGORY_OPTIONS },
    { key: 'sort', label: '排序', default: 'latest', options: SORT_OPTIONS },
    { key: 'tag', label: '标签', default: '', dynamic: true, options: [] },
  ];

  function validId(value) {
    const id = String(value || '').trim();
    if (!/^(?:[a-z0-9._~-]|%[0-9a-f]{2}){1,600}$/i.test(id)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    let decoded;
    try {
      decoded = decodeURIComponent(id);
    } catch (_) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    if (!decoded || decoded === '.' || decoded === '..' || /[\x00-\x1f\x7f/\\?#]/.test(decoded)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return /^rj[0-9]+$/i.test(id) ? id.toLowerCase() : id;
  }

  function safeMedia(raw, extensions) {
    const u = Jmlis.url.parse(String(raw || ''), BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || u.hash) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    const parts = String(u.pathname || '').split('.');
    const extension = parts.length > 1 ? parts.pop().toLowerCase() : '';
    if (!extensions.includes(extension)) {
      throw Jmlis.error('UNSUPPORTED', '媒体格式不支持');
    }
    return {
      url: u.href,
      extension,
      identity: `${u.hostname}${u.pathname}`,
    };
  }

  function safeMediaOrNull(raw) {
    const u = Jmlis.url.parse(String(raw || ''), BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || u.hash) {
      return null;
    }
    const parts = String(u.pathname || '').split('.');
    const extension = parts.length > 1 ? parts.pop().toLowerCase() : '';
    if (!extension) return null;
    return {
      url: u.href,
      extension,
      identity: `${u.hostname}${u.pathname}`,
    };
  }

  function safeCover(raw) {
    const u = Jmlis.url.parse(String(raw || '').trim(), BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || u.hash) {
      return '';
    }
    const host = String(u.hostname || '').toLowerCase();
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.home.arpa') ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
      host.includes(':')
    ) {
      return '';
    }
    return u.href;
  }

  async function fetchHtml(ctx, path, params) {
    const opts = params && Object.keys(params).length ? { params } : undefined;
    const res = await ctx.http.get(BASE + path, opts);
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `HTTP ${res.status}`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return body;
  }

  async function listing(ctx, req, keyword) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const selected = (req && (req.filters || req.options)) || {};
    const category = String(selected.category || 'all');
    const sort = String(selected.sort || 'latest');
    const tag = String(selected.tag || '').trim();
    if (
      !Object.prototype.hasOwnProperty.call(CATEGORIES, category) ||
      !['latest', 'popular', 'most-viewed', 'longest', 'random'].includes(sort) ||
      tag.length > 120 ||
      /[\x00-\x1f\x7f/\\]/.test(tag)
    ) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    const section = tag && category === 'all' ? `tag/${encodeURIComponent(tag)}` : CATEGORIES[category];
    const path = '/' + (section ? `${section}/` : '') + (page > 1 ? `page/${page}/` : '');
    const params = {};
    if (keyword) params.s = keyword;
    if (sort !== 'latest') params.filter = sort;
    if (tag && category !== 'all') params.tag = tag;

    const html = await fetchHtml(ctx, path, params);
    const doc = await Jmlis.html.parse(html);
    const items = [];
    const seen = new Set();

    for (const card of doc.select('article.loop-video')) {
      const link = card.selectFirst('a[href][title]') || card.selectFirst('a[href]');
      if (!link) continue;
      const u = Jmlis.url.parse(link.attr('href'), BASE);
      if (!u || u.origin !== BASE) continue;
      const match = /^\/((?:[a-z0-9._~-]|%[0-9a-f]{2}){1,600})\.html\/?$/i.exec(u.pathname);
      const headerEl = card.selectFirst('.entry-header');
      const title = link.attr('title') || (headerEl ? headerEl.text() : '');
      if (!match || !title) continue;
      let id;
      try {
        id = validId(match[1]);
      } catch (_) {
        continue;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      const img = card.selectFirst('img');
      const durEl = card.selectFirst('.duration');
      items.push({
        id,
        title,
        cover: img ? safeCover(img.attr('data-src') || img.attr('src') || '') : '',
        coverAspect: 1,
        duration: durEl ? durEl.text() : '',
      });
    }

    let hasNext = false;
    let totalPages = page;
    for (const a of doc.select('.pagination a[href]')) {
      const next = Jmlis.url.parse(a.attr('href'), BASE);
      if (!next || next.origin !== BASE) continue;
      const pathMatch = /\/page\/(\d+)\/?$/.exec(next.pathname);
      const pagedStr = next.searchParams ? (next.searchParams.get('paged') || '') : '';
      const number = Number((pathMatch ? pathMatch[1] : '') || pagedStr || 0);
      let nextSection;
      let expected;
      try {
        nextSection = decodeURIComponent(next.pathname.replace(/\/page\/\d+\/?$/, '').replace(/\/$/, '') || '/');
        expected = decodeURIComponent(section ? `/${section}` : '/');
      } catch (_) {
        continue;
      }
      if (nextSection === expected) {
        totalPages = Math.max(totalPages, number);
        if (number > page) hasNext = true;
      }
    }

    return { items, page, hasNext, totalPages };
  }

  async function readWork(ctx, value) {
    const id = validId(value);
    const html = await fetchHtml(ctx, `/${id}.html`, {});
    const doc = await Jmlis.html.parse(html);
    const titleEl = doc.selectFirst('h1.entry-title, h2.entry-title, h1, h2');
    const pageTitle = titleEl ? titleEl.text() : '';
    if (!pageTitle) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }

    let language = '';
    const authors = [];
    const authorSeen = new Set();
    const tags = [];
    const tagSeen = new Set();
    for (const a of doc.select('#video-about .tags-list a[href]')) {
      const u = Jmlis.url.parse(a.attr('href'), BASE);
      const label = Jmlis.utils.collapseWhitespace(a.text());
      if (!u) continue;
      let p;
      try {
        p = decodeURIComponent(u.pathname);
      } catch (_) {
        continue;
      }
      const pLower = p.toLowerCase();
      if (pLower === '/category/chinese' || pLower === '/category/chinese/') language = 'chineseSpoken';
      if (pLower === '/category/中文字幕' || pLower === '/category/中文字幕/') language = 'chineseSubtitled';

      if (!label) continue;
      const tagMatch = /^\/tag\/([^/]+)\/?$/i.exec(p);
      const catMatch = /^\/category\/([^/]+)\/?$/i.exec(p);
      const isAuthorLink = /^\/(?:actor|cv|va|circle|maker|creator|voice|author)\//i.test(pLower);
      if (isAuthorLink && !authorSeen.has(label.toLowerCase())) {
        authorSeen.add(label.toLowerCase());
        authors.push(label);
      }
      if (!tagSeen.has(label.toLowerCase())) {
        tagSeen.add(label.toLowerCase());
        if (tagMatch) {
          tags.push({ name: label, filters: { tag: tagMatch[1] } });
        } else if (catMatch) {
          tags.push({ name: label, keyword: label });
        } else {
          tags.push({ name: label, keyword: label });
        }
      }
    }

    const coverMeta = doc.selectFirst('meta[property="og:image"]');
    const cover = coverMeta ? safeCover(coverMeta.attr('content') || '') : '';
    const descMeta = doc.selectFirst('meta[name="description"]');
    const description = descMeta ? (descMeta.attr('content') || '') : '';

    const blocks = [];
    const pushRe = /playlist\.push\(\s*\{([\s\S]*?)\}\s*\);/g;
    let m;
    while ((m = pushRe.exec(html)) !== null) {
      blocks.push(m[1]);
    }
    if (!blocks.length) {
      const single = /jwplayer\(\s*["']player["']\s*\)\.setup\(\s*\{([\s\S]*?)\}\s*\);/.exec(html);
      if (single) blocks.push(single[1]);
    }

    const parsed = [];
    for (const block of blocks) {
      const fileEntries = [];
      const fileRe = /\bfile\s*:\s*("(?:\\.|[^"\\])*")/g;
      let fm;
      while ((fm = fileRe.exec(block)) !== null) {
        let rawFile;
        try {
          rawFile = JSON.parse(fm[1]);
        } catch (_) {
          continue;
        }
        const objStart = block.lastIndexOf('{', fm.index);
        const objEnd = block.indexOf('}', fm.index);
        const entrySlice = block.slice(
          objStart >= 0 ? objStart : 0,
          objEnd >= 0 ? objEnd + 1 : block.length,
        );
        const labelMatch = /\blabel\s*:\s*("(?:\\.|[^"\\])*")/.exec(entrySlice);
        let entryLabel = '';
        if (labelMatch) {
          try {
            entryLabel = String(JSON.parse(labelMatch[1]) || '').trim();
          } catch (_) {}
        }
        fileEntries.push({ url: rawFile, label: entryLabel });
      }
      if (!fileEntries.length) {
        continue;
      }
      if (pageTitle && blocks.length === 1 && fileEntries.every((f) => !f.url)) {
        continue;
      }
      const sources = [];
      const captions = [];
      const sourceSeen = new Set();
      const captionSeen = new Set();
      for (const entry of fileEntries) {
        if (!entry.url) continue;
        const media = safeMediaOrNull(entry.url);
        if (!media) continue;
        if (SUB_EXTS.includes(media.extension)) {
          if (!captionSeen.has(media.identity)) {
            captionSeen.add(media.identity);
            captions.push(media);
          }
        } else if (MEDIA_EXTS.includes(media.extension)) {
          if (!sourceSeen.has(media.identity)) {
            sourceSeen.add(media.identity);
            sources.push({ ...media, label: entry.label });
          }
        }
      }
      if (!sources.length) {
        continue;
      }
      const titleMatch = /\btitle\s*:\s*("(?:\\.|[^"\\])*")/.exec(block);
      let name = '';
      if (titleMatch) {
        try {
          name = JSON.parse(titleMatch[1]);
        } catch (_) {
          name = '';
        }
      }
      parsed.push({
        source: sources[0],
        sources,
        captions,
        name: String(name || `Track ${parsed.length + 1}`),
      });
    }

    if (parsed.length > 500) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }

    const tracks = await Jmlis.utils.mapLimit(parsed, 8, async (track) => {
      const trackHash = await Jmlis.crypto.md5(track.source.identity);
      const subtitles = await Jmlis.utils.mapLimit(track.captions, 4, async (caption) => {
        const subHash = await Jmlis.crypto.md5(caption.identity);
        return {
          url: caption.url,
          extension: caption.extension,
          id: `${id}/s/${subHash}`,
        };
      });
      return {
        id: `${id}/t/${trackHash}`,
        name: track.name,
        source: track.source,
        sources: track.sources,
        subtitles,
      };
    });

    return { id, title: pageTitle, cover, description, language, authors, tags, tracks };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'hentaiasmr',
    name: 'Hentai ASMR',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'asmr',
    language: 'zh',
    color: '#765A80',
    description: '中文配音与汉化同人音声，支持多轨音频播放',
    homepage: BASE,
    domains: ['hentaiasmr.moe'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    defaultFeed: 'browse',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'browse', label: '浏览', options: FILTER_DEFS, layout: 'grid', pagination: 'paged' },
    ],
    searchFilters: FILTER_DEFS,
    linkPatterns: ['hentaiasmr\\.moe/([^/?#]{1,600})\\.html'],
    idPattern: '^(?:[a-zA-Z0-9._~-]|%[0-9a-fA-F]{2}){1,600}$',

    async feed(key, req) {
      if (key !== 'browse') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      return listing(this, req, '');
    },

    async search(req) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) {
        return { items: [], page: 1, hasNext: false };
      }
      if (keyword.length > 200) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      return listing(this, req, keyword);
    },

    async filterOptions(req) {
      const filter = req && req.filter;
      if (filter === 'category') return CATEGORY_OPTIONS;
      if (filter === 'sort') return SORT_OPTIONS;
      if (filter === 'tag') {
        const options = [{ value: '', label: '全部' }];
        const seen = new Set(['']);
        try {
          const html = await fetchHtml(this, '/', {});
          const doc = await Jmlis.html.parse(html);
          for (const a of doc.select('a[href*="/tag/"]')) {
            const u = Jmlis.url.parse(a.attr('href'), BASE);
            if (!u || u.origin !== BASE) continue;
            let p;
            try {
              p = decodeURIComponent(u.pathname);
            } catch (_) {
              continue;
            }
            const m = /^\/tag\/([^/]+)\/?$/i.exec(p);
            const label = Jmlis.utils.collapseWhitespace(a.text());
            if (!m || !label || m[1].length > 120 || seen.has(m[1])) continue;
            seen.add(m[1]);
            options.push({ value: m[1], label });
          }
        } catch (_) {}
        return options;
      }
      return [];
    },

    async detail(workId) {
      const work = await readWork(this, workId);
      const chapters = work.tracks.map((track) => ({
        id: track.id,
        title: `${track.name}.${track.source.extension}`,
      }));
      const out = {
        id: work.id,
        title: work.title,
        cover: work.cover,
        coverAspect: 1,
        description: work.description,
        url: `${BASE}/${work.id}.html`,
        chapters: chapters.length > 0 ? chapters : null,
        singleChapterId: chapters.length === 1 ? chapters[0].id : null,
      };
      if (work.language) {
        out.language = work.language;
      }
      if (work.authors && work.authors.length) {
        out.authors = work.authors;
        out.authorSearch = { keyword: work.authors[0] };
      }
      const tags = Array.isArray(work.tags) ? work.tags.slice() : [];
      if (/^rj[0-9]{5,12}$/i.test(work.id)) {
        const rj = work.id.toUpperCase();
        if (!tags.some((t) => (typeof t === 'string' ? t : t.name).toUpperCase() === rj)) {
          tags.unshift({ name: rj, keyword: rj });
        }
      }
      if (tags.length) {
        out.tags = tags;
      }
      return out;
    },

    async videos(workId, chapterId) {
      const work = await readWork(this, workId);
      if (!work.tracks.length) {
        throw Jmlis.error('UNSUPPORTED', '此作品暂无可用播放地址');
      }
      const wanted = String(chapterId || '').trim();
      const track = !wanted || wanted === '_'
        ? work.tracks[0]
        : work.tracks.find((t) => t.id === wanted);
      if (!track) {
        throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      }
      const list = Array.isArray(track.sources) && track.sources.length ? track.sources : [track.source];
      return list.map((src, idx) => {
        const quality = String(src.label || (idx === 0 ? '原画' : src.extension.toUpperCase()));
        return {
          quality,
          url: src.url,
          format: src.extension === 'm3u8' ? 'hls' : src.extension,
          label: quality,
          preferred: idx === 0,
          headers: { Referer: `${BASE}/` },
        };
      });
    },
  });
})();
