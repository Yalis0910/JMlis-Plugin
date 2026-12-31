(() => {
  const BASE = 'https://vod.sooplive.co.kr';
  const VOD = `${BASE}/player/`;
  const SEARCH_API = 'https://sch.sooplive.co.kr/api.php';
  const VIDEO_API = 'https://api.m.sooplive.co.kr/station/video/a/view';
  const COMMENT_API = 'https://api.m.sooplive.co.kr/station/comment/a/list';
  const FILE_TYPE = 'CATCH';
  const ID_RE = /^[1-9]\d{0,11}$/;
  const PART_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
  const FEED_QUERIES = {
    sexyDance: '섹시댄스',
    bikini: '비키니',
    lingerie: '란제리',
  };
  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
  const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'li', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '视频不存在');
    return id;
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local')) return false;
    if (h.startsWith('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    return h.includes('.');
  }

  function publicHttpsUrl(raw, base = VOD, upgradeHttp = false) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.username || u.password || u.port) return null;
    if (u.protocol === 'http:' && upgradeHttp) {
      u.protocol = 'https:';
    }
    if (u.protocol !== 'https:' || !isPublicHost(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function coverUrl(value) {
    const u = publicHttpsUrl(value, VOD, true);
    return u ? u.href : '';
  }

  function matchesFocus(row) {
    if (!row || row.file_type !== FILE_TYPE || String(row.vod_category) !== '00130000') return false;
    const tags = (Array.isArray(row.hash_tags) ? row.hash_tags : [])
      .filter((x) => typeof x === 'string')
      .map((x) => x.trim());
    const has = (re) => tags.some((tag) => re.test(tag));
    return has(/^(?:섹시댄스|섹시여캠|섹시남캠|비키니|란제리)$/) ||
      (has(/^(?:여캠|남캠|신입여캠|신입남캠)$/) && has(/^섹시$/) && has(/^댄스$/));
  }

  function formatTags(values) {
    const tags = (Array.isArray(values) ? values : [])
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => {
        const name = x.trim();
        return { name, keyword: name };
      });
    return tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [];
  }

  function formatDurationSeconds(totalSeconds) {
    const sec = Math.floor(Number(totalSeconds) || 0);
    if (sec <= 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function parseDuration(row) {
    const ms = Number(row && (row.total_file_duration ?? row.vod_duration));
    if (Number.isFinite(ms) && ms > 0) return formatDurationSeconds(ms / 1000);
    const raw = String((row && row.duration) || '').trim();
    const parts = raw.split(':');
    if (parts.length >= 2 && parts.every((x) => /^\d+$/.test(x))) {
      const sec = parts.reduce((acc, x) => acc * 60 + Number(x), 0);
      return formatDurationSeconds(sec);
    }
    return '';
  }

  function astToPlainText(node) {
    const out = [];
    function walk(n) {
      if (!n) return;
      if (typeof n === 'string') {
        out.push(n);
        return;
      }
      const tag = String(n.t || '').toLowerCase();
      if (SKIP_TAGS.has(tag)) return;
      if (tag === 'br') {
        out.push('\n');
        return;
      }
      if (tag === 'img' && n.a && n.a.src) {
        const u = publicHttpsUrl(n.a.src, VOD, true);
        if (u) out.push(u.href);
        return;
      }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock) out.push('\n');
      const ch = n.c;
      if (Array.isArray(ch)) {
        for (const c of ch) walk(c);
      }
      if (isBlock) out.push('\n');
    }
    walk(node);
    return out
      .join('')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function requestJson(ctx, url, options = {}, post = false) {
    const headers = {
      Referer: `${BASE}/`,
      ...(options.headers || {}),
    };
    const reqOpts = {
      headers,
      timeout: options.timeout || 15000,
    };
    let res;
    if (post) {
      if (options.form && typeof options.form === 'object') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        reqOpts.body = Jmlis.url.buildQuery(options.form);
      } else if (options.body !== undefined) {
        reqOpts.body = options.body;
      }
      res = await ctx.http.post(url, reqOpts);
    } else {
      if (options.params && typeof options.params === 'object') {
        reqOpts.params = options.params;
      }
      res = await ctx.http.get(url, reqOpts);
    }
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '视频请求失败');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '视频请求失败', { statusCode: res.status });
    }
    try {
      return JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
  }

  function mapListItem(row) {
    if (!matchesFocus(row)) return null;
    const id = String(row.title_no || '');
    const title = Jmlis.utils.collapseWhitespace(row.title || '');
    if (!ID_RE.test(id) || !title) return null;
    if (
      Number(row.grade) >= 19 ||
      row.ppv ||
      row.ppv_yn === 'Y' ||
      Number(row.fan_flag) > 0 ||
      Number(row.subs_flag) > 0 ||
      (row.auth && row.auth !== 'OPEN_ALL')
    ) {
      return null;
    }
    const vertical = row.v_thumb || (row.use_vertical_thumbnail ? row.vertical_thumbnail_path : '');
    const cover = coverUrl(vertical || row.thumbnail_path || row.thumbnail);
    const duration = parseDuration(row);
    const views = Number(row.view_cnt);
    const item = {
      id,
      title,
      cover,
      coverAspect: vertical ? 9 / 16 : 16 / 9,
      url: VOD + id,
      mediaKind: 'video',
      authors: row.user_nick ? [String(row.user_nick)] : [],
      tags: formatTags(row.hash_tags),
      chapters: null,
    };
    if (Number.isFinite(views) && views > 0) item.views = Math.floor(views);
    if (row.reg_date) item.uploaded = String(row.reg_date);
    if (duration) item.duration = duration;
    return item;
  }

  async function vodList(ctx, req, byTag) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const keyword = String((req && req.keyword) || '').trim();
    if (!keyword) return { items: [], page, hasNext: false };
    const data = await requestJson(ctx, SEARCH_API, {
      params: {
        l: 'DF',
        m: 'vodSearch',
        w: 'webk',
        isMobile: 0,
        szType: 'json',
        c: 'UTF-8',
        v: '5.0',
        tab: 'vod',
        isHashSearch: byTag ? 1 : 0,
        szKeyword: keyword,
        szFileType: FILE_TYPE,
        szTerm: '1year',
        nPageNo: page,
        nListCnt: byTag ? 60 : 30,
        location: 'total_search',
        szOrder: 'view_cnt',
      },
    });
    if (
      Number(data && data.RESULT) !== 1 ||
      !Array.isArray(data.DATA) ||
      typeof data.HAS_MORE_LIST !== 'boolean' ||
      data.DATA.some((row) => !row || !row.title_no || !row.title || typeof row.file_type !== 'string')
    ) {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    const items = data.DATA.map((row) => mapListItem(row)).filter(Boolean);
    return { items, page, hasNext: data.HAS_MORE_LIST };
  }

  async function fetchMetadata(ctx, value) {
    const id = validId(value);
    const response = await requestJson(
      ctx,
      VIDEO_API,
      {
        form: { nTitleNo: id, nApiLevel: 10 },
        headers: { Referer: VOD + id },
      },
      true,
    );
    const data = response && response.data;
    if (Number(data && data.code) === -6221) throw Jmlis.error('NOT_FOUND', '视频不存在');
    if (Number(data && data.code) === -6205) throw Jmlis.error('LOGIN_REQUIRED', '视频需要原站认证或订阅');
    if (Number(response && response.result) !== 1 || !data || typeof data !== 'object') {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    if (Number(data.code) < 0) throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    if (String(data.title_no) !== id) throw Jmlis.error('NOT_FOUND', '视频不存在');
    if (!matchesFocus(data)) throw Jmlis.error('UNSUPPORTED', '视频内容不符合本站点范围');
    const isFlagOn = (v) => {
      if (v === undefined || v === null || v === false || v === 0) return false;
      const s = String(v).trim().toLowerCase();
      return Boolean(s && s !== '0' && s !== 'n' && s !== 'no' && s !== 'false');
    };
    if (data.adult_status === 'notLogin' || isFlagOn(data.sub_upload_type) || isFlagOn(data.is_paid) || isFlagOn(data.is_ppv)) {
      throw Jmlis.error('LOGIN_REQUIRED', '视频需要原站认证或订阅');
    }
    if (data.flag !== 'SUCCEED' || Number(data.is_public) !== 1) {
      throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    }
    if (!data.title || !Array.isArray(data.files)) {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    return data;
  }

  function extractParts(data) {
    if (!data.files.length || data.files.some((file) => !file || file.hide !== 'N')) {
      throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    }
    const parts = data.files
      .map((file) => {
        const idxNum = Number(file.idx);
        const rawId = file.file_info_key || (Number.isSafeInteger(idxNum) && idxNum > 0 ? idxNum : '');
        const id = String(rawId);
        const order = Number(file.file_order);
        if (!PART_ID_RE.test(id) || !Number.isInteger(order) || order < 1) {
          throw Jmlis.error('PARSE', '视频数据无效');
        }
        return { id, order, file };
      })
      .sort((a, b) => a.order - b.order);
    if (
      new Set(parts.map((x) => x.id)).size !== parts.length ||
      new Set(parts.map((x) => x.order)).size !== parts.length
    ) {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    if (FILE_TYPE === 'CATCH' && parts.length !== 1) {
      throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    }
    return parts;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'soop_shortvideo',
    name: 'SOOP 短视频',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'ko',
    color: '#0569FF',
    description: '韩国性感舞蹈与比基尼短视频，按原站标签筛选，支持搜索、评论与 HLS 播放',
    homepage: `${BASE}/`,
    domains: ['sooplive.co.kr', 'sooplive.com'],
    network: { mode: 'native', origin: BASE, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: BASE },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[1-9]\\d{0,11}$',
    linkPatterns: ['vod\\.sooplive\\.co\\.kr/player/([1-9]\\d{0,11})(?:[/?#]|$)'],
    defaultFeed: 'sexyDance',
    layout: 'shortVideo',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'sexyDance', label: '性感舞蹈', layout: 'shortVideo', pagination: 'infinite' },
      { key: 'bikini', label: '比基尼', layout: 'shortVideo', pagination: 'infinite' },
      { key: 'lingerie', label: '内衣', layout: 'shortVideo', pagination: 'infinite' },
    ],
    searchHint: '搜索 SOOP 短视频关键词',

    async feed(key, req = {}) {
      if (!Object.prototype.hasOwnProperty.call(FEED_QUERIES, key)) {
        throw Jmlis.error('CONFIG', '未知视频列表');
      }
      return vodList(this, { ...req, keyword: FEED_QUERIES[key] }, true);
    },

    async search(req = {}) {
      return vodList(this, req, false);
    },

    async detail(value) {
      const id = validId(value);
      const data = await fetchMetadata(this, id);
      const parts = extractParts(data);
      const duration = parseDuration(data);
      const views = Number(data.view_cnt);
      const out = {
        id,
        title: Jmlis.utils.collapseWhitespace(data.title),
        cover: coverUrl(data.thumb),
        coverAspect: 16 / 9,
        url: VOD + id,
        mediaKind: 'video',
        authors: data.writer_nick ? [String(data.writer_nick)] : [],
        tags: formatTags(data.hash_tags),
        chapters: parts.length > 1 ? parts.map((p) => ({ id: p.id, title: String(p.order) })) : null,
        singleChapterId: parts.length === 1 ? parts[0].id : undefined,
      };
      if (duration) out.duration = duration;
      if (Number.isFinite(views) && views > 0) out.views = Math.floor(views);
      if (data.write_tm) out.uploaded = String(data.write_tm);
      return out;
    },

    async videos(value, episodeId = '_') {
      const id = validId(value);
      const data = await fetchMetadata(this, id);
      const parts = extractParts(data);
      const part = episodeId === '_' && parts.length === 1
        ? parts[0]
        : parts.find((x) => x.id === episodeId);
      if (!part) throw Jmlis.error('NOT_FOUND', '视频不存在');
      const u = publicHttpsUrl(String((part.file && part.file.file) || ''), VOD, false);
      if (!u || !/\.m3u8$/i.test(u.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
      }
      return [
        {
          url: u.href,
          format: 'hls',
          label: '原画',
          preferred: true,
          headers: { Referer: VOD + id },
        },
      ];
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if (req && (req.parentId || (req.sort && req.sort !== 'default'))) {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      let previous = [];
      if (req && req.cursor) {
        let state = null;
        try {
          state = JSON.parse(req.cursor);
        } catch (_) {}
        if (!state || state.work !== id || state.page !== page || !Array.isArray(state.ids)) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
        previous = state.ids;
      }
      const result = await requestJson(
        this,
        COMMENT_API,
        {
          form: { nTitleNo: id, nPageNo: page, nOrderType: '1', nRowsPerPage: 20 },
          headers: { Referer: VOD + id },
        },
        true,
      );
      const data = result && result.data;
      if (
        Number(result && result.result) !== 1 ||
        !data ||
        !Array.isArray(data.list) ||
        typeof data.has_more !== 'boolean'
      ) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const seen = new Set(previous);
      const items = [];
      for (const row of data.list) {
        const commentId = String((row && row.p_comment_no) || '');
        if (!/^[1-9]\d*$/.test(commentId) || seen.has(commentId)) continue;
        let text = '';
        if (row.comment) {
          const doc = await Jmlis.html.parse(String(row.comment));
          text = astToPlainText(doc.__raw);
        }
        const image = publicHttpsUrl(row.image_url, VOD, true);
        if (image) {
          text = text ? `${text}\n${image.href}` : image.href;
        }
        if (!text) continue;
        seen.add(commentId);
        const avatarUrl = publicHttpsUrl(row.profile_img, VOD, true);
        items.push({
          id: commentId,
          author: {
            name: String(row.user_nick || ''),
            avatar: avatarUrl ? avatarUrl.href : '',
          },
          body: text,
          date: row.reg_date ? String(row.reg_date) : '',
          likes: Number(row.like_cnt) || 0,
          replyCount: Number(row.c_comment_cnt) || 0,
          repliesAvailable: false,
          replies: [],
        });
      }
      if (
        data.list.length &&
        !items.length &&
        !data.list.every((row) => previous.includes(String((row && row.p_comment_no) || '')))
      ) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const hasNext = Boolean(data.has_more && items.length > 0);
      return {
        items,
        page,
        total: Number(data.comment_cnt) || 0,
        hasNext,
        cursor: hasNext ? JSON.stringify({ work: id, page: page + 1, ids: [...seen] }) : null,
      };
    },
  });
})();
