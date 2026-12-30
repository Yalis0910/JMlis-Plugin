(() => {
  'use strict';

  const DAN_API = 'https://danbooru.donmai.us';
  const DAN_UA = 'Jmlis (Danbooru image source)';
  const DAN_HEADERS = { 'User-Agent': DAN_UA, Accept: 'application/json' };

  const ratingOption = {
    key: 'rating',
    label: '站点分级',
    default: '',
    options: [
      { value: '', label: '全部' },
      { value: 'g', label: 'General' },
      { value: 's', label: 'Sensitive' },
      { value: 'q', label: 'Questionable' },
      { value: 'e', label: 'Explicit' },
    ],
  };

  const sortOption = {
    key: 'sort',
    label: '排序',
    default: '',
    options: [
      { value: '', label: '默认' },
      { value: 'date', label: '最新' },
      { value: 'score', label: '评分' },
    ],
  };

  const READABLE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif']);

  function danImage(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const u = Jmlis.url.parse(value.trim());
    if (!u) return '';
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      (!u.port || u.port === '443') &&
      u.hostname === 'cdn.donmai.us'
    )
      ? u.href
      : '';
  }

  function ratingOf(rating) {
    return ({ g: 'safe', s: 'sensitive', q: 'r18', e: 'r18' })[rating] || 'unknown';
  }

  function pageOf(value) {
    return Math.max(1, Math.floor(Number(value) || 1));
  }

  function idOf(value) {
    const id = String(value == null ? '' : value).trim();
    if (!/^[1-9]\d{0,11}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
    }
    return id;
  }

  function filterTags(keyword, filters, common) {
    const f = filters && typeof filters === 'object' ? filters : {};
    const c = common && typeof common === 'object' ? common : {};
    const rating = String(f.rating || '');
    const sort = String(f.sort || '');
    if (!['', 'g', 's', 'q', 'e'].includes(rating) || !['', 'date', 'score'].includes(sort)) {
      throw Jmlis.error('CONFIG', '筛选参数无效');
    }
    let words = String(keyword || '').trim().split(/\s+/).filter(Boolean);
    if (rating) words = words.filter((word) => !/^-?rating:/i.test(word));
    if (sort) words = words.filter((word) => !/^-?order:/i.test(word));
    if (rating) words.push('rating:' + rating);
    if (sort) words.push('order:' + (sort === 'date' ? 'id_desc' : 'score'));
    for (const [dimension, tag] of [['score', 'score'], ['favorites', 'favcount']]) {
      const range = c[dimension];
      if (!range || (range.min === undefined && range.max === undefined)) continue;
      words = words.filter((word) => !new RegExp('^-?' + tag + ':', 'i').test(word));
      words.push(tag + ':' + (range.min ?? '') + '..' + (range.max ?? ''));
    }
    return words.join(' ');
  }

  function readable(post) {
    return Boolean(
      post &&
      !post.is_deleted &&
      !post.is_banned &&
      READABLE_EXTS.has(post.file_ext) &&
      post.file_url
    );
  }

  function tagsFrom(post) {
    const groups = [
      ['artist', '画师', 'tag_string_artist'],
      ['copyright', '作品', 'tag_string_copyright'],
      ['character', '角色', 'tag_string_character'],
      ['general', '标签', 'tag_string_general'],
    ];
    const out = [
      {
        namespace: 'rating',
        label: '原站分级',
        tags: [{ name: 'rating:' + post.rating, keyword: 'rating:' + post.rating }],
      },
    ];
    for (const [namespace, label, key] of groups) {
      const tags = String(post[key] || '')
        .split(/\s+/)
        .filter(Boolean)
        .map((name) => ({ name: name.replace(/_/g, ' '), keyword: name }));
      if (tags.length) out.push({ namespace, label, tags });
    }
    return out;
  }

  function postItem(post) {
    if (!post || !post.id) throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
    const cover = danImage(post.preview_file_url || post.large_file_url || post.file_url);
    const fullImg = danImage(post.large_file_url || post.file_url) || cover;
    if (!cover) throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
    const characters = String(post.tag_string_character || '').split(/\s+/).filter(Boolean);
    const copyright = String(post.tag_string_copyright || '').split(/\s+/).filter(Boolean);
    const title = characters.concat(copyright).map((name) => name.replace(/_/g, ' ')).join('、') || ('Danbooru ' + post.id);
    const rawAspect = post.image_width && post.image_height ? Number(post.image_width) / Number(post.image_height) : null;
    const clampedAspect = rawAspect && Number.isFinite(rawAspect) && rawAspect > 0.2 && rawAspect < 5.0 ? rawAspect : null;
    const artists = String(post.tag_string_artist || '').split(/\s+/).filter(Boolean);
    const favCount = Number(post.fav_count) || 0;
    return {
      id: idOf(post.id),
      title,
      cover,
      url: DAN_API + '/posts/' + post.id,
      subtitle: 'rating:' + post.rating,
      detailLayout: 'gallery',
      likes: favCount,
      stats: { likes: favCount > 0 ? favCount : undefined },
      contentRating: ratingOf(post.rating),
      coverRating: ratingOf(post.rating),
      coverAspect: clampedAspect,
      authors: artists,
      author: artists.length ? { name: artists[0].replace(/_/g, ' '), search: { keyword: artists[0] } } : undefined,
      uploaded: post.created_at || '',
      publishedAt: post.created_at || undefined,
      media: [{ type: 'image', url: fullImg, preview: cover, aspect: clampedAspect || undefined }],
      tags: tagsFrom(post),
      pages: 1,
    };
  }

  function plainCommentText(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'danbooru',
    name: 'Danbooru',
    version: '1.1.0',
    minAppVersion: '3.0.0',
    type: 'comic',
    category: 'illustration',
    language: 'multi',
    color: '#3B73AF',
    description: '二次元图片图集，保留站内安全、擦边与 R18 分级',
    homepage: DAN_API,
    domains: ['donmai.us'],
    network: {
      mode: 'native',
      vpnHint: true,
      headers: {
        'User-Agent': DAN_UA,
        Accept: 'application/json',
      },
    },
    imageHeaders: {
      'User-Agent': DAN_UA,
    },
    linkPatterns: ['danbooru\\.donmai\\.us/posts/(\\d+)'],
    idPattern: '^(\\d{1,12})$',
    defaultFeed: 'popular',
    layout: 'masonry',
    pagination: 'infinite',
    detailLayout: 'gallery',
    browseLayout: 'grid',
    feeds: [
      { key: 'popular', label: '热门', layout: 'masonry', pagination: 'infinite', options: [ratingOption, sortOption] },
      { key: 'latest', label: '最新', layout: 'masonry', pagination: 'infinite', options: [ratingOption, { ...sortOption, default: 'date' }] },
      { key: 'category', label: '分类', layout: 'masonry', pagination: 'infinite', options: [ratingOption, { ...sortOption, default: 'date' }] },
    ],
    searchHint: '支持原站标签及 rating:g/s/q/e；匿名搜索最多两个普通标签，标签内空格请用下划线',
    searchFilters: [ratingOption, sortOption],

    async listing(path, params, page, alternate, cursor) {
      const p = pageOf(page);
      const load = async (tags) => {
        const res = await this.http.get(DAN_API + path, {
          params: { ...params, tags, page: p, limit: 20 },
          headers: DAN_HEADERS,
        });
        if (!res || typeof res.status !== 'number') {
          throw Jmlis.error('NETWORK', 'Empty HTTP response');
        }
        if (res.status < 200 || res.status >= 300) {
          const err = res.status === 404
            ? Jmlis.error('NOT_FOUND', 'HTTP 404', { statusCode: 404 })
            : Jmlis.error('HTTP', 'HTTP ' + res.status, { statusCode: res.status });
          err._httpStatus = res.status;
          err._httpBody = String(res.body || '');
          throw err;
        }
        let data;
        try {
          data = JSON.parse(String(res.body || ''));
        } catch (_) {
          throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
        }
        if (!Array.isArray(data)) throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
        return data;
      };

      let joined = Boolean(alternate && p > 1 && cursor === 'joined:' + p);
      let data;
      let limitError = null;
      try {
        data = await load(joined ? alternate : params.tags);
      } catch (e) {
        // Anonymous requests can hit the tag cap when a sort is included.
        if (
          !alternate ||
          p !== 1 ||
          e._httpStatus !== 422 ||
          !/cannot search for more than \d+ tags/i.test(e._httpBody || '')
        ) {
          throw e;
        }
        limitError = e;
      }

      if (alternate && p === 1 && (limitError || !data.length)) {
        data = await load(alternate);
        if (limitError && !data.length) throw limitError;
        joined = true;
      }

      const items = [];
      for (const post of data) {
        if (!post || !Number.isSafeInteger(post.id) || !['g', 's', 'q', 'e'].includes(post.rating)) {
          throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
        }
        if (!readable(post)) continue;
        if (!danImage(post.file_url)) throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
        items.push(postItem(post));
      }

      const out = { items, page: p, hasNext: data.length >= 20 };
      if (joined && data.length >= 20) out.cursor = 'joined:' + (p + 1);
      return out;
    },

    async feed(key, req = {}) {
      if (key === 'category') {
        return this.listing(
          '/posts.json',
          { tags: filterTags('', { sort: 'date', ...(req.options || {}) }, req.common) },
          req.page
        );
      }
      if (!['popular', 'latest'].includes(key)) {
        throw Jmlis.error('CONFIG', '未知 Danbooru 列表');
      }
      return this.listing(
        '/posts.json',
        { tags: filterTags(key === 'popular' ? 'order:rank' : '', req.options, req.common) },
        req.page
      );
    },

    async search(req = {}) {
      const keyword = filterTags(req.keyword, req.filters, req.common);
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const text = String(req.keyword || '').trim();
      const phrase = /^[a-z0-9][a-z0-9-]*(?:\s+[a-z0-9][a-z0-9-]*)+$/i.test(text) &&
        !/\b(?:or|and|not)\b/i.test(text)
        ? text.replace(/\s+/g, '_')
        : '';
      const alternate = phrase ? filterTags(phrase, req.filters, req.common) : '';
      return this.listing('/posts.json', { tags: keyword }, req.page, alternate, req.cursor);
    },

    async searchSuggestions(keyword) {
      const match = /^(.*\s)?(-?)([^\s:]+)$/.exec(String(keyword || ''));
      if (!match) return [];
      const rows = await this.http.json(DAN_API + '/tags.json', {
        headers: DAN_HEADERS,
        params: {
          'search[name_matches]': match[3] + '*',
          'search[order]': 'count',
          limit: 10,
        },
      });
      if (!Array.isArray(rows)) throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
      return rows
        .filter((row) => row && typeof row.name === 'string')
        .slice(0, 10)
        .map((row) => ({
          keyword: (match[1] || '') + match[2] + row.name,
          label: row.name.replace(/_/g, ' '),
          subtitle: '',
        }));
    },

    async post(value) {
      const id = idOf(value);
      const post = await this.http.json(DAN_API + '/posts/' + id + '.json', { headers: DAN_HEADERS });
      if (!post || String(post.id) !== id || !['g', 's', 'q', 'e'].includes(post.rating)) {
        throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
      }
      if (!readable(post)) throw Jmlis.error('NOT_FOUND', 'Danbooru 帖子没有可用原图');
      if (!danImage(post.file_url)) throw Jmlis.error('PARSE', 'Danbooru 返回无效数据');
      return post;
    },

    async detail(id) {
      const post = await this.post(id);
      const item = postItem(post);
      return {
        ...item,
        chapters: null,
        singleChapterId: '_',
        description: [
          'rating:' + post.rating,
          Number.isFinite(post.score) ? 'score:' + post.score : '',
          String(post.source || ''),
        ].filter(Boolean).join('\n'),
        tags: tagsFrom(post),
      };
    },

    async chapter(id, chapterId) {
      if (chapterId && chapterId !== '_') {
        throw Jmlis.error('NOT_FOUND', '内容不存在或已被删除');
      }
      const post = await this.post(id);
      const url = danImage(post.file_url);
      if (!url) throw Jmlis.error('PARSE', 'Danbooru 帖子没有可用原图');
      return {
        pages: [
          {
            url,
            width: Number(post.image_width) || undefined,
            height: Number(post.image_height) || undefined,
          },
        ],
      };
    },

    async comments(value, req = {}) {
      const id = idOf(value);
      const page = pageOf(req.page);
      if (req.parentId) return { items: [], page, hasNext: false };
      const rows = await this.http.json(DAN_API + '/comments.json', {
        headers: DAN_HEADERS,
        params: {
          group_by: 'comment',
          'search[post_id]': id,
          limit: 20,
          page,
        },
      });
      if (!Array.isArray(rows) || rows.some((c) => !c || !c.id || String(c.post_id) !== id || typeof c.body !== 'string')) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const items = rows
        .filter((c) => !c.is_deleted)
        .map((c) => ({
          id: String(c.id),
          author: {
            name: String((c.creator && c.creator.name) || c.creator_name || c.creator_id || ''),
            url: c.creator_id ? DAN_API + '/users/' + c.creator_id : undefined,
          },
          body: plainCommentText(c.body),
          date: c.created_at || '',
          likes: Number(c.score) || 0,
          replyCount: 0,
          repliesAvailable: false,
          replies: [],
        }))
        .filter((c) => c.body.length > 0);
      return { items, page, hasNext: rows.length === 20 };
    },
  });
})();
