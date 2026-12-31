(() => {
  const BASE = 'https://www.popkontv.com';
  const API = `${BASE}/api/proxy/vod/v1`;
  const ID_RE = /^[1-9]\d{0,8}$/;
  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
  const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'li', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
  const SORT_OPTIONS = [
    { value: '2', label: '热门' },
    { value: '1', label: '最新' },
    { value: '3', label: '点赞' },
  ];
  const VALID_SORTS = new Set(SORT_OPTIONS.map((x) => x.value));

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

  function validId(value) {
    const id = String(value == null ? '' : value).trim();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '短视频不存在');
    return id;
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local')) return false;
    if (h.startsWith('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    return h.includes('.');
  }

  function publicHttpsUrl(raw, base = BASE) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.username || u.password || u.port) return null;
    if (u.protocol === 'http:') u.protocol = 'https:';
    if (u.protocol !== 'https:' || !isPublicHost(u.hostname)) return null;
    u.hash = '';
    return u;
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

  async function apiPost(ctx, path, body) {
    const res = await ctx.http.post(API + path, {
      headers: {
        Origin: BASE,
        Referer: `${BASE}/`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...body,
        partnerCode: 'P-00001',
        signId: '',
      }),
      timeout: 15000,
    });
    if (!res || typeof res.status !== 'number') {
      throw Jmlis.error('NETWORK', '短视频请求失败');
    }
    if (res.status < 200 || res.status >= 300) {
      throw Jmlis.error('HTTP', '短视频请求失败', { statusCode: res.status });
    }
    let data;
    try {
      data = JSON.parse(String(res.body || ''));
    } catch (_) {
      throw Jmlis.error('PARSE', '短视频数据无效');
    }
    if (!data || data.statusCd !== 'S2000') {
      throw Jmlis.error('PARSE', '短视频数据无效');
    }
    return data.data;
  }

  function mapListItem(v) {
    const id = String((v && v.idx) || '');
    const title = Jmlis.utils.collapseWhitespace((v && v.vodTitle) || '');
    if (!ID_RE.test(id) || !title) return null;
    const coverU = publicHttpsUrl(v.thumbnailUrl, BASE);
    const count = Number(String(v.viewCntComma || '').replace(/,/g, ''));
    const item = {
      id,
      title,
      cover: coverU ? coverU.href : '',
      coverAspect: 9 / 16,
      url: `${BASE}/clip/${id}`,
      mediaType: 'video',
    };
    const authorName = v && v.nickName ? String(v.nickName).trim() : '';
    if (authorName) {
      item.authors = [authorName];
      item.author = { name: authorName, search: { keyword: authorName } };
    }
    const dur = formatDuration(v && (v.vodTime ?? v.playTime ?? v.duration));
    if (dur) item.duration = dur;
    if (Number.isFinite(count) && count > 0) item.views = Math.floor(count);
    if (v.ago) item.uploaded = String(v.ago);
    return item;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'popkontv_shortvideo',
    name: 'PopkonTV 短视频',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'ko',
    color: '#F04A55',
    description: '韩国主播短视频，支持推荐、排序、分页、评论与 MP4/HLS 播放',
    homepage: `${BASE}/`,
    domains: ['popkontv.com'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[1-9]\\d{0,8}$',
    linkPatterns: ['popkontv\\.com/clip/([1-9]\\d{0,8})(?:[/?#]|$)'],
    defaultFeed: 'recommend',
    layout: 'shortVideo',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'recommend',
        label: '推荐',
        layout: 'shortVideo',
        pagination: 'infinite',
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
      const data = await apiPost(this, '/list', {
        category: 1,
        groupCode: 20,
        pageNum: page,
        pageSize: 20,
        sortType,
      });
      if (!data || !Array.isArray(data.vodList) || !Number.isFinite(Number(data.totalCnt))) {
        throw Jmlis.error('PARSE', '短视频数据无效');
      }
      const items = data.vodList.map((v) => mapListItem(v)).filter(Boolean);
      if (data.vodList.length && !items.length) {
        throw Jmlis.error('PARSE', '短视频数据无效');
      }
      return {
        items,
        page,
        hasNext: page * 20 < Number(data.totalCnt),
      };
    },

    async detail(value) {
      const id = validId(value);
      const data = await apiPost(this, '/detail', { idx: Number(id) });
      if (!data || String(data.pk_code) !== id || !data.vodTitle) {
        throw Jmlis.error('NOT_FOUND', '短视频不存在');
      }
      const coverU = publicHttpsUrl(data.vodPoster, BASE);
      const tagList = (Array.isArray(data.hashTags) ? data.hashTags : [])
        .filter((t) => typeof t === 'string' && t.trim())
        .map((t) => {
          const clean = t.trim();
          return { name: clean, keyword: clean };
        });
      const views = Number(data.viewCnt);
      const likesNum = Number(data.goodCnt ?? data.likeCnt ?? 0);
      const commentsNum = Number(data.commentCnt ?? data.replyCnt ?? 0);
      const authorName = data.nickName ? String(data.nickName).trim() : '';
      const authorAvatar = publicHttpsUrl(data.profileImage || data.profileImg || '', BASE);
      const duration = formatDuration(data.vodTime ?? data.playTime ?? data.duration);
      const out = {
        id,
        title: Jmlis.utils.collapseWhitespace(data.vodTitle),
        cover: coverU ? coverU.href : '',
        coverAspect: 9 / 16,
        url: `${BASE}/clip/${id}`,
        description: String(data.contentTxt || '').trim(),
        authors: authorName ? [authorName] : [],
        tags: tagList.length ? [{ namespace: 'tag', label: '标签', tags: tagList }] : [],
        chapters: null,
        singleChapterId: id,
        mediaType: 'video',
      };
      if (authorName) {
        out.author = { name: authorName, search: { keyword: authorName } };
        if (authorAvatar) out.author.avatar = authorAvatar.href;
        out.authorSearch = { keyword: authorName };
      }
      if (duration) out.duration = duration;
      if (data.rdate || data.ago) out.uploaded = String(data.rdate || data.ago);
      const stats = {};
      if (Number.isFinite(views) && views > 0) {
        out.views = Math.floor(views);
        stats.views = Math.floor(views);
      }
      if (Number.isFinite(likesNum) && likesNum > 0) {
        out.likes = String(Math.floor(likesNum));
        stats.likes = Math.floor(likesNum);
      }
      if (Number.isFinite(commentsNum) && commentsNum > 0) {
        stats.comments = Math.floor(commentsNum);
      }
      if (Object.keys(stats).length) out.stats = stats;
      return out;
    },

    async videos(value) {
      const id = validId(value);
      const data = await apiPost(this, '/detail', { idx: Number(id) });
      if (!data || String(data.pk_code) !== id) {
        throw Jmlis.error('NOT_FOUND', '短视频不存在');
      }
      const u = publicHttpsUrl(data.vodAddress, BASE);
      if (!u) {
        throw Jmlis.error('UNSUPPORTED', '短视频暂无可用播放地址');
      }
      const isHls = /\.m3u8$/i.test(u.pathname);
      const isMp4 = /\.mp4$/i.test(u.pathname);
      if (!isHls && !isMp4) {
        throw Jmlis.error('UNSUPPORTED', '短视频暂无可用播放地址');
      }
      return [
        {
          url: u.href,
          quality: '0',
          format: isHls ? 'hls' : 'mp4',
          label: '原画',
          preferred: true,
          headers: { Referer: `${BASE}/` },
        },
      ];
    },

    async comments(value, req = {}) {
      const work = validId(value);
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      const parent = req && req.parentId != null && String(req.parentId).trim() !== ''
        ? String(req.parentId).trim()
        : null;
      if (parent && !/^[1-9]\d*$/.test(parent)) {
        throw Jmlis.error('CONFIG', '评论参数无效');
      }
      if (req && req.sort && req.sort !== 'default') {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      let previous = [];
      if (req && req.cursor) {
        let state = null;
        try {
          state = JSON.parse(req.cursor);
        } catch (_) {}
        if (
          !state ||
          state.work !== work ||
          state.parent !== parent ||
          state.page !== page ||
          !Array.isArray(state.ids)
        ) {
          throw Jmlis.error('CONFIG', '评论参数无效');
        }
        previous = state.ids;
      }
      const payload = { idx: Number(work), pageNum: page, pageSize: 10 };
      if (parent) payload.ref = Number(parent);
      const data = await apiPost(this, parent ? '/recomments' : '/comments', payload);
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
        const commentId = String((row && row.pkCode) || '');
        if (!/^[1-9]\d*$/.test(commentId) || seen.has(commentId)) continue;
        let text = '';
        if (row.ntext) {
          const doc = await Jmlis.html.parse(String(row.ntext));
          text = astToPlainText(doc.__raw);
        }
        if (!text) continue;
        seen.add(commentId);
        const avatarU = publicHttpsUrl(row.profileImage, BASE);
        const entry = {
          id: commentId,
          author: {
            name: String(row.nickName || ''),
            avatar: avatarU ? avatarU.href : '',
          },
          body: text,
          date: row.ago ? String(row.ago) : '',
          likes: Number(row.goodCnt) || 0,
          replyCount: parent ? 0 : (Number(row.totalCnt) || 0),
          repliesAvailable: !parent && (Number(row.totalCnt) || 0) > 0,
          replies: [],
        };
        if (parent) entry.parentId = parent;
        items.push(entry);
      }
      if (
        rows.length &&
        !items.length &&
        !rows.every((row) => previous.includes(String((row && row.pkCode) || '')))
      ) {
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
  });
})();
