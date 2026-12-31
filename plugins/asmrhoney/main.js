(() => {
  const BASE = 'https://asmrhoney.com';
  const MAX_BODY_BYTES = 4 * 1024 * 1024;
  const CACHE_TTL_MS = 10 * 60 * 1000;
  const PAGE_SIZE = 48;
  const MAX_COLLECTION_DEPTH = 6;
  const MAX_COLLECTION_CHAPTERS = 300;
  const ALLOWED_AUDIO_EXTS = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac'];
  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,180}$/;
  const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,180}$/;
  const ID_RE = /^([cat]):([a-z0-9][a-z0-9-]{0,180})(?:\/t\/([a-z0-9][a-z0-9-]{0,180}))?$/;
  const LINK_ID_RE = /^(clip|collection)\/([a-z0-9][a-z0-9-]{0,180})$/;

  const REGION_OPTIONS = [
    { value: 'zh', label: '中文' },
    { value: 'jp-kr', label: '日韩音声' },
    { value: 'western', label: '欧美' },
    { value: 'all', label: '全部' },
  ];
  const SORT_OPTIONS = [
    { value: 'views', label: '播放量' },
    { value: 'recent', label: '最新' },
    { value: 'duration', label: '时长最长' },
    { value: 'title', label: '标题' },
  ];
  const AUDIO_SORT_OPTIONS = SORT_OPTIONS.filter((v) => v.value !== 'views');
  const KIND_OPTIONS = [
    { value: 'all', label: '全部' },
    { value: 'video', label: '视频' },
    { value: 'audio', label: '音频' },
  ];

  const VIDEO_FEED_OPTIONS = [
    { key: 'region', label: '地区', default: 'zh', options: REGION_OPTIONS },
    { key: 'sort', label: '排序', default: 'views', options: SORT_OPTIONS },
    { key: 'creator', label: '创作者', default: 'all', dynamic: true, dependsOn: ['region'], options: [] },
    { key: 'tag', label: '标签', default: 'all', dynamic: true, dependsOn: ['region', 'creator'], options: [] },
  ];
  const AUDIO_FEED_OPTIONS = [
    { key: 'region', label: '地区', default: 'zh', options: REGION_OPTIONS },
    { key: 'sort', label: '排序', default: 'recent', options: AUDIO_SORT_OPTIONS },
    { key: 'creator', label: '创作者', default: 'all', dynamic: true, dependsOn: ['region'], options: [] },
  ];
  const SEARCH_FILTERS = [
    { key: 'kind', label: '类型', default: 'all', options: KIND_OPTIONS },
    { key: 'region', label: '地区', default: 'all', options: REGION_OPTIONS },
    { key: 'sort', label: '排序', default: 'views', options: SORT_OPTIONS },
    { key: 'creator', label: '创作者', default: 'all', dynamic: true, dependsOn: ['region', 'kind'], options: [] },
    { key: 'tag', label: '标签', default: 'all', dynamic: true, dependsOn: ['region', 'creator', 'kind'], options: [] },
  ];

  const cache = new Map();

  function validSlug(value) {
    const result = String(value || '');
    if (!SLUG_RE.test(result)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return result;
  }

  function parseId(value) {
    const raw = String(value || '').trim();
    const linkMatch = LINK_ID_RE.exec(raw);
    if (linkMatch) {
      return { kind: linkMatch[1] === 'collection' ? 'col' : 'c', slug: linkMatch[2], track: '' };
    }
    const match = ID_RE.exec(raw);
    if (!match || (match[3] && match[1] !== 'a')) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return { kind: match[1], slug: match[2], track: match[3] || '' };
  }

  function formatDuration(raw) {
    if (typeof raw === 'string' && raw.includes(':')) return raw.trim();
    const total = Math.floor(Number(raw));
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = String(s).padStart(2, '0');
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
    return `${m}:${ss}`;
  }

  function safeUrl(raw) {
    const u = Jmlis.url.parse(String(raw || ''), BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return u.href;
  }

  function extOfUrl(urlStr) {
    const u = Jmlis.url.parse(urlStr, BASE);
    if (!u) return '';
    const parts = String(u.pathname || '').split('.');
    return parts.length > 1 ? parts.pop().toLowerCase() : '';
  }

  async function fetchJsonData(ctx, name) {
    if (!['audio', 'clips-search', 'streamers', 'triggers'].includes(name)) {
      throw Jmlis.error('CONFIG', '媒体数据无效');
    }
    const saved = cache.get(name);
    if (saved && Date.now() - saved.time < CACHE_TTL_MS) {
      return saved.value;
    }
    const res = await ctx.http.get(`${BASE}/data/${name}.json`);
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', `HTTP ${res.status}`, { statusCode: res.status });
    }
    const body = String(res.body || '');
    if (body.length > MAX_BODY_BYTES) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    let value;
    try {
      value = JSON.parse(body);
    } catch (_) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    if (!value || typeof value !== 'object') {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    cache.set(name, { time: Date.now(), value });
    return value;
  }

  async function fetchCatalog(ctx) {
    const [audio, clips, streamers] = await Promise.all([
      fetchJsonData(ctx, 'audio'),
      fetchJsonData(ctx, 'clips-search'),
      fetchJsonData(ctx, 'streamers'),
    ]);
    if (
      !Array.isArray(audio.tracks) ||
      !Array.isArray(audio.albums) ||
      !Array.isArray(clips.clips) ||
      !Array.isArray(streamers.streamers)
    ) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return {
      audio,
      clips: clips.clips,
      creators: new Map(streamers.streamers.map((v) => [v.slug, v])),
    };
  }

  function creatorLanguage(creator) {
    const values = Array.isArray(creator && creator.language) ? creator.language : [];
    return values.length === 1 && ['zh', 'ja', 'ko', 'en'].includes(values[0]) ? values[0] : '';
  }

  function mapItem(entry, kind, creators) {
    const slug = validSlug(entry && entry.slug);
    const creator = creators.get(entry && entry.creator);
    if (!entry || typeof entry.title !== 'string' || !entry.title.trim() || !creator) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    const language = kind === 'clip'
      ? (['zh', 'ja', 'ko', 'en'].includes(entry.language) ? entry.language : '')
      : creatorLanguage(creator);
    const prefix = kind === 'clip' ? 'c:' : kind === 'album' ? 'a:' : 't:';
    const cover = entry.coverWebpUrl || entry.coverUrl
      ? safeUrl(entry.coverWebpUrl || entry.coverUrl)
      : '';
    const item = {
      id: prefix + slug,
      title: entry.title,
      cover,
      coverAspect: kind === 'clip' ? 16 / 9 : 1,
      authors: [creator.displayName || creator.name].filter(Boolean),
    };
    const altTitles = [];
    const seenTitle = new Set([entry.title.trim().toLowerCase()]);
    for (const raw of [entry.title_en, entry.title_ja, entry.title_ko]) {
      if (typeof raw !== 'string') continue;
      const t = raw.trim();
      if (!t || seenTitle.has(t.toLowerCase())) continue;
      seenTitle.add(t.toLowerCase());
      altTitles.push(t);
    }
    if (altTitles.length) item.subtitle = altTitles.join(' / ');
    if (language) item.language = language;
    const formattedDur = formatDuration(entry.duration || entry.totalDuration);
    if (formattedDur) item.duration = formattedDur;
    if (entry.playCount != null) {
      const views = Number(entry.playCount);
      if (Number.isFinite(views) && views >= 0) {
        item.views = views;
        item.stats = { views };
      }
    }
    if (typeof entry.publishedAt === 'string' && entry.publishedAt.trim()) {
      const published = entry.publishedAt.trim();
      item.publishedAt = published;
      item.uploaded = published;
    }
    if (Array.isArray(entry.tags) && entry.tags.length) {
      const validTags = entry.tags.filter((t) => typeof t === 'string' && TAG_RE.test(t));
      if (validTags.length) item.tags = validTags;
    }
    return item;
  }

  async function listing(ctx, req, kind, keyword) {
    const selected = (req && (req.filters || req.options)) || {};
    const region = String(selected.region || (keyword ? 'all' : 'zh'));
    const sort = String(selected.sort || (kind === 'audio' ? 'recent' : 'views'));
    const creatorId = String(selected.creator || 'all');
    const tag = String(selected.tag || 'all');
    if (
      !['all', 'zh', 'jp-kr', 'western'].includes(region) ||
      !['views', 'recent', 'duration', 'title'].includes(sort) ||
      (creatorId !== 'all' && !SLUG_RE.test(creatorId)) ||
      (tag !== 'all' && !TAG_RE.test(tag)) ||
      !['all', 'video', 'audio'].includes(kind)
    ) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }

    const { audio, clips, creators } = await fetchCatalog(ctx);
    const rows = [];
    if (kind !== 'audio') {
      for (const value of clips) rows.push({ value, kind: 'clip' });
    }
    if (kind !== 'video' && tag === 'all') {
      for (const value of audio.albums) rows.push({ value, kind: 'album' });
      for (const value of audio.tracks) {
        if (!value.albumSlug) rows.push({ value, kind: 'track' });
      }
    }

    const query = String(keyword || '').toLowerCase();
    const filtered = rows.filter(({ value, kind: rowKind }) => {
      const creator = creators.get(value.creator);
      if (!creator || value.status !== 'published') return false;
      if (region !== 'all' && creator.region !== region) return false;
      if (creatorId !== 'all' && value.creator !== creatorId) return false;
      if (tag !== 'all' && (rowKind !== 'clip' || !Array.isArray(value.tags) || !value.tags.includes(tag))) {
        return false;
      }
      if (!query) return true;
      const fields = [
        value.title,
        value.title_en,
        value.title_ja,
        value.title_ko,
        creator.name,
        creator.displayName,
        ...(Array.isArray(creator.aliases) ? creator.aliases : []),
        ...(Array.isArray(value.tags) ? value.tags : []),
      ];
      return fields.some((text) => typeof text === 'string' && text.toLowerCase().includes(query));
    });

    filtered.sort((a, b) => {
      const av = a.value;
      const bv = b.value;
      const aViews = av.playCount == null ? null : Number(av.playCount);
      const bViews = bv.playCount == null ? null : Number(bv.playCount);
      let order = 0;
      if (sort === 'views') {
        order = aViews == null ? (bViews == null ? 0 : 1) : bViews == null ? -1 : bViews - aViews;
      } else if (sort === 'duration') {
        order = Number(bv.duration || bv.totalDuration || 0) - Number(av.duration || av.totalDuration || 0);
      } else if (sort === 'title') {
        order = String(av.title || '').localeCompare(String(bv.title || ''));
      } else {
        order = String(bv.publishedAt || '').localeCompare(String(av.publishedAt || ''));
      }
      return order || String(av.slug || '').localeCompare(String(bv.slug || ''));
    });

    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const slice = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    return {
      items: slice.map((row) => mapItem(row.value, row.kind, creators)),
      page,
      total: filtered.length,
      totalPages: Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)),
      hasNext: page * PAGE_SIZE < filtered.length,
    };
  }

  async function resolveWork(ctx, value) {
    const id = parseId(value);
    const { audio, clips, creators } = await fetchCatalog(ctx);
    let entry;
    if (id.kind === 'c') {
      entry = clips.find((row) => row.slug === id.slug);
    } else if (id.kind === 'col') {
      entry =
        clips.find((row) => row.kind === 'collection' && (row.collectionSlug === id.slug || row.slug === id.slug)) ||
        clips.find((row) => row.slug === id.slug);
    } else if (id.kind === 'a') {
      entry = audio.albums.find((row) => row.slug === id.slug);
    } else {
      entry = audio.tracks.find((row) => row.slug === id.slug && !row.albumSlug);
    }
    if (!entry || entry.status !== 'published') {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return { id, entry, audio, clips, creators };
  }

  function buildRelated(entry, kind, audio, clips, creators) {
    const entryTags = new Set(Array.isArray(entry.tags) ? entry.tags : []);
    const candidates = [];
    for (const row of clips) {
      if (row.status !== 'published' || !creators.has(row.creator)) continue;
      if (kind === 'clip' && row.slug === entry.slug) continue;
      candidates.push({ value: row, kind: 'clip' });
    }
    for (const row of audio.albums) {
      if (row.status !== 'published' || !creators.has(row.creator)) continue;
      if (kind === 'album' && row.slug === entry.slug) continue;
      candidates.push({ value: row, kind: 'album' });
    }
    for (const row of audio.tracks) {
      if (row.status !== 'published' || row.albumSlug || !creators.has(row.creator)) continue;
      if (kind === 'track' && row.slug === entry.slug) continue;
      candidates.push({ value: row, kind: 'track' });
    }
    const scored = [];
    for (const cand of candidates) {
      let score = 0;
      if (cand.value.creator === entry.creator) score += 1;
      if (entryTags.size && Array.isArray(cand.value.tags)) {
        for (const t of cand.value.tags) {
          if (entryTags.has(t)) score += 2;
        }
      }
      if (score > 0) scored.push({ cand, score });
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const pv = Number(b.cand.value.playCount || 0) - Number(a.cand.value.playCount || 0);
      if (pv) return pv;
      return String(b.cand.value.publishedAt || '').localeCompare(String(a.cand.value.publishedAt || ''));
    });
    const out = [];
    for (const row of scored.slice(0, 12)) {
      try {
        out.push(mapItem(row.cand.value, row.cand.kind, creators));
      } catch (_) {}
    }
    return out;
  }

  async function fetchClip(ctx, slug) {
    validSlug(slug);
    const res = await ctx.http.get(`${BASE}/data/clips/${slug}.json`);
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
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (_) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    const clip = parsed && parsed.clip;
    if (!clip || clip.slug !== slug || clip.status !== 'published') {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    return clip;
  }

  async function clipVideos(ctx, slug) {
    const clip = await fetchClip(ctx, slug);
    if (!clip.videoUrl) {
      throw Jmlis.error('UNSUPPORTED', '此影片暂无可用播放地址');
    }
    const url = safeUrl(clip.videoUrl);
    const ext = extOfUrl(url);
    if (!['mp4', 'm3u8'].includes(ext)) {
      throw Jmlis.error('UNSUPPORTED', '媒体格式不支持');
    }
    return [
      {
        quality: '原画',
        url,
        format: ext === 'm3u8' ? 'hls' : ext,
        label: '原画',
        preferred: true,
        headers: { Referer: `${BASE}/` },
      },
    ];
  }

  async function fetchCollection(ctx, slug) {
    validSlug(slug);
    const key = `collection:${slug}`;
    const saved = cache.get(key);
    if (saved && Date.now() - saved.time < CACHE_TTL_MS) {
      return saved.value;
    }
    const res = await ctx.http.get(`${BASE}/collection/${slug}/`);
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
    const doc = await Jmlis.html.parse(body);
    const rows = [];
    const seen = new Set();
    for (const card of doc.select('main .clip-grid a.clip-card[href]')) {
      const u = Jmlis.url.parse(card.attr('href'), BASE);
      if (!u || u.origin !== BASE) {
        continue;
      }
      const match = /^\/(clip|collection)\/([a-z0-9][a-z0-9-]{0,180})\/$/.exec(u.pathname);
      if (!match || seen.has(match[2])) {
        continue;
      }
      seen.add(match[2]);
      const h3 = card.selectFirst('h3');
      rows.push({
        slug: match[2],
        kind: match[1] === 'collection' ? 'directory' : 'video',
        name: (h3 ? h3.text() : '') || match[2],
      });
    }
    if (rows.length > 5000) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    cache.set(key, { time: Date.now(), value: rows });
    return rows;
  }

  async function collectCollectionVideos(ctx, baseNodeId, slug, depth, prefix, out, visited) {
    if (depth > MAX_COLLECTION_DEPTH || out.length >= MAX_COLLECTION_CHAPTERS || visited.has(slug)) {
      return;
    }
    visited.add(slug);
    const rows = await fetchCollection(ctx, slug);
    for (const row of rows) {
      if (out.length >= MAX_COLLECTION_CHAPTERS) break;
      if (row.kind === 'video') {
        out.push({
          id: `${baseNodeId}/v/${row.slug}`,
          title: prefix ? `${prefix} / ${row.name}` : row.name,
        });
      }
    }
    for (const row of rows) {
      if (out.length >= MAX_COLLECTION_CHAPTERS) break;
      if (row.kind === 'directory') {
        const nextPrefix = prefix ? `${prefix} / ${row.name}` : row.name;
        await collectCollectionVideos(
          ctx,
          `${baseNodeId}/d/${row.slug}`,
          row.slug,
          depth + 1,
          nextPrefix,
          out,
          visited
        );
      }
    }
  }

  async function resolveCollectionFolder(ctx, value, directory, entry) {
    if (directory !== value && !String(directory).startsWith(`${value}/d/`)) {
      throw Jmlis.error('NOT_FOUND', '目录不存在');
    }
    const path = directory === value ? [] : directory.slice(value.length + 3).split('/d/');
    if (path.length > 12) {
      throw Jmlis.error('PARSE', '媒体数据无效');
    }
    let rows = await fetchCollection(ctx, entry.collectionSlug || parseId(value).slug);
    for (const seg of path) {
      if (!rows.some((r) => r.kind === 'directory' && r.slug === seg)) {
        throw Jmlis.error('NOT_FOUND', '目录不存在');
      }
      rows = await fetchCollection(ctx, seg);
    }
    return rows;
  }

  function findAlbumTracks(audio, albumSlug) {
    const tracks = audio.tracks.filter(
      (t) => t && t.albumSlug === albumSlug && t.status === 'published'
    );
    tracks.sort((a, b) => Number(a.trackNo || 0) - Number(b.trackNo || 0));
    return tracks;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'asmrhoney',
    name: 'ASMRHoney',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'asmr',
    language: 'zh',
    color: '#9A6572',
    description: '中文与多语 ASMR 音视频，支持创作者和标签筛选',
    homepage: BASE,
    domains: ['asmrhoney.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    defaultFeed: 'videos',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'videos', label: '视频', options: VIDEO_FEED_OPTIONS, layout: 'grid', pagination: 'paged' },
      { key: 'audio', label: '音频', options: AUDIO_FEED_OPTIONS, layout: 'grid', pagination: 'paged' },
    ],
    searchFilters: SEARCH_FILTERS,
    linkPatterns: ['asmrhoney\\.com/((?:clip|collection)/[a-z0-9][a-z0-9-]{0,180})(?:/|[?#]|$)'],
    idPattern: '^(?:[cat]:[a-z0-9][a-z0-9-]{0,180}(?:/t/[a-z0-9][a-z0-9-]{0,180})?|(?:clip|collection)/[a-z0-9][a-z0-9-]{0,180})$',

    async feed(key, req) {
      if (key !== 'videos' && key !== 'audio') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      return listing(this, req, key === 'videos' ? 'video' : 'audio', '');
    },

    async search(req) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) {
        return { items: [], page: 1, hasNext: false };
      }
      if (keyword.length > 200) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const filters = (req && req.filters) || {};
      return listing(this, req, String(filters.kind || 'all'), keyword);
    },

    async filterOptions(req) {
      const filter = req && req.filter;
      if (filter === 'region') return REGION_OPTIONS;
      if (filter === 'sort') return req.feed === 'audio' ? AUDIO_SORT_OPTIONS : SORT_OPTIONS;
      if (filter === 'kind') return KIND_OPTIONS;
      if (filter !== 'creator' && filter !== 'tag') {
        return [];
      }
      const values = (req && req.values) || {};
      const region = String(values.region || (req.scope === 'search' ? 'all' : 'zh'));
      const kind = req.scope === 'search'
        ? String(values.kind || 'all')
        : req.feed === 'audio' ? 'audio' : 'video';
      const { audio, clips, creators } = await fetchCatalog(this);
      const rows = [
        ...(kind !== 'audio' ? clips : []),
        ...(kind !== 'video' ? [...audio.albums, ...audio.tracks.filter((r) => !r.albumSlug)] : []),
      ].filter(
        (row) =>
          row.status === 'published' &&
          creators.has(row.creator) &&
          (region === 'all' || creators.get(row.creator).region === region)
      );

      if (filter === 'creator') {
        const used = new Set(rows.map((row) => row.creator));
        return [
          { value: 'all', label: '全部' },
          ...[...creators.values()]
            .filter((row) => used.has(row.slug))
            .map((row) => ({
              value: validSlug(row.slug),
              label: String(row.displayName || row.name || ''),
            })),
        ];
      }

      const used = new Set(
        rows
          .filter((row) => !values.creator || values.creator === 'all' || row.creator === values.creator)
          .flatMap((row) => (Array.isArray(row.tags) ? row.tags : []))
      );
      const data = await fetchJsonData(this, 'triggers');
      if (!Array.isArray(data.triggers)) {
        throw Jmlis.error('PARSE', '媒体数据无效');
      }
      const seenTriggers = new Set();
      const tagOptions = [{ value: 'all', label: '全部' }];
      for (const row of data.triggers) {
        const slug = String((row && row.slug) || '');
        if (!slug || !TAG_RE.test(slug) || !used.has(slug) || seenTriggers.has(slug)) {
          continue;
        }
        seenTriggers.add(slug);
        tagOptions.push({ value: slug, label: String(row.label_zh || slug) });
      }
      return tagOptions;
    },

    async detail(workId) {
      const { id, entry, audio, clips, creators } = await resolveWork(this, workId);
      if (id.track) {
        throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      }
      const kind = id.kind === 'a' ? 'album' : id.kind === 't' ? 'track' : 'clip';
      const item = mapItem(entry, kind, creators);
      const triggerLabels = new Map();
      if (Array.isArray(entry.tags) && entry.tags.length) {
        try {
          const trig = await fetchJsonData(this, 'triggers');
          if (Array.isArray(trig.triggers)) {
            for (const t of trig.triggers) {
              if (t && typeof t.slug === 'string' && !triggerLabels.has(t.slug)) {
                triggerLabels.set(t.slug, String(t.label_zh || t.slug));
              }
            }
          }
        } catch (_) {}
      }
      const detailExtras = {
        authorSearch: { filters: { creator: entry.creator } },
      };
      if (Array.isArray(item.tags) && item.tags.length) {
        detailExtras.tags = item.tags.map((slug) => ({
          name: triggerLabels.get(slug) || slug,
          filters: { tag: slug },
        }));
      }
      const related = buildRelated(entry, kind, audio, clips, creators);
      if (related.length) {
        detailExtras.related = related;
      }

      if (entry.kind === 'collection') {
        const rootSlug = validSlug(entry.collectionSlug || entry.slug);
        const chapters = [];
        await collectCollectionVideos(this, item.id, rootSlug, 0, '', chapters, new Set());
        return {
          ...item,
          ...detailExtras,
          url: `${BASE}/collection/${rootSlug}/`,
          description: '',
          chapters: chapters.length > 0 ? chapters : null,
          singleChapterId: chapters.length === 1 ? chapters[0].id : null,
        };
      }

      if (kind === 'clip') {
        const clip = await fetchClip(this, entry.slug);
        return {
          ...item,
          ...detailExtras,
          description: typeof clip.description === 'string' ? clip.description : '',
          url: `${BASE}/clip/${entry.slug}/`,
          chapters: null,
          singleChapterId: '_',
        };
      }

      if (kind === 'album') {
        const tracks = findAlbumTracks(audio, entry.slug);
        const chapters = tracks.map((track, idx) => {
          const ext = String(track.format || '').toLowerCase();
          const title = String(track.title || `Track ${idx + 1}`);
          return {
            id: `${item.id}/t/${validSlug(track.slug)}`,
            title: ext ? `${title}.${ext}` : title,
          };
        });
        return {
          ...item,
          ...detailExtras,
          description: '',
          url: `${BASE}/creator/${entry.creator}/?media=audio`,
          chapters: chapters.length > 0 ? chapters : null,
          singleChapterId: chapters.length === 1 ? chapters[0].id : null,
        };
      }

      return {
        ...item,
        ...detailExtras,
        description: '',
        url: `${BASE}/creator/${entry.creator}/?media=audio`,
        chapters: [{ id: item.id, title: item.title }],
        singleChapterId: item.id,
      };
    },

    async videos(workId, chapterId) {
      const { id, entry, audio } = await resolveWork(this, workId);
      const wanted = String(chapterId || '').trim();
      const workNodeId = entry.kind === 'collection'
        ? `c:${entry.slug}`
        : (id.kind === 'a' ? `a:${entry.slug}` : id.kind === 't' ? `t:${entry.slug}` : `c:${entry.slug}`);

      if (entry.kind === 'collection') {
        let targetId = wanted;
        if (!targetId || targetId === '_') {
          const rootSlug = validSlug(entry.collectionSlug || entry.slug);
          const chapters = [];
          await collectCollectionVideos(this, workNodeId, rootSlug, 0, '', chapters, new Set());
          if (!chapters.length) {
            throw Jmlis.error('UNSUPPORTED', '此合集暂无可用播放地址');
          }
          targetId = chapters[0].id;
        }
        const match = /^(.*)\/v\/([a-z0-9-]+)$/.exec(targetId);
        if (!match) {
          throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
        }
        const rows = await resolveCollectionFolder(this, workNodeId, match[1], entry);
        const row = rows.find((r) => r.slug === match[2] && r.kind === 'video');
        if (!row) {
          throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
        }
        return clipVideos(this, row.slug);
      }

      if ((id.kind === 'c' || id.kind === 'col') && !id.track) {
        return clipVideos(this, entry.slug);
      }

      let track = null;
      if (id.kind === 't' && !id.track) {
        if (wanted && wanted !== '_' && wanted !== workId && wanted !== workNodeId) {
          throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
        }
        track = entry;
      } else if (id.kind === 'a') {
        const tracks = findAlbumTracks(audio, entry.slug);
        if (!wanted || wanted === '_') {
          track = tracks[0] || null;
        } else {
          const node = parseId(wanted);
          if (node.kind !== 'a' || node.slug !== entry.slug || !node.track) {
            throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
          }
          track = tracks.find((t) => t.slug === node.track) || null;
        }
      }

      if (!track) {
        throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      }
      const format = String(track.format || '').toLowerCase();
      if (!ALLOWED_AUDIO_EXTS.includes(format)) {
        throw Jmlis.error('UNSUPPORTED', '媒体格式不支持');
      }
      return [
        {
          quality: '原画',
          url: safeUrl(track.audioUrl),
          format,
          label: '原画',
          preferred: true,
          headers: { Referer: `${BASE}/` },
        },
      ];
    },
  });
})();
