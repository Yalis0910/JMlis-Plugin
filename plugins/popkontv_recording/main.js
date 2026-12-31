(() => {
  const BASE = 'https://www.popkontv.com';
  const API = 'https://www.popkontv.com/api/proxy/vod/v1';
  const ID_RE = /^[1-9]\d{0,8}$/;
  const SORT_OPTIONS = [
    { value: '2', label: '热门' },
    { value: '1', label: '最新' },
    { value: '3', label: '点赞' },
  ];
  const VALID_SORTS = new Set(SORT_OPTIONS.map((x) => x.value));

  function safeFromCodePoint(full, cp) {
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return full;
    try { return String.fromCodePoint(cp); } catch (_) { return full; }
  }

  function formatDuration(raw) {
    if (raw === undefined || raw === null || raw === '') return '';
    if (typeof raw === 'number' || /^\d+$/.test(String(raw).trim())) {
      const sec = Math.floor(Number(raw));
      if (!Number.isFinite(sec) || sec <= 0) return '';
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      const mm = String(m).padStart(2, '0');
      const ss = String(s).padStart(2, '0');
      return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
    }
    const s = String(raw).trim();
    return /^\d{1,3}:\d{2}(?::\d{2})?$/.test(s) ? s : '';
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

  function publicHttpsUrl(value, base) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const u = Jmlis.url.parse(raw, base || BASE);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHostname(u.hostname)) return null;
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
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '录播不存在');
    return id;
  }

  async function postApi(ctx, path, body) {
    const payload = Object.assign({}, body, { partnerCode: 'P-00001', signId: '' });
    const res = await ctx.http.post(API + path, {
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE,
        Referer: BASE + '/',
      },
      body: JSON.stringify(payload),
      timeout: 15000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '录播请求失败', { statusCode: res.status });
    }
    let data;
    try {
      data = JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '录播数据无效');
    }
    if (!data || data.statusCd !== 'S2000') {
      throw Jmlis.error('PARSE', '录播数据无效');
    }
    return data.data;
  }

  function mapListItem(v) {
    const id = String((v && v.idx) || '');
    const title = String((v && v.vodTitle) || '').trim();
    if (!ID_RE.test(id) || !title) return null;
    const coverUrl = publicHttpsUrl(v && v.thumbnailUrl);
    const count = Number(String((v && v.viewCntComma) || '').replace(/,/g, ''));
    const item = {
      id,
      title,
      cover: coverUrl ? coverUrl.href : '',
      coverAspect: 16 / 9,
      url: BASE + '/vod/' + id,
      mediaType: 'video',
    };
    const authorName = v && v.nickName ? String(v.nickName).trim() : '';
    if (authorName) {
      item.authors = [authorName];
      item.author = { name: authorName, search: { keyword: authorName } };
    }
    const dur = formatDuration(v && (v.vodTime ?? v.playTime ?? v.duration));
    if (dur) item.duration = dur;
    if (Number.isFinite(count) && count > 0) item.views = count;
    if (v.ago) item.uploaded = v.ago;
    return item;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'popkontv_recording',
    name: 'PopkonTV 录播',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'recording',
    language: 'ko',
    color: '#F04A55',
    description: '韩国主播录播，支持推荐、排序、分页与 MP4/HLS 播放',
    homepage: 'https://www.popkontv.com/vod',
    domains: ['popkontv.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: BASE + '/' },
    idPattern: '^[1-9]\\d{0,8}$',
    linkPatterns: ['popkontv\\.com/vod/([1-9]\\d{0,8})(?:[/?#]|$)'],
    defaultFeed: 'recommend',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'recommend',
        label: '推荐',
        layout: 'grid',
        pagination: 'paged',
        options: [
          {
            key: 'sortType',
            label: '排序',
            default: '2',
            options: SORT_OPTIONS,
          },
        ],
      },
    ],

    async feed(key, req = {}) {
      if (key !== 'recommend') throw Jmlis.error('CONFIG', '未知视频列表');
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const rawSort = String((req && req.options && req.options.sortType) || '2');
      const sortType = VALID_SORTS.has(rawSort) ? Number(rawSort) : 2;
      const data = await postApi(this, '/list', {
        category: 9,
        groupCode: 1,
        pageNum: page,
        pageSize: 20,
        sortType,
      });
      if (!Array.isArray(data && data.vodList) || !Number.isFinite(Number(data.totalCnt))) {
        throw Jmlis.error('PARSE', '录播数据无效');
      }
      const items = data.vodList.map(mapListItem).filter(Boolean);
      if (data.vodList.length && !items.length) {
        throw Jmlis.error('PARSE', '录播数据无效');
      }
      return { items, page, hasNext: page * 20 < Number(data.totalCnt) };
    },

    async detail(value) {
      const id = validId(value);
      const data = await postApi(this, '/detail', { idx: Number(id) });
      if (!data || String(data.pk_code) !== id || !data.vodTitle) {
        throw Jmlis.error('NOT_FOUND', '录播不存在');
      }
      const coverUrl = publicHttpsUrl(data.vodPoster);
      const tags = (Array.isArray(data.hashTags) ? data.hashTags : [])
        .filter((t) => typeof t === 'string' && t.trim())
        .map((t) => ({ name: t.trim(), keyword: t.trim() }));
      const authorName = data.nickName ? String(data.nickName).trim() : '';
      const authorAvatar = publicHttpsUrl(data.profileImage || data.profileImg || '');
      const duration = formatDuration(data.vodTime ?? data.playTime ?? data.duration);
      const views = Number(data.viewCnt);
      const likesNum = Number(data.goodCnt ?? data.likeCnt ?? 0);
      const commentsNum = Number(data.commentCnt ?? data.replyCnt ?? 0);
      const detail = {
        id,
        title: String(data.vodTitle),
        cover: coverUrl ? coverUrl.href : '',
        coverAspect: 16 / 9,
        url: BASE + '/vod/' + id,
        mediaType: 'video',
        description: data.contentTxt || '',
        authors: authorName ? [authorName] : [],
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        chapters: null,
      };
      if (authorName) {
        detail.author = { name: authorName, search: { keyword: authorName } };
        if (authorAvatar) detail.author.avatar = authorAvatar.href;
        detail.authorSearch = { keyword: authorName };
      }
      if (duration) detail.duration = duration;
      if (data.rdate || data.ago) detail.uploaded = data.rdate || data.ago;
      const stats = {};
      if (Number.isFinite(views) && views > 0) {
        detail.views = Math.floor(views);
        stats.views = Math.floor(views);
      }
      if (Number.isFinite(likesNum) && likesNum > 0) {
        detail.likes = String(Math.floor(likesNum));
        stats.likes = Math.floor(likesNum);
      }
      if (Number.isFinite(commentsNum) && commentsNum > 0) {
        stats.comments = Math.floor(commentsNum);
      }
      if (Object.keys(stats).length) detail.stats = stats;
      return detail;
    },

    async comments(value, req = {}) {
      const work = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const parent = req && req.parentId != null && String(req.parentId) !== '' ? String(req.parentId) : null;
      if (parent && !/^[1-9]\d*$/.test(parent)) throw Jmlis.error('CONFIG', '评论参数无效');
      if (req && req.sort && req.sort !== 'default') {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      let previous = [];
      if (req && req.cursor) {
        let state;
        try { state = JSON.parse(req.cursor); } catch (_) {}
        if (!state || state.work !== work || state.parent !== parent || state.page !== page || !Array.isArray(state.ids)) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
        previous = state.ids;
      }
      const payload = { idx: Number(work), pageNum: page, pageSize: 10 };
      if (parent) payload.ref = Number(parent);
      const data = await postApi(this, parent ? '/recomments' : '/comments', payload);
      const rows = parent
        ? (Array.isArray(data) ? data : (data && (data.vodCommentList || data.list || data.recommentList)))
        : (data && data.vodCommentList);
      const rawTotal = data && !Array.isArray(data) ? Number(data.totalCnt) : NaN;
      if (!Array.isArray(rows) || (!parent && !Number.isFinite(rawTotal))) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const seen = new Set(previous);
      const items = [];
      for (const row of rows) {
        const cid = String(row.pkCode || '');
        if (!/^[1-9]\d*$/.test(cid) || seen.has(cid)) continue;
        const body = htmlToPlainText(row.ntext || '');
        if (!body) continue;
        seen.add(cid);
        const avatarUrl = publicHttpsUrl(row.profileImage);
        const entry = {
          id: cid,
          author: {
            name: String(row.nickName || ''),
            avatar: avatarUrl ? avatarUrl.href : '',
          },
          body,
          date: row.ago || '',
          likes: Number(row.goodCnt) || 0,
          replyCount: parent ? 0 : (Number(row.totalCnt) || 0),
          repliesAvailable: !parent && (Number(row.totalCnt) || 0) > 0,
          replies: [],
        };
        if (parent) entry.parentId = parent;
        items.push(entry);
      }
      if (rows.length && !items.length && !rows.every((row) => previous.includes(String(row.pkCode)))) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const hasTotal = Number.isFinite(rawTotal) && rawTotal >= 0;
      const total = hasTotal ? rawTotal : (parent ? seen.size : items.length);
      const hasNext = Boolean(
        items.length > 0 && (
          hasTotal
            ? seen.size < rawTotal
            : (parent && rows.length >= 10)
        )
      );
      return {
        items,
        page,
        total,
        hasNext,
        cursor: hasNext ? JSON.stringify({ work, parent, page: page + 1, ids: [...seen] }) : null,
      };
    },

    async videos(value) {
      const id = validId(value);
      const data = await postApi(this, '/detail', { idx: Number(id) });
      if (!data || String(data.pk_code) !== id) throw Jmlis.error('NOT_FOUND', '录播不存在');
      const u = publicHttpsUrl(data.vodAddress);
      if (!u) {
        throw Jmlis.error('UNSUPPORTED', '录播暂无可用播放地址');
      }
      const isHls = /\.m3u8$/i.test(u.pathname);
      const isMp4 = /\.mp4$/i.test(u.pathname);
      if (!isHls && !isMp4) {
        throw Jmlis.error('UNSUPPORTED', '录播暂无可用播放地址');
      }
      return [{ url: u.href, quality: '0', format: isHls ? 'hls' : 'mp4', label: '原画', preferred: true, headers: { Referer: BASE + '/' } }];
    },
  });
})();
