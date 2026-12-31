(() => {
  const FILE_TYPE = 'REVIEW';
  const VOD = 'https://vod.sooplive.co.kr/player/';
  const ORIGIN = 'https://vod.sooplive.co.kr';
  const ID_RE = /^[1-9]\d{0,11}$/;
  const TERM_OPTIONS = [
    { value: '1year', label: '1年内' },
    { value: 'all', label: '全部时间' },
    { value: '1month', label: '1个月内' },
    { value: '1week', label: '1周内' },
    { value: '1day', label: '1天内' },
  ];
  const ORDER_OPTIONS = [
    { value: 'view_cnt', label: '最多观看' },
    { value: 'reg_date', label: '最新发布' },
  ];
  const VALID_TERMS = new Set(TERM_OPTIONS.map((x) => x.value));
  const VALID_ORDERS = new Set(ORDER_OPTIONS.map((x) => x.value));
  const LIST_FILTER_OPTIONS = [
    { key: 'szTerm', label: '时间范围', default: '1year', options: TERM_OPTIONS },
    { key: 'szOrder', label: '排序', default: 'view_cnt', options: ORDER_OPTIONS },
  ];

  function safeFromCodePoint(full, cp) {
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return full;
    try { return String.fromCodePoint(cp); } catch (_) { return full; }
  }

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

  function publicHttpsUrl(value, base, upgradeHttp) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const u = Jmlis.url.parse(raw, base || VOD);
    if (!u || u.username || u.password || u.port) return null;
    if (upgradeHttp && u.protocol === 'http:') {
      const upgraded = Jmlis.url.parse(u.href.replace(/^http:/i, 'https:'), base || VOD);
      if (!upgraded || !isPublicHostname(upgraded.hostname)) return null;
      return upgraded;
    }
    if (u.protocol !== 'https:' || !isPublicHostname(u.hostname)) return null;
    return u;
  }

  function decodeEntities(s) {
    return String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#x([0-9a-fA-F]+);/g, (full, hex) => safeFromCodePoint(full, parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (full, n) => safeFromCodePoint(full, Number(n)));
  }

  function htmlToPlainText(html) {
    const raw = String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    return decodeEntities(raw)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function validId(value) {
    const id = String(value || '');
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '视频不存在');
    return id;
  }

  const FEED_QUERIES = {
    sexyDance: '섹시댄스',
    bikini: '비키니',
    lingerie: '란제리',
  };

  function isFlagOn(v) {
    if (v === undefined || v === null || v === false || v === 0) return false;
    const s = String(v).trim().toLowerCase();
    return Boolean(s && s !== '0' && s !== 'n' && s !== 'no' && s !== 'false');
  }

  function isRowLocked(row) {
    if (!row) return false;
    return Boolean(
      Number(row.grade) >= 19 ||
      row.adult_status === 'notLogin' ||
      isFlagOn(row.ppv) ||
      isFlagOn(row.ppv_yn) ||
      isFlagOn(row.is_paid) ||
      isFlagOn(row.is_ppv) ||
      isFlagOn(row.sub_upload_type) ||
      Number(row.fan_flag) > 0 ||
      Number(row.subs_flag) > 0 ||
      (row.auth && row.auth !== 'OPEN_ALL') ||
      (row.is_public !== undefined && Number(row.is_public) !== 1)
    );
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

  function detectCoverAspect(row, verticalHint) {
    const w = Number(row && (row.thumb_width || row.width));
    const h = Number(row && (row.thumb_height || row.height));
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      const ratio = w / h;
      if (ratio > 0.2 && ratio < 5.0) return ratio;
    }
    if (verticalHint) return 9 / 16;
    if (row && String(row.thumb_type || row.orientation || '').toLowerCase() === 'vertical') {
      return 9 / 16;
    }
    return 16 / 9;
  }

  function normalizeCover(value) {
    const u = publicHttpsUrl(value, VOD, true);
    return u ? u.href : '';
  }

  function normalizeTags(values) {
    const tags = (Array.isArray(values) ? values : [])
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => ({ name: x.trim(), keyword: x.trim() }));
    return tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [];
  }

  function parseDuration(row) {
    const ms = Number(row && (row.total_file_duration != null ? row.total_file_duration : row.vod_duration));
    if (Number.isFinite(ms) && ms > 0) return formatDurationSeconds(ms / 1000);
    const parts = String((row && row.duration) || '').trim().split(':');
    if (parts.length >= 2 && parts.every((x) => /^\d+$/.test(x))) {
      return formatDurationSeconds(parts.reduce((sec, x) => sec * 60 + Number(x), 0));
    }
    return '';
  }

  function mapItem(row) {
    if (!row) return null;
    const id = String(row.title_no || '');
    const title = String(row.title || '').trim();
    if (!ID_RE.test(id) || !title) return null;
    const vertical = row.v_thumb || (row.use_vertical_thumbnail ? row.vertical_thumbnail_path : '');
    const cover = normalizeCover(vertical || row.thumbnail_path || row.thumbnail);
    const authorName = row.user_nick ? String(row.user_nick).trim() : '';
    const item = {
      id,
      title,
      cover,
      coverAspect: detectCoverAspect(row, Boolean(vertical)),
      url: VOD + id,
      mediaType: 'video',
      authors: authorName ? [authorName] : [],
      tags: normalizeTags(row.hash_tags),
      views: Number(row.view_cnt) || 0,
      chapters: null,
    };
    if (isRowLocked(row)) item.locked = true;
    if (authorName) {
      item.author = { name: authorName, search: { keyword: authorName } };
    }
    const likes = Number(row.like_cnt || row.recommend_cnt || 0);
    if (Number.isFinite(likes) && likes > 0) {
      item.likes = String(Math.floor(likes));
      item.stats = { views: item.views || undefined, likes: Math.floor(likes) };
    } else if (item.views > 0) {
      item.stats = { views: item.views };
    }
    if (row.reg_date) item.uploaded = String(row.reg_date);
    const dur = parseDuration(row);
    if (dur) item.duration = dur;
    return item;
  }

  async function requestJson(ctx, url, opts, isPost) {
    const o = opts || {};
    const headers = Object.assign({ Referer: ORIGIN + '/' }, o.headers || {});
    let res;
    if (isPost) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      res = await ctx.http.post(url, {
        headers,
        body: o.form ? Jmlis.url.buildQuery(o.form) : '',
        timeout: 15000,
      });
    } else {
      res = await ctx.http.get(url, {
        params: o.params,
        headers,
        timeout: 15000,
      });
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

  async function fetchVodList(ctx, req, byTag) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const keyword = String((req && req.keyword) || '').trim();
    if (!keyword) return { items: [], page, hasNext: false };
    const opts = (req && (req.options || req.filters)) || {};
    const rawTerm = String(opts.szTerm || '1year').trim();
    const rawOrder = String(opts.szOrder || 'view_cnt').trim();
    const szTerm = VALID_TERMS.has(rawTerm) ? rawTerm : '1year';
    const szOrder = VALID_ORDERS.has(rawOrder) ? rawOrder : 'view_cnt';
    const data = await requestJson(ctx, 'https://sch.sooplive.co.kr/api.php', {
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
        szTerm,
        nPageNo: page,
        nListCnt: byTag ? 60 : 30,
        location: 'total_search',
        szOrder,
      },
    }, false);
    if (Number(data && data.RESULT) !== 1 || !Array.isArray(data.DATA) ||
        typeof data.HAS_MORE_LIST !== 'boolean' ||
        data.DATA.some((row) => !row || !row.title_no || !row.title || typeof row.file_type !== 'string')) {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    return {
      items: data.DATA.map(mapItem).filter(Boolean),
      page,
      hasNext: data.HAS_MORE_LIST,
    };
  }

  async function fetchMetadata(ctx, value, allowLocked) {
    const id = validId(value);
    const res = await requestJson(ctx, 'https://api.m.sooplive.co.kr/station/video/a/view', {
      form: { nTitleNo: id, nApiLevel: 10 },
      headers: { Referer: VOD + id },
    }, true);
    const data = res && res.data;
    if (Number(data && data.code) === -6221) throw Jmlis.error('NOT_FOUND', '视频不存在');
    if (Number(data && data.code) === -6205) throw Jmlis.error('LOGIN_REQUIRED', '视频需要原站认证或订阅');
    if (Number(res && res.result) !== 1 || !data || typeof data !== 'object') {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    if (Number(data.code) < 0) throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    if (String(data.title_no) !== id) throw Jmlis.error('NOT_FOUND', '视频不存在');
    const locked = isRowLocked(data);
    if (!allowLocked) {
      if (locked) throw Jmlis.error('LOGIN_REQUIRED', '视频需要原站认证或订阅');
      if (data.flag !== 'SUCCEED') throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    }
    if (!data.title) {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    if (!Array.isArray(data.files)) {
      if (!allowLocked) throw Jmlis.error('PARSE', '视频数据无效');
      data.files = [];
    }
    return data;
  }

  function extractParts(data, allowEmpty) {
    const files = Array.isArray(data && data.files) ? data.files : [];
    if (!files.length || files.some((f) => !f || f.hide !== 'N')) {
      if (allowEmpty) return [];
      throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    }
    const parts = files.map((file) => {
      const idx = Number(file.idx);
      const id = String(file.file_info_key || (Number.isSafeInteger(idx) && idx > 0 ? idx : ''));
      const order = Number(file.file_order);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !Number.isInteger(order) || order < 1) {
        throw Jmlis.error('PARSE', '视频数据无效');
      }
      return { id, order, file };
    }).sort((a, b) => a.order - b.order);
    if (new Set(parts.map((p) => p.id)).size !== parts.length ||
        new Set(parts.map((p) => p.order)).size !== parts.length) {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    return parts;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'soop_recording',
    name: 'SOOP 录播',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'recording',
    language: 'ko',
    color: '#0569FF',
    description: '韩国主播录播，支持标签列表、时间与排序筛选、登录查看 19+/订阅内容',
    homepage: 'https://vod.sooplive.co.kr/',
    domains: ['sooplive.co.kr', 'sooplive.com'],
    network: { mode: 'native', vpnHint: true },
    account: {
      type: 'cookies',
      loginUrl: 'https://login.sooplive.com/',
      cookieUrl: 'https://www.sooplive.com/',
    },
    imageHeaders: { Referer: ORIGIN + '/' },
    idPattern: '^[1-9]\\d{0,11}$',
    linkPatterns: ['vod\\.sooplive\\.co\\.kr/player/([1-9]\\d{0,11})(?:[/?#]|$)'],
    defaultFeed: 'sexyDance',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'sexyDance', label: '性感舞蹈', layout: 'grid', pagination: 'paged', options: LIST_FILTER_OPTIONS },
      { key: 'bikini', label: '比基尼', layout: 'grid', pagination: 'paged', options: LIST_FILTER_OPTIONS },
      { key: 'lingerie', label: '内衣', layout: 'grid', pagination: 'paged', options: LIST_FILTER_OPTIONS },
    ],
    searchFilters: LIST_FILTER_OPTIONS,

    async feed(key, req = {}) {
      if (!Object.prototype.hasOwnProperty.call(FEED_QUERIES, key)) {
        throw Jmlis.error('CONFIG', '未知视频列表');
      }
      return fetchVodList(this, Object.assign({}, req, { keyword: FEED_QUERIES[key] }), true);
    },

    async search(req = {}) {
      return fetchVodList(this, req, false);
    },

    async detail(value) {
      const id = validId(value);
      const data = await fetchMetadata(this, id, true);
      const parts = extractParts(data, true);
      const vertical = data.v_thumb || (data.use_vertical_thumbnail ? data.vertical_thumbnail_path : '');
      const cover = normalizeCover(vertical || data.thumb || data.thumbnail_path);
      const authorName = data.writer_nick ? String(data.writer_nick).trim() : '';
      const authorAvatar = normalizeCover(data.writer_profile_img || data.profile_img || '');
      const views = Number(data.view_cnt) || 0;
      const likesNum = Number(data.like_cnt || data.recommend_cnt || 0);
      const commentsNum = Number(data.comment_cnt || 0);
      const description = htmlToPlainText(data.memo || data.content || data.description || '');
      const res = {
        id,
        title: String(data.title),
        cover,
        coverAspect: detectCoverAspect(data, Boolean(vertical)),
        url: VOD + id,
        mediaType: 'video',
        description,
        authors: authorName ? [authorName] : [],
        tags: normalizeTags(data.hash_tags),
        views,
        chapters: parts.length > 1 ? parts.map((p) => ({ id: p.id, title: String(p.order) })) : null,
      };
      if (isRowLocked(data)) res.locked = true;
      if (authorName) {
        res.authorSearch = { keyword: authorName };
        res.author = {
          name: authorName,
          search: { keyword: authorName },
        };
        if (authorAvatar) res.author.avatar = authorAvatar;
      }
      const stats = {};
      if (views > 0) stats.views = Math.floor(views);
      if (Number.isFinite(likesNum) && likesNum > 0) {
        res.likes = String(Math.floor(likesNum));
        stats.likes = Math.floor(likesNum);
      }
      if (Number.isFinite(commentsNum) && commentsNum > 0) stats.comments = Math.floor(commentsNum);
      if (Object.keys(stats).length) res.stats = stats;
      const dur = parseDuration(data);
      if (dur) res.duration = dur;
      if (data.write_tm) res.uploaded = String(data.write_tm);
      if (parts.length === 1) res.singleChapterId = parts[0].id;
      return res;
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      if ((req && req.parentId) || (req && req.sort && req.sort !== 'default')) {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      let previous = [];
      if (req && req.cursor) {
        let state;
        try { state = JSON.parse(req.cursor); } catch (_) {}
        if (!state || state.work !== id || state.page !== page || !Array.isArray(state.ids)) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
        previous = state.ids;
      }
      const result = await requestJson(this, 'https://api.m.sooplive.co.kr/station/comment/a/list', {
        form: { nTitleNo: id, nPageNo: page, nOrderType: '1', nRowsPerPage: 20 },
        headers: { Referer: VOD + id },
      }, true);
      const data = result && result.data;
      if (Number(result && result.result) !== 1 || !Array.isArray(data && data.list) || typeof data.has_more !== 'boolean') {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const seen = new Set(previous);
      const items = [];
      for (const row of data.list) {
        const cid = String(row.p_comment_no || '');
        if (!/^[1-9]\d*$/.test(cid) || seen.has(cid)) continue;
        let body = htmlToPlainText(row.comment || '');
        const imgUrl = publicHttpsUrl(row.image_url, VOD, true);
        if (imgUrl) body = body ? (body + '\n' + imgUrl.href) : imgUrl.href;
        if (!body) continue;
        seen.add(cid);
        const avatarUrl = publicHttpsUrl(row.profile_img, VOD, true);
        items.push({
          id: cid,
          author: {
            name: String(row.user_nick || ''),
            avatar: avatarUrl ? avatarUrl.href : '',
          },
          body,
          date: row.reg_date || '',
          likes: Number(row.like_cnt) || 0,
          replyCount: Number(row.c_comment_cnt) || 0,
          repliesAvailable: false,
          replies: [],
        });
      }
      if (data.list.length && !items.length &&
          !data.list.every((row) => previous.includes(String(row.p_comment_no)))) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const hasNext = data.has_more && items.length > 0;
      return {
        items,
        page,
        total: Number(data.comment_cnt) || 0,
        hasNext,
        cursor: hasNext ? JSON.stringify({ work: id, page: page + 1, ids: [...seen] }) : null,
      };
    },

    async videos(value, episodeId = '_') {
      const id = validId(value);
      const data = await fetchMetadata(this, id, false);
      const parts = extractParts(data, false);
      const part = episodeId === '_' && parts.length === 1
        ? parts[0]
        : parts.find((p) => p.id === episodeId);
      if (!part) throw Jmlis.error('NOT_FOUND', '视频不存在');
      const u = publicHttpsUrl(part.file.file || '', VOD, false);
      if (!u || !/\.m3u8$/i.test(u.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
      }
      return [{ url: u.href, format: 'hls', quality: '0', label: '原画', preferred: true, headers: { Referer: VOD + id } }];
    },

    async checkAccount() {
      const urls = ['https://www.sooplive.com/', 'https://vod.sooplive.co.kr/'];
      for (const u of urls) {
        try {
          const cookie = String((await this.cookies.get(u)) || '');
          if (/(?:^|;\s*)(?:AuthTicket|PdboxTicket)=[^;\s]+/.test(cookie)) {
            return { loggedIn: true };
          }
        } catch (_) {}
      }
      return { loggedIn: false };
    },

    async logout() {
      try {
        await this.cookies.clear();
      } catch (_) {}
      return { ok: true };
    },
  });
})();
