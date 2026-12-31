(() => {
  const BASE = 'https://hentaihaven.xxx';
  const API = `${BASE}/api/manga/`;
  const IMG_BASE = 'https://img.hentaihaven.xxx/';
  const PER_PAGE = 20;

  function decodeEntities(raw) {
    return String(raw == null ? '' : raw)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const cp = parseInt(hex, 16);
        return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);/g, (_, n) => {
        const cp = Number(n);
        return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
      });
  }

  function isPublicHostname(host) {
    const h = String(host || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
    if (h.startsWith('[') || /^[\d.]+$/.test(h)) return false;
    return h.includes('.');
  }

  function safeHttpsUrl(raw, base) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHostname(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function extractJsonLd(html) {
    const out = [];
    const re = /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(String(html || '')))) {
      try {
        out.push(JSON.parse(m[1].trim()));
      } catch (_) {}
    }
    return out;
  }

  function validId(v) {
    const id = String(v == null ? '' : v);
    if (!/^[a-z0-9-]{1,240}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '作品编号无效');
    }
    return id;
  }

  function normalizeCover(rawPath) {
    const p = String(rawPath == null ? '' : rawPath).trim();
    if (!p) return '';
    const candidate = /^https?:\/\//i.test(p) ? p : `${IMG_BASE}${p.replace(/^\/+/, '')}`;
    const u = safeHttpsUrl(candidate, BASE);
    return u ? u.href : '';
  }

  async function apiGet(ctx, params) {
    const res = await ctx.http.get(API, { params, timeout: 30000 });
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error(
        res.status === 403 ? 'CONFIRM_REQUIRED' : 'HTTP',
        'HentaiHaven 请求失败',
        { statusCode: res.status }
      );
    }
    try {
      const data = JSON.parse(String(res.body || ''));
      if (!data || !Array.isArray(data.data)) throw new Error('Invalid data');
      return data.data;
    } catch (_) {
      throw Jmlis.error('PARSE', 'HentaiHaven 返回的数据无效');
    }
  }

  function stripHtml(raw) {
    return decodeEntities(
      String(raw == null ? '' : raw)
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|blockquote|h[1-6])>/gi, '\n')
        .replace(/<[^>]+>/g, '')
    )
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractApiTags(v) {
    const out = [];
    const seen = new Set();
    const sources = [
      v && v.genres,
      v && v.tags,
      v && v.categories,
      v && v.meta && v.meta.vraven_genres,
      v && v.meta && v.meta.genres,
    ];
    for (const src of sources) {
      if (!Array.isArray(src)) continue;
      for (const entry of src) {
        const name = typeof entry === 'string'
          ? entry.trim()
          : (entry && typeof entry.name === 'string' ? entry.name.trim() : '');
        const clean = decodeEntities(name).trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  }

  function toItem(v) {
    const slug = validId(v && v.slug);
    const titleRaw = (v && v.title && v.title.rendered) || (v && v.title) || '';
    const title = decodeEntities(String(titleRaw)).trim();
    if (!title) return null;
    const thumbPath = v && v.meta ? v.meta.vraven_remote_thumbnail : '';
    const excerptRaw = (v && v.excerpt && v.excerpt.rendered) ||
      (v && v.description) ||
      (v && v.meta && v.meta.vraven_synopsis) ||
      '';
    const subtitle = stripHtml(excerptRaw).replace(/\n+/g, ' ').slice(0, 140);
    const tags = extractApiTags(v);
    const uploaded = String((v && (v.date || v.date_gmt || v.modified)) || '').trim();
    const item = {
      id: slug,
      title,
      cover: normalizeCover(thumbPath),
      coverAspect: 16 / 9,
      mediaType: 'video',
    };
    if (subtitle) item.subtitle = subtitle;
    if (tags.length) item.tags = tags;
    if (uploaded) item.uploaded = uploaded;
    return item;
  }

  async function fetchListing(ctx, req = {}, query, feedKey = 'trending') {
    const page = Math.max(1, Math.floor(Number(req.page) || 1));
    let params;
    if (query !== undefined) {
      params = { search: String(query).slice(0, 100), per_page: PER_PAGE, page };
    } else if (feedKey === 'latest') {
      params = { orderby: 'date', order: 'desc', per_page: PER_PAGE, page };
    } else if (feedKey === 'popular') {
      params = { trending_period: 'all', per_page: PER_PAGE, page };
    } else {
      params = { trending_period: 'monthly', per_page: PER_PAGE, page };
    }
    const rows = await apiGet(ctx, params);
    const items = [];
    for (const row of rows) {
      try {
        const mapped = toItem(row);
        if (mapped) items.push(mapped);
      } catch (_) {}
    }
    return { items, page, hasNext: rows.length >= PER_PAGE };
  }

  function parseQualityInfo(rawLabel, urlPath) {
    const label = String(rawLabel || '').trim();
    if (/\b(?:4k|uhd)\b/i.test(label)) return { rank: 2160, quality: '2160', label: label || '4K' };
    if (/\b(?:2k|qhd)\b/i.test(label)) return { rank: 1440, quality: '1440', label: label || '2K' };
    if (/\b(?:fhd|full\s*hd)\b/i.test(label)) return { rank: 1080, quality: '1080', label: label || '1080P' };
    if (/\bhd\b/i.test(label)) return { rank: 720, quality: '720', label: label || '720P' };
    const m = label.match(/(\d{3,4})\s*p?/i) || String(urlPath || '').match(/(?:^|[-_/])(\d{3,4})p?(?:[-_/.]|$)/i);
    if (m) {
      const n = Number(m[1]);
      if (n >= 144 && n <= 4320) {
        return { rank: n, quality: String(n), label: `${n}P` };
      }
    }
    const isHls = /\.m3u8$/i.test(String(urlPath || ''));
    return { rank: isHls ? 1 : 0, quality: isHls ? 'auto' : '0', label: isHls ? 'HLS' : 'MP4' };
  }

  function parseEpisodeSort(epId, label) {
    const m = /^episode-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(epId);
    if (m) {
      return { group: 0, num: Number(m[1]), key: epId };
    }
    const n = /^(\d+(?:\.\d+)?)$/.exec(epId);
    if (n) {
      return { group: 0, num: Number(n[1]), key: epId };
    }
    if (/\b(?:ova|sp|special)\b/i.test(`${epId} ${label}`)) {
      const sm = /(\d+(?:\.\d+)?)/.exec(epId);
      return { group: 1, num: sm ? Number(sm[1]) : 9999, key: epId };
    }
    return { group: 2, num: 9999, key: epId };
  }

  function formatEpisodeTitle(epId, rawText) {
    const text = Jmlis.utils.collapseWhitespace(rawText || '');
    if (text && text.length <= 48) return text;
    const m = /^episode-(\d+(?:\.\d+)?)$/i.exec(epId);
    if (m) return `第 ${m[1]} 集`;
    const n = /^(\d+(?:\.\d+)?)$/.exec(epId);
    if (n) return `第 ${n[1]} 集`;
    return epId.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function parseRelatedCards(doc, currentId) {
    const items = [];
    const seen = new Set();
    const roots = doc.select('.related-reading-wrap, .related-anime, .related-posts, .related-videos, .page-item-detail, .video-item');
    const pool = roots.length ? roots : doc.select('a[href*="/watch/"]');
    for (const node of pool) {
      const link = node.tag === 'a' ? node : node.selectFirst('a[href*="/watch/"]');
      if (!link) continue;
      const u = Jmlis.url.parse(link.attr('href'), BASE);
      if (!u || u.origin !== BASE) continue;
      const m = /^\/watch\/([a-z0-9-]{1,240})\/?$/i.exec(u.pathname);
      if (!m) continue;
      const rid = m[1].toLowerCase();
      if (rid === currentId || seen.has(rid)) continue;
      const img = node.selectFirst ? node.selectFirst('img') : null;
      const cover = img ? normalizeCover(img.attr('data-src') || img.attr('data-original') || img.attr('src')) : '';
      const titleEl = node.selectFirst ? node.selectFirst('h3, h4, .post-title, .title, .video-title') : null;
      const title = Jmlis.utils.collapseWhitespace(
        (titleEl ? titleEl.text() : '') ||
        link.attr('title') ||
        (img ? img.attr('alt') : '') ||
        link.text()
      );
      if (!title || !cover) continue;
      seen.add(rid);
      items.push({
        id: rid,
        title,
        cover,
        coverAspect: 16 / 9,
        mediaType: 'video',
      });
    }
    return items;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'hentaihaven',
    name: 'HentaiHaven',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'anime',
    language: 'en',
    color: '#9c4dcc',
    description: '里番热门、搜索与 HLS 播放',
    homepage: `${BASE}/`,
    domains: ['hentaihaven.xxx'],
    network: { mode: 'browser', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['hentaihaven\\.xxx/watch/([a-z0-9-]+)'],
    idPattern: '^[a-z0-9-]{1,240}$',
    defaultFeed: 'trending',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'trending', label: '热门', layout: 'grid', pagination: 'paged' },
      { key: 'latest', label: '最新', layout: 'grid', pagination: 'paged' },
      { key: 'popular', label: '排行', layout: 'grid', pagination: 'paged' },
    ],
    searchHint: '搜索作品名称或关键词',

    async feed(key, req = {}) {
      if (!['trending', 'latest', 'popular'].includes(key)) {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      return fetchListing(this, req, undefined, key);
    },

    async search(req = {}) {
      const q = String(req.keyword || '').trim();
      if (!q) return { items: [], page: 1, hasNext: false };
      return fetchListing(this, req, q);
    },

    async detail(value) {
      const id = validId(value);
      const url = `${BASE}/watch/${id}/`;
      const res = this.http.ensureOk(await this.http.get(url));
      const html = String(res.body || '');
      const doc = await Jmlis.html.parse(html);

      const ldNodes = [];
      function collectLd(node) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const item of node) collectLd(item);
          return;
        }
        ldNodes.push(node);
        if (Array.isArray(node['@graph'])) {
          for (const item of node['@graph']) collectLd(item);
        }
      }
      for (const parsed of extractJsonLd(html)) collectLd(parsed);
      const mainLd = ldNodes.find((n) => /VideoObject|TVSeries|CreativeWork|Article|Movie/i.test(String(n['@type'] || ''))) || null;

      const titleEl = doc.selectFirst('h1, .entry-title');
      const title = (titleEl ? Jmlis.utils.collapseWhitespace(titleEl.text()) : '') ||
        (mainLd && typeof mainLd.name === 'string' ? Jmlis.utils.collapseWhitespace(mainLd.name) : '') ||
        id;
      const ogImg = doc.selectFirst('meta[property="og:image"]');
      let coverRaw = ogImg ? ogImg.attr('content') : '';
      if (!coverRaw && mainLd && mainLd.thumbnailUrl) {
        coverRaw = Array.isArray(mainLd.thumbnailUrl) ? mainLd.thumbnailUrl[0] : mainLd.thumbnailUrl;
      }
      const coverUrl = safeHttpsUrl(coverRaw, url);

      const descEl = doc.selectFirst('.summary__content, .description-summary, .entry-content, [itemprop="description"]');
      const metaDesc = doc.selectFirst('meta[property="og:description"], meta[name="description"]');
      const description = stripHtml(
        (descEl ? descEl.innerHtml() : '') ||
        (mainLd && typeof mainLd.description === 'string' ? mainLd.description : '') ||
        (metaDesc ? metaDesc.attr('content') : '')
      );

      const seenTags = new Set();
      const tagItems = [];
      for (const a of doc.select('.genres-content a, .tags-content a, a[rel="tag"], a[href*="/genre/"], a[href*="/tag/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || seenTags.has(name)) continue;
        seenTags.add(name);
        tagItems.push({ name, keyword: name });
      }
      if (mainLd) {
        const ldTags = []
          .concat(Array.isArray(mainLd.genre) ? mainLd.genre : (mainLd.genre ? [mainLd.genre] : []))
          .concat(typeof mainLd.keywords === 'string' ? mainLd.keywords.split(',') : []);
        for (const rawTag of ldTags) {
          const name = Jmlis.utils.collapseWhitespace(String(rawTag || ''));
          if (!name || seenTags.has(name)) continue;
          seenTags.add(name);
          tagItems.push({ name, keyword: name });
        }
      }

      const authors = [];
      const seenAuthors = new Set();
      for (const a of doc.select('.author-content a, .artist-content a, .studio-content a, a[href*="/studio/"], a[href*="/brand/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || seenAuthors.has(name)) continue;
        seenAuthors.add(name);
        authors.push(name);
      }
      if (!authors.length && mainLd) {
        const creators = [].concat(mainLd.author || [], mainLd.creator || [], mainLd.productionCompany || []);
        for (const c of creators) {
          const name = typeof c === 'string' ? c.trim() : (c && typeof c.name === 'string' ? c.name.trim() : '');
          if (!name || seenAuthors.has(name)) continue;
          seenAuthors.add(name);
          authors.push(name);
        }
      }

      const timeEl = doc.selectFirst('time[datetime], [itemprop="uploadDate"], .post-on, .release-year');
      const uploaded = Jmlis.utils.collapseWhitespace(
        (mainLd && (mainLd.uploadDate || mainLd.datePublished)) ||
        (timeEl ? (timeEl.attr('datetime') || timeEl.attr('content') || timeEl.text()) : '')
      );

      let views = 0;
      const viewsEl = doc.selectFirst('.views, .post-views, [itemprop="interactionCount"]');
      if (viewsEl) {
        const parsed = Jmlis.utils.parseCount(viewsEl.attr('content') || viewsEl.text());
        if (Number.isFinite(parsed) && parsed > 0) views = parsed;
      }
      if (!views && mainLd && mainLd.interactionStatistic) {
        const list = Array.isArray(mainLd.interactionStatistic) ? mainLd.interactionStatistic : [mainLd.interactionStatistic];
        for (const st of list) {
          const cnt = Number(st && st.userInteractionCount);
          if (Number.isFinite(cnt) && cnt > 0) {
            views = Math.floor(cnt);
            break;
          }
        }
      }
      const stats = {};
      if (views > 0) stats.views = views;

      const chapters = [];
      const seen = new Set();
      const epPrefix = `/watch/${id}/`;
      for (const a of doc.select(`a[href*="/watch/${id}/"]`)) {
        const href = a.attr('href');
        const u = Jmlis.url.parse(href, url);
        if (!u || u.origin !== BASE) continue;
        if (!u.pathname.startsWith(epPrefix)) continue;
        const slug = u.pathname.slice(epPrefix.length).replace(/\/+$/, '');
        if (!slug || slug.includes('/') || !/^[a-z0-9][a-z0-9._-]{0,120}$/i.test(slug)) continue;
        const numericMatch = /^episode-(\d+)$/i.exec(slug);
        const chapterId = numericMatch ? numericMatch[1] : slug;
        if (seen.has(chapterId)) continue;
        seen.add(chapterId);
        chapters.push({
          id: chapterId,
          title: formatEpisodeTitle(slug, a.text()),
          url: u.href,
          _sort: parseEpisodeSort(slug, a.text()),
        });
      }
      chapters.sort((a, b) => {
        if (a._sort.group !== b._sort.group) return a._sort.group - b._sort.group;
        if (a._sort.num !== b._sort.num) return a._sort.num - b._sort.num;
        return a._sort.key.localeCompare(b._sort.key);
      });

      const detail = {
        id,
        title,
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url,
        description,
        chapters: chapters.length ? chapters.map(({ id: cid, title: ctitle, url: curl }) => ({ id: cid, title: ctitle, url: curl })) : null,
        singleChapterId: chapters.length ? chapters[0].id : id,
        mediaType: 'video',
        tags: tagItems.length ? [{ namespace: 'tag', label: '标签', tags: tagItems }] : [],
        authors,
        authorSearch: authors.length ? { keyword: authors[0] } : null,
        related: parseRelatedCards(doc, id),
      };
      if (uploaded) detail.uploaded = uploaded;
      if (views > 0) detail.views = views;
      if (Object.keys(stats).length) detail.stats = stats;
      return detail;
    },

    async videos(value, episodeId) {
      const detail = await this.detail(value);
      const episode = episodeId && episodeId !== '_' && episodeId !== detail.id
        ? (detail.chapters ? detail.chapters.find((row) => String(row.id) === String(episodeId)) : null)
        : (detail.chapters ? detail.chapters[0] : { id: detail.id, url: detail.url });
      if (!episode) {
        throw Jmlis.error('NOT_FOUND', '分集不存在');
      }

      const res = this.http.ensureOk(await this.http.get(episode.url));
      const html = String(res.body || '');
      const doc = await Jmlis.html.parse(html);
      const candidates = [];
      function addCandidate(rawUrl, rawLabel) {
        const u = safeHttpsUrl(rawUrl, episode.url);
        if (!u) return;
        const isHls = /\.m3u8$/i.test(u.pathname);
        const isMp4 = /\.mp4$/i.test(u.pathname);
        if (!isHls && !isMp4) return;
        candidates.push({ u, format: isHls ? 'hls' : 'mp4', rawLabel: rawLabel || '' });
      }
      function visit(node) {
        if (!node || typeof node !== 'object') return;
        if (node['@type'] === 'VideoObject' && typeof node.contentUrl === 'string') {
          addCandidate(node.contentUrl, node.videoQuality || '');
        }
        if (Array.isArray(node)) {
          for (const item of node) visit(item);
        }
        if (Array.isArray(node['@graph'])) {
          for (const item of node['@graph']) visit(item);
        }
      }
      for (const parsed of extractJsonLd(html)) {
        visit(parsed);
      }

      if (!candidates.length) {
        for (const el of doc.select('video source[src], video[src], source[data-src]')) {
          addCandidate(
            el.attr('src') || el.attr('data-src'),
            el.attr('label') || el.attr('size') || el.attr('data-res') || ''
          );
        }
      }

      if (!candidates.length) {
        const mediaRe = /https?:\/\/[^"'\\\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/gi;
        let mm;
        while ((mm = mediaRe.exec(html))) {
          addCandidate(mm[0].replace(/\\\//g, '/'), '');
        }
      }

      const seen = new Set();
      const out = [];
      for (const cand of candidates) {
        if (seen.has(cand.u.href)) continue;
        seen.add(cand.u.href);
        const info = parseQualityInfo(cand.rawLabel, cand.u.pathname);
        out.push({
          _rank: info.rank,
          url: cand.u.href,
          format: cand.format,
          quality: info.quality,
          label: info.label,
          headers: { Referer: episode.url },
        });
      }
      out.sort((a, b) => b._rank - a._rank);
      if (!out.length) {
        throw Jmlis.error('UNSUPPORTED', '此分集没有可用播放地址');
      }
      return out.map((entry, idx) => {
        const item = {
          url: entry.url,
          format: entry.format,
          quality: entry.quality,
          label: entry.label,
          headers: entry.headers,
        };
        if (idx === 0) item.preferred = true;
        return item;
      });
    },

    async webVideo(value, episodeId) {
      const detail = await this.detail(value);
      const episode = episodeId && episodeId !== '_' && episodeId !== detail.id
        ? (detail.chapters ? detail.chapters.find((row) => String(row.id) === String(episodeId)) : null)
        : (detail.chapters ? detail.chapters[0] : { id: detail.id, url: detail.url });
      if (!episode || !episode.url) return null;
      return {
        url: episode.url,
        navigationDomains: ['hentaihaven.xxx'],
      };
    },
  });
})();
