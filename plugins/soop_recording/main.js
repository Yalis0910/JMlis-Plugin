(() => {
  const FILE_TYPE = 'REVIEW';
  const VOD = 'https://vod.sooplive.co.kr/player/';
  const ORIGIN = 'https://vod.sooplive.co.kr';
  const ID_RE = /^[1-9]\d{0,11}$/;
  const FEED_QUERIES = {
    sexyDance: '섹시댄스',
    bikini: '비키니',
    lingerie: '란제리',
  };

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
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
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

  function matchesFocus(row) {
    if (!row || row.file_type !== FILE_TYPE || String(row.vod_category) !== '00130000') return false;
    const tags = (Array.isArray(row.hash_tags) ? row.hash_tags : [])
      .filter((x) => typeof x === 'string')
      .map((x) => x.trim());
    const has = (re) => tags.some((tag) => re.test(tag));
    return has(/^(?:섹시댄스|섹시여캠|섹시남캠|비키니|란제리)$/) ||
      (has(/^(?:여캠|남캠|신입여캠|신입남캠)$/) && has(/^섹시$/) && has(/^댄스$/));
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
    const ms = Number(row.total_file_duration != null ? row.total_file_duration : row.vod_duration);
    if (Number.isFinite(ms) && ms > 0) return ms / 1000;
    const parts = String(row.duration || '').split(':');
    if (parts.length >= 2 && parts.every((x) => /^\d+$/.test(x))) {
      return parts.reduce((sec, x) => sec * 60 + Number(x), 0);
    }
    return undefined;
  }

  function mapItem(row) {
    if (!matchesFocus(row)) return null;
    const id = String(row.title_no || '');
    const title = String(row.title || '').trim();
    if (!ID_RE.test(id) || !title) return null;
    if (Number(row.grade) >= 19 || row.ppv || row.ppv_yn === 'Y' ||
        Number(row.fan_flag) > 0 || Number(row.subs_flag) > 0 ||
        (row.auth && row.auth !== 'OPEN_ALL')) {
      return null;
    }
    const vertical = row.v_thumb || (row.use_vertical_thumbnail ? row.vertical_thumbnail_path : '');
    const cover = normalizeCover(vertical || row.thumbnail_path || row.thumbnail);
    const item = {
      id,
      title,
      cover,
      coverAspect: vertical ? 9 / 16 : 16 / 9,
      url: VOD + id,
      authors: row.user_nick ? [String(row.user_nick)] : [],
      tags: normalizeTags(row.hash_tags),
      views: Number(row.view_cnt) || 0,
      chapters: null,
    };
    if (row.reg_date) item.uploaded = row.reg_date;
    const dur = parseDuration(row);
    if (dur !== undefined) item.duration = dur;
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
        szTerm: '1year',
        nPageNo: page,
        nListCnt: byTag ? 60 : 30,
        location: 'total_search',
        szOrder: 'view_cnt',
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

  async function fetchMetadata(ctx, value) {
    const id = validId(value);
    const res = await requestJson(ctx, 'https://api.m.sooplive.co.kr/station/video/a/view', {
      form: { nTitleNo: id, nApiLevel: 10 },
      headers: { Referer: VOD + id },
    }, true);
    const data = res && res.data;
    if (Number(data && data.code) === -6221) throw Jmlis.error('NOT_FOUND', '视频不存在');
    if (Number(data && data.code) === -6205) throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    if (Number(res && res.result) !== 1 || !data || typeof data !== 'object') {
      throw Jmlis.error('PARSE', '视频数据无效');
    }
    if (Number(data.code) < 0) throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    if (String(data.title_no) !== id) throw Jmlis.error('NOT_FOUND', '视频不存在');
    if (!matchesFocus(data)) throw Jmlis.error('UNSUPPORTED', '视频内容不符合本站点范围');
    if (data.adult_status === 'notLogin' || data.sub_upload_type || data.is_paid || data.is_ppv) {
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
    if (!data.files.length || data.files.some((f) => !f || f.hide !== 'N')) {
      throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
    }
    const parts = data.files.map((file) => {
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
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'recording',
    language: 'ko',
    color: '#0569FF',
    description: '韩国性感舞蹈与比基尼录播，按原站标签筛选',
    homepage: 'https://vod.sooplive.co.kr/',
    domains: ['sooplive.co.kr', 'sooplive.com'],
    network: { mode: 'native', origin: ORIGIN, vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: ORIGIN },
    imageHeaders: { Referer: ORIGIN + '/' },
    idPattern: '^[1-9]\\d{0,11}$',
    defaultFeed: 'sexyDance',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      { key: 'sexyDance', label: '性感舞蹈', layout: 'grid', pagination: 'paged' },
      { key: 'bikini', label: '比基尼', layout: 'grid', pagination: 'paged' },
      { key: 'lingerie', label: '内衣', layout: 'grid', pagination: 'paged' },
    ],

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
      const data = await fetchMetadata(this, id);
      const parts = extractParts(data);
      const cover = normalizeCover(data.thumb);
      const res = {
        id,
        title: String(data.title),
        cover,
        coverAspect: 16 / 9,
        url: VOD + id,
        authors: data.writer_nick ? [String(data.writer_nick)] : [],
        tags: normalizeTags(data.hash_tags),
        views: Number(data.view_cnt) || 0,
        chapters: parts.length > 1 ? parts.map((p) => ({ id: p.id, title: String(p.order) })) : null,
      };
      const dur = parseDuration(data);
      if (dur !== undefined) res.duration = dur;
      if (data.write_tm) res.uploaded = data.write_tm;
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
      const data = await fetchMetadata(this, id);
      const parts = extractParts(data);
      const part = episodeId === '_' && parts.length === 1
        ? parts[0]
        : parts.find((p) => p.id === episodeId);
      if (!part) throw Jmlis.error('NOT_FOUND', '视频不存在');
      const u = publicHttpsUrl(part.file.file || '', VOD, false);
      if (!u || !/\.m3u8$/i.test(u.pathname)) {
        throw Jmlis.error('UNSUPPORTED', '视频暂不可播放');
      }
      return [{ url: u.href, format: 'hls', label: '原画', preferred: true, headers: { Referer: VOD + id } }];
    },
  });
})();
