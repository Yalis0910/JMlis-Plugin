/* Thumbzilla：静态 JSON 提取同站 MP4 元数据，不执行播放器脚本 */
(() => {
  const BASE = 'https://www.thumbzilla.com';
  const MAX_HTML_BYTES = 4 * 1024 * 1024;
  const MAX_JSON_BYTES = 128 * 1024;
  const VALID_SORTS = ['', 'views', 'rating', 'date', 'duration'];
  const SORT_OPTIONS = [
    { value: '', label: '相关度' },
    { value: 'views', label: '最多观看' },
    { value: 'rating', label: '评分' },
    { value: 'date', label: '最新' },
    { value: 'duration', label: '时长' },
  ];

  function validId(id) {
    const s = String(id == null ? '' : id).trim();
    if (!/^\d{1,15}$/.test(s)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return s;
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h.includes(':') || h.includes('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) return false;
    if (/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(h)) return false;
    return true;
  }

  function siteUrl(value, base) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (u.hostname !== 'thumbzilla.com' && !u.hostname.endsWith('.thumbzilla.com')) return null;
    return u;
  }

  function publicHttpsUrl(value, base) {
    const s = String(value == null ? '' : value).trim();
    if (!s || s.length > 16384) return '';
    const u = Jmlis.url.parse(s, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    if (!isPublicHost(u.hostname)) return '';
    u.hash = '';
    return u.href;
  }

  function isOk(res) {
    return Boolean(res && typeof res.status === 'number' && res.status >= 200 && res.status < 300);
  }

  function pageUrl(value, kind) {
    const u = siteUrl(value);
    const feedPath = '/most_viewed/';
    const validSearch = u && (
      /^\/search\/(?:views\/|rating\/|date\/|duration\/)?$/.test(u.pathname) ||
      /^\/category\/[a-z0-9_-]+\/$/i.test(u.pathname)
    );
    const validFeed = u && u.pathname === feedPath;
    const pageParam = u && u.searchParams.has('page') ? String(u.searchParams.get('page') || '') : '';
    if (!u || (kind === 'search' && !validSearch) || (kind === 'feed' && !validFeed) ||
        (u.searchParams.has('page') && !/^[1-9]\d{0,5}$/.test(pageParam))) {
      throw Jmlis.error('CONFIG', '视频列表地址无效');
    }
    return u.href;
  }

  async function getPage(http, url) {
    const res = await http.get(url, { timeout: 30000 });
    if (res.status === 404) {
      throw Jmlis.error('NOT_FOUND', '影片不存在', { statusCode: 404 });
    }
    if (!isOk(res)) {
      throw Jmlis.error('HTTP', '成人视频请求失败', { statusCode: res.status });
    }
    const finalParsed = siteUrl(res.url || url);
    if (!finalParsed) {
      throw Jmlis.error('BLOCKED', '站点跳转到非预期地址');
    }
    const body = String(res.body || '');
    if (body.length > MAX_HTML_BYTES) {
      throw Jmlis.error('PARSE', '影片页面过大');
    }
    const doc = await Jmlis.html.parse(body);
    const reqParsed = Jmlis.url.parse(url, BASE);
    if (finalParsed.pathname === '/' && reqParsed && reqParsed.pathname !== '/') {
      const bodyEl = doc.selectFirst('body');
      const notice = bodyEl ? bodyEl.text() : '';
      if (/disable access to our website/i.test(notice) && /verify your age|age verification/i.test(notice)) {
        throw Jmlis.error('BLOCKED', '访问受限');
      }
    }
    return { html: body, doc, url: finalParsed.href };
  }

  function parseCards(doc) {
    const items = [];
    const seen = new Set();
    for (const card of doc.select('article.video-box')) {
      const a = card.selectFirst('a[data-testid="plw_video_thumbnail_link"]');
      if (!a) continue;
      const u = siteUrl(a.attr('href'));
      const match = u && /^\/watch\/(\d{1,15})\/$/.exec(u.pathname);
      if (!match || seen.has(match[1])) continue;
      const titleEl = card.selectFirst('a.video-title-text');
      const title = Jmlis.utils.collapseWhitespace((titleEl ? titleEl.text() : '') || card.attr('aria-label'));
      if (!title) continue;
      const img = a.selectFirst('img');
      const rawCover = img ? (img.attr('data-src') || img.attr('src')) : '';
      const durationEl = card.selectFirst('.video-duration');
      const uploaderEl = card.selectFirst('.author-title-text');
      seen.add(match[1]);
      items.push({
        id: match[1],
        title,
        cover: publicHttpsUrl(rawCover),
        coverAspect: 16 / 9,
        duration: durationEl ? durationEl.text() : '',
        uploader: uploaderEl ? uploaderEl.text() : '',
        url: u.href,
      });
    }
    return items;
  }

  function extractJsonArraysAfterKey(html, keyRegex) {
    const results = [];
    let match;
    while ((match = keyRegex.exec(html))) {
      const start = match.index + match[0].length;
      if (html[start] !== '[') continue;
      let depth = 0;
      let inStr = false;
      let escaped = false;
      for (let i = start; i < html.length; i++) {
        const ch = html[i];
        if (inStr) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inStr = false;
        } else if (ch === '"') {
          inStr = true;
        } else if (ch === '[') {
          depth++;
        } else if (ch === ']') {
          depth--;
          if (depth === 0) {
            results.push(html.slice(start, i + 1));
            break;
          }
        }
      }
    }
    return results;
  }

  function qualityRank(q) {
    const s = String(q == null ? '' : q).toLowerCase();
    const m = /(\d+)/.exec(s);
    if (m) return Number(m[1]);
    if (s === 'auto' || s === 'hls') return 1;
    return 0;
  }

  function formatDuration(sec) {
    const total = Math.floor(Number(sec));
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function parseIsoDuration(iso) {
    const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(String(iso || '').trim());
    if (!m) return '';
    const sec = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
    return formatDuration(sec);
  }

  function parseJsonLd(html) {
    const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(String(html || ''))) !== null) {
      try {
        const obj = JSON.parse(m[1] || '');
        const list = Array.isArray(obj) ? obj : [obj];
        for (const item of list) {
          if (item && (item['@type'] === 'VideoObject' || item.uploadDate || item.duration)) {
            return item;
          }
        }
      } catch (_) {}
    }
    return null;
  }

  function parseQualityNum(raw) {
    if (Array.isArray(raw)) {
      let best = 0;
      for (const v of raw) {
        const n = parseInt(v, 10);
        if (Number.isFinite(n) && n > best) best = n;
      }
      return best;
    }
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  async function listing(http, url, req, kind) {
    const r = req && typeof req === 'object' ? req : {};
    const page = Math.max(1, Math.floor(Number(r.page) || 1));
    if (page > 1 && !r.cursor) {
      throw Jmlis.error('CONFIG', '请按顺序加载视频列表');
    }
    const { doc, url: finalUrl } = await getPage(http, pageUrl(r.cursor || url, kind));
    let cursor;
    let totalPages = page;
    const nextPageText = String(page + 1);
    for (const a of doc.select('a[href]')) {
      const text = Jmlis.utils.collapseWhitespace(a.text());
      try {
        const resolved = Jmlis.url.resolve(finalUrl, a.attr('href'));
        const next = pageUrl(resolved, kind);
        const parsed = Jmlis.url.parse(next);
        const pNum = parsed ? Number(parsed.searchParams.get('page')) : 0;
        if (Number.isSafeInteger(pNum) && pNum > totalPages) {
          totalPages = pNum;
        }
        if (!cursor && text === nextPageText && pNum === page + 1) {
          cursor = next;
        }
      } catch (_) {}
    }
    return { items: parseCards(doc), page, totalPages, hasNext: Boolean(cursor), cursor };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'thumbzilla',
    name: 'Thumbzilla',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'adult',
    language: 'en',
    color: '#FF9900',
    description: '成人视频，支持热门、搜索和多清晰度播放',
    homepage: BASE,
    domains: ['thumbzilla.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['thumbzilla\\.com/watch/(\\d+)/'],
    idPattern: '^\\d{1,15}$',
    defaultFeed: 'popular',
    searchHint: '搜索作品名或标签',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'popular', label: '热门', layout: 'grid', pagination: 'paged' },
      {
        key: 'categories',
        label: '分类',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'category', label: '分类', default: '', dynamic: true, options: [] },
        ],
      },
    ],
    searchFilters: [
      { key: 'sort', label: '排序', default: '', options: SORT_OPTIONS },
    ],

    async feed(key, req = {}) {
      if (key === 'categories') {
        const category = String((req && req.options && req.options.category) || '');
        if (!category) return listing(this.http, `${BASE}/most_viewed/`, req, 'feed');
        if (!/^\/[a-z0-9_-]+$/.test(category)) {
          throw Jmlis.error('CONFIG', '视频分类无效');
        }
        return listing(this.http, `${BASE}/category${category}/`, req, 'search');
      }
      if (key !== 'popular') {
        throw Jmlis.error('CONFIG', '未知视频列表');
      }
      return listing(this.http, `${BASE}/most_viewed/`, req, 'feed');
    },

    async filterOptions(req) {
      const r = req && typeof req === 'object' ? req : {};
      if (r.scope !== 'feed' || r.feed !== 'categories' || r.filter !== 'category') {
        return [];
      }
      const { doc } = await getPage(this.http, `${BASE}/categories/`);
      const options = [{ value: '', label: '全部' }];
      const seen = new Set();
      for (const link of doc.select('a[href^="/category/"]')) {
        const href = link.attr('href');
        const match = /^\/category\/([a-z0-9_-]+)\/$/i.exec(href || '');
        const label = link.text();
        if (!match || !label || seen.has(match[1].toLowerCase())) continue;
        seen.add(match[1].toLowerCase());
        options.push({ value: `/${match[1]}`, label });
        if (options.length > 500) {
          throw Jmlis.error('PARSE', '分类列表解析失败');
        }
      }
      if (options.length === 1) {
        throw Jmlis.error('PARSE', '未找到视频分类');
      }
      return options;
    },

    async search(req = {}) {
      const keyword = String((req && req.keyword) || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const sort = String((req && req.filters && req.filters.sort) || '');
      if (!VALID_SORTS.includes(sort)) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const url = `${BASE}/search/${sort ? `${sort}/` : ''}?query=${encodeURIComponent(keyword)}`;
      return listing(this.http, url, req, 'search');
    },

    async detail(value) {
      const id = validId(value);
      const { html, doc, url } = await getPage(this.http, `${BASE}/watch/${id}/`);
      const titleEl = doc.selectFirst('meta[property="og:title"]');
      const coverEl = doc.selectFirst('meta[property="og:image"]');
      const title = titleEl ? Jmlis.utils.collapseWhitespace(titleEl.attr('content')) : '';
      const cover = coverEl ? coverEl.attr('content') : '';
      if (!title) {
        throw Jmlis.error('PARSE', '成人视频详情解析失败');
      }

      const ld = parseJsonLd(html);
      const ogDesc = doc.selectFirst('meta[property="og:description"]') ||
        doc.selectFirst('meta[name="description"]');
      const descEl = doc.selectFirst('.video-description, [data-testid="video-description"]');
      const description = Jmlis.utils.collapseWhitespace(
        (ld && ld.description ? String(ld.description) : '') ||
        (descEl ? descEl.text() : '') ||
        (ogDesc ? ogDesc.attr('content') : '')
      );

      let duration = '';
      if (ld && ld.duration) duration = parseIsoDuration(ld.duration);
      if (!duration) {
        const durMeta = doc.selectFirst('meta[property="video:duration"]');
        const durEl = doc.selectFirst('.video-duration');
        duration = (durMeta ? formatDuration(durMeta.attr('content')) : '') ||
          (durEl ? Jmlis.utils.collapseWhitespace(durEl.text()) : '');
      }

      let views;
      if (ld && ld.interactionStatistic) {
        const list = Array.isArray(ld.interactionStatistic)
          ? ld.interactionStatistic
          : [ld.interactionStatistic];
        for (const st of list) {
          if (st && /WatchAction|View/i.test(String(st.interactionType || '')) && st.userInteractionCount != null) {
            const n = Number(st.userInteractionCount);
            if (Number.isFinite(n) && n >= 0) {
              views = Math.floor(n);
              break;
            }
          }
        }
      }
      if (views === undefined) {
        const viewsEl = doc.selectFirst('.views, .video-views, [data-testid*="view"]');
        if (viewsEl) {
          const parsed = Jmlis.utils.parseCount(viewsEl.text());
          if (Number.isFinite(parsed) && parsed >= 0) views = parsed;
        }
      }

      const likesEl = doc.selectFirst('.rating, .likes, .thumbs-up, [data-testid*="like"]');
      const likesText = likesEl ? Jmlis.utils.collapseWhitespace(likesEl.text()) : '';
      const likes = likesText ? likesText : undefined;

      const tags = [];
      const seenTags = new Set();
      const addTag = (raw) => {
        const name = Jmlis.utils.collapseWhitespace(String(raw || ''));
        if (name && name.length <= 64 && !seenTags.has(name)) {
          seenTags.add(name);
          tags.push({ name, keyword: name });
        }
      };
      for (const a of doc.select('.tags a, .video-tags a, .categories a[href^="/category/"], a[href^="/tags/"]')) {
        addTag(a.text());
      }
      if (!tags.length) {
        const kwMeta = doc.selectFirst('meta[name="keywords"]');
        if (kwMeta) {
          for (const part of String(kwMeta.attr('content') || '').split(',')) addTag(part);
        }
      }

      const authors = [];
      const seenAuthors = new Set();
      const scope = doc.selectFirst('main, .video-info, .watch-container') || doc;
      for (const el of scope.select('.author-title-text, .uploader a, .author a')) {
        const name = Jmlis.utils.collapseWhitespace(el.text());
        if (name && name.length <= 80 && !seenAuthors.has(name)) {
          seenAuthors.add(name);
          authors.push(name);
        }
      }
      if (!authors.length && ld && ld.author) {
        const aName = typeof ld.author === 'string' ? ld.author : (ld.author.name || '');
        if (String(aName).trim()) authors.push(String(aName).trim());
      }

      const stats = {};
      if (views !== undefined) stats.views = views;
      if (likes !== undefined) stats.likes = likes;
      const detailObj = {
        id,
        title,
        cover: publicHttpsUrl(cover),
        coverAspect: 16 / 9,
        url,
        description,
        duration,
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        authors,
        uploader: authors[0] || '',
        chapters: null,
        singleChapterId: id,
        related: parseCards(doc).filter((item) => item.id !== id),
      };
      if (views !== undefined) detailObj.views = views;
      if (likes !== undefined) detailObj.likes = likes;
      if (Object.keys(stats).length) detailObj.stats = stats;
      return detailObj;
    },

    async videos(value) {
      const id = validId(value);
      const { html, url: referer } = await getPage(this.http, `${BASE}/watch/${id}/`);
      let endpoint = '';
      const out = [];
      const seenUrls = new Set();
      const seenMp4Q = new Set();
      const blocks = extractJsonArraysAfterKey(html, /mediaDefinitions?"?\s*:\s*/g);
      for (const block of blocks) {
        let entries;
        try {
          entries = JSON.parse(block);
        } catch (_) {
          continue;
        }
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object') continue;
          if (entry.format === 'mp4' && !endpoint) {
            const u = siteUrl(entry.videoUrl);
            if (u && u.pathname === '/media/mp4/' && u.searchParams.has('s')) {
              endpoint = u.href;
            }
          } else if (entry.format === 'hls') {
            const url = publicHttpsUrl(entry.videoUrl);
            if (!url || seenUrls.has(url)) continue;
            const qNum = parseQualityNum(entry.quality);
            seenUrls.add(url);
            out.push({
              quality: qNum ? `${qNum}p` : 'auto',
              label: qNum ? `${qNum}P (HLS)` : 'HLS',
              url,
              format: 'hls',
              headers: { Referer: referer },
            });
          }
        }
      }

      if (endpoint) {
        try {
          const res = await this.http.get(endpoint, {
            headers: { Referer: referer },
            timeout: 30000,
          });
          if (isOk(res)) {
            const body = String(res.body || '');
            if (siteUrl(res.url || endpoint) && body.length <= MAX_JSON_BYTES) {
              const entries = JSON.parse(body);
              if (Array.isArray(entries)) {
                for (const entry of entries) {
                  if (!entry || (entry.format !== 'mp4' && entry.format !== 'hls')) continue;
                  const url = publicHttpsUrl(entry.videoUrl);
                  if (!url || seenUrls.has(url)) continue;
                  const qNum = parseQualityNum(entry.quality);
                  if (entry.format === 'mp4' && qNum > 0 && seenMp4Q.has(qNum)) continue;
                  if (entry.format === 'mp4' && qNum > 0) seenMp4Q.add(qNum);
                  seenUrls.add(url);
                  out.push({
                    quality: qNum ? `${qNum}p` : 'auto',
                    label: qNum
                      ? (entry.format === 'hls' ? `${qNum}P (HLS)` : `${qNum}P`)
                      : (entry.format === 'hls' ? 'HLS' : 'MP4'),
                    url,
                    format: entry.format,
                    headers: { Referer: referer },
                  });
                }
              }
            }
          }
        } catch (_) {}
      }

      out.sort((a, b) => {
        const diff = qualityRank(b.quality) - qualityRank(a.quality);
        if (diff !== 0) return diff;
        if (a.format === b.format) return 0;
        return a.format === 'mp4' ? -1 : 1;
      });
      if (!out.length) {
        throw Jmlis.error('UNSUPPORTED', '此影片没有可用的播放地址');
      }
      out[0].preferred = true;
      return out;
    },
  });
})();
