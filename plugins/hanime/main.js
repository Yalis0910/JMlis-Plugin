(() => {
  const BASE = 'https://hanime.tv';
  const SEARCH_API = 'https://guest.freeanimehentai.net/api/v11/search_hvs';
  const COMMENTS_API = 'https://guest.freeanimehentai.net/api/v11/videos/';
  const CSRF_API = 'https://ct.hanime.tv/csrf-token';
  const HANDSHAKE_API = 'https://auth.hanime.tv/api/v11/handshake';
  const CACHE_TTL_MS = 15 * 60 * 1000;
  const MAX_DB_BYTES = 12 * 1024 * 1024;
  const PAGE_SIZE = 24;

  let database = null;
  let databaseAt = 0;
  let pendingDatabase = null;
  let ivSeq = 0;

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

  function safeHttpsHref(raw, base) {
    const u = safeHttpsUrl(raw, base);
    return u ? u.href : '';
  }

  function validId(value) {
    const id = String(value == null ? '' : value);
    if (!/^[a-z0-9][a-z0-9-]{0,219}$/.test(id)) {
      throw Jmlis.error('NOT_FOUND', '影片编号无效');
    }
    return id;
  }

  function extractTags(row) {
    return (Array.isArray(row && row.tags) ? row.tags : [])
      .map((t) => (typeof t === 'string' ? t : (t && t.name) || ''))
      .filter(Boolean);
  }

  const SORT_OPTIONS = [
    { value: 'views', label: '最多观看' },
    { value: 'newest', label: '最新上传' },
    { value: 'likes', label: '最多点赞' },
    { value: 'released', label: '最新发行' },
  ];

  function formatDuration(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s)) return s;
    let total = 0;
    const iso = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(s);
    if (iso && (iso[1] || iso[2] || iso[3] || iso[4])) {
      total =
        (Number(iso[1]) || 0) * 86400 +
        (Number(iso[2]) || 0) * 3600 +
        (Number(iso[3]) || 0) * 60 +
        Math.floor(Number(iso[4]) || 0);
    } else if (/^\d+(?:\.\d+)?$/.test(s)) {
      total = Math.floor(Number(s));
    } else {
      return '';
    }
    if (!Number.isFinite(total) || total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    const ss = String(sec).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function toItem(row) {
    if (!row || !row.name) return null;
    try {
      const id = validId(row.slug);
      const cover = safeHttpsHref(row.cover_url, BASE);
      const brand = row.brand ? String(row.brand).trim() : '';
      const views = Number.isFinite(Number(row.views)) && Number(row.views) >= 0
        ? Math.floor(Number(row.views))
        : undefined;
      const likesNum = Number.isFinite(Number(row.likes)) && Number(row.likes) >= 0
        ? Math.floor(Number(row.likes))
        : undefined;
      const ts = Number(row.released_at_unix || row.created_at_unix);
      const publishedAt = Number.isFinite(ts) && ts > 0 && ts < 8640000000000
        ? new Date(ts * 1000).toISOString()
        : '';
      const tags = extractTags(row);
      const item = {
        id,
        title: String(row.name),
        cover,
        coverAspect: 16 / 9,
        mediaType: 'video',
      };
      if (brand) {
        item.authors = [brand];
        item.author = {
          name: brand,
          search: { keyword: '', filters: { brand } },
        };
      }
      if (views !== undefined) item.views = views;
      if (likesNum !== undefined) item.likes = String(likesNum);
      if (publishedAt) item.publishedAt = publishedAt;
      if (tags.length) item.tags = tags;
      return item;
    } catch (_) {
      return null;
    }
  }

  async function loadRecords(ctx) {
    if (database && Date.now() - databaseAt < CACHE_TTL_MS) return database;
    if (!pendingDatabase) {
      pendingDatabase = (async () => {
        const res = ctx.http.ensureOk(await ctx.http.get(SEARCH_API));
        const body = String(res.body || '');
        if (body.length > MAX_DB_BYTES) {
          throw Jmlis.error('PARSE', '影片列表解析失败');
        }
        let data;
        try {
          data = JSON.parse(body);
        } catch (_) {
          throw Jmlis.error('PARSE', '影片列表解析失败');
        }
        const rows = Array.isArray(data) ? data : (data && data.data);
        if (!Array.isArray(rows)) {
          throw Jmlis.error('PARSE', '影片列表解析失败');
        }
        database = rows.filter((x) => x && typeof x.slug === 'string' && typeof x.name === 'string');
        databaseAt = Date.now();
        return database;
      })().finally(() => {
        pendingDatabase = null;
      });
    }
    return pendingDatabase;
  }

  function searchData(data, req, isRank) {
    const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
    const words = String((req && req.keyword) || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const opts = (isRank ? (req && req.options) : (req && req.filters)) || {};
    const tag = String(opts.tag || '');
    const brand = String(opts.brand || '');

    const rows = data.filter((x) => {
      if (tag && !extractTags(x).includes(tag)) return false;
      if (brand && x.brand !== brand) return false;
      if (!words.length) return true;
      const haystack = [x.name, x.search_titles, x.description, x.brand, x.tags]
        .map((v) => (Array.isArray(v) ? v.map((t) => (typeof t === 'object' && t ? t.name || '' : t)).join(' ') : String(v || '')))
        .join(' ')
        .toLowerCase();
      return words.every((w) => haystack.includes(w));
    });

    const sort = String(opts.sort || (isRank ? 'views' : 'newest'));

    rows.sort((a, b) => {
      if (sort === 'newest') return Number(b.created_at_unix || 0) - Number(a.created_at_unix || 0);
      if (sort === 'released') return Number(b.released_at_unix || b.created_at_unix || 0) - Number(a.released_at_unix || a.created_at_unix || 0);
      if (sort === 'likes') return Number(b.likes || 0) - Number(a.likes || 0);
      return Number(b.views || 0) - Number(a.views || 0);
    });

    const start = (page - 1) * PAGE_SIZE;
    const items = rows.slice(start, start + PAGE_SIZE).map(toItem).filter(Boolean);
    return {
      items,
      page,
      hasNext: page * PAGE_SIZE < rows.length,
      totalPages: Math.ceil(rows.length / PAGE_SIZE),
    };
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

  async function fetchDoc(ctx, path) {
    const res = ctx.http.ensureOk(await ctx.http.get(`${BASE}${path}`));
    const html = String(res.body || '');
    const doc = await Jmlis.html.parse(html);
    return { html, doc };
  }

  function parseCards(doc) {
    const out = [];
    const seen = new Set();
    for (const a of doc.select('main a[href*="/videos/hentai/"]')) {
      const u = Jmlis.url.parse(a.attr('href'), BASE);
      if (!u || u.origin !== BASE) continue;
      const m = /^\/videos\/hentai\/([a-z0-9-]+)$/.exec(u.pathname);
      if (!m || seen.has(m[1])) continue;
      const img = a.selectFirst('img');
      if (!img) continue;
      const h3 = a.selectFirst('h3');
      const title = Jmlis.utils.collapseWhitespace((h3 ? h3.text() : '') || img.attr('alt'));
      if (!title) continue;
      const cover = safeHttpsHref(img.attr('src'), BASE);
      seen.add(m[1]);
      out.push({
        id: m[1],
        title,
        cover,
        coverAspect: 16 / 9,
        mediaType: 'video',
      });
    }
    return out;
  }

  function normalizeCommentText(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function formatCommentItem(row, type, parentId) {
    if (!row || row.type !== type || !/^\d+$/.test(String(row.id)) || typeof row.text !== 'string') {
      throw Jmlis.error('PARSE', '评论数据无效');
    }
    let bodyText = normalizeCommentText(row.text);
    const target = row.reply_to_author;
    if (target && target.name && !row.is_deleted) {
      bodyText = `@${target.name}${bodyText ? ' ' + bodyText : ''}`;
    }
    if (!bodyText) throw Jmlis.error('PARSE', '评论数据无效');

    const author = row.author || {};
    const badges = [];
    if (row.is_deleted) badges.push('已删除');
    else if (row.is_edited) badges.push('已编辑');
    const time = Number(row.created_at_unix);
    const replyCount = Math.max(0, Number(row.reply_count) || 0);
    const item = {
      id: `${type}:${row.id}`,
      author: {
        name: String(author.name || ''),
        avatar: safeHttpsHref(author.avatar_url, BASE),
        url: safeHttpsHref(author.channel_url, BASE),
        badges,
      },
      body: bodyText,
      date: Number.isFinite(time) && time > 0 && time < 8640000000000 ? new Date(time * 1000).toISOString() : '',
      likes: Math.max(0, Number(row.upvotes) || 0),
      replyCount,
      repliesAvailable: type === 'thread' && (replyCount > 0 || row.has_reply_records === true),
      replies: [],
    };
    if (parentId) item.parentId = parentId;
    return item;
  }

  // ===== Pure-JS UTF-8, Base64URL, Hex helpers (QuickJS safe) =====
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_MAP = {};
  for (let i = 0; i < B64_CHARS.length; i++) B64_MAP[B64_CHARS.charAt(i)] = i;

  function utf8Encode(str) {
    const s = String(str || '');
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          c = 0x10000 + ((c - 0xD800) << 10) + (next - 0xDC00);
          i++;
        }
      }
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      } else if (c < 0x10000) {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      } else {
        out.push(
          0xF0 | (c >> 18),
          0x80 | ((c >> 12) & 0x3F),
          0x80 | ((c >> 6) & 0x3F),
          0x80 | (c & 0x3F)
        );
      }
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    let out = '';
    let i = 0;
    while (i < bytes.length) {
      const b0 = bytes[i++];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
      } else if (b0 < 0xE0) {
        if (i >= bytes.length) break;
        const b1 = bytes[i++] & 0x3F;
        out += String.fromCharCode(((b0 & 0x1F) << 6) | b1);
      } else if (b0 < 0xF0) {
        if (i + 1 >= bytes.length) break;
        const b1 = bytes[i++] & 0x3F;
        const b2 = bytes[i++] & 0x3F;
        out += String.fromCharCode(((b0 & 0x0F) << 12) | (b1 << 6) | b2);
      } else {
        if (i + 2 >= bytes.length) break;
        const b1 = bytes[i++] & 0x3F;
        const b2 = bytes[i++] & 0x3F;
        const b3 = bytes[i++] & 0x3F;
        const cp = ((b0 & 0x07) << 18) | (b1 << 12) | (b2 << 6) | b3;
        const adj = cp - 0x10000;
        out += String.fromCharCode(0xD800 + (adj >> 10), 0xDC00 + (adj & 0x3FF));
      }
    }
    return out;
  }

  function hexToBytes(hex) {
    const clean = String(hex || '').trim();
    const out = new Uint8Array(clean.length >> 1);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) & 0xFF;
    }
    return out;
  }

  function base64UrlEncode(bytes) {
    let out = '';
    const len = bytes.length;
    for (let i = 0; i < len; i += 3) {
      const a = bytes[i];
      const b = i + 1 < len ? bytes[i + 1] : 0;
      const c = i + 2 < len ? bytes[i + 2] : 0;
      const triple = (a << 16) | (b << 8) | c;
      out += B64_CHARS.charAt((triple >> 18) & 63);
      out += B64_CHARS.charAt((triple >> 12) & 63);
      if (i + 1 < len) out += B64_CHARS.charAt((triple >> 6) & 63);
      if (i + 2 < len) out += B64_CHARS.charAt(triple & 63);
    }
    return out.replace(/\+/g, '-').replace(/\//g, '_');
  }

  function base64UrlDecode(value) {
    if (typeof value !== 'string' || !value || value.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw Jmlis.error('PARSE', '视频解析失败');
    }
    const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const out = [];
    for (let i = 0; i < b64.length; i += 4) {
      const c0 = B64_MAP[b64.charAt(i)];
      const c1 = i + 1 < b64.length ? B64_MAP[b64.charAt(i + 1)] : 0;
      const has2 = i + 2 < b64.length;
      const has3 = i + 3 < b64.length;
      const c2 = has2 ? B64_MAP[b64.charAt(i + 2)] : 0;
      const c3 = has3 ? B64_MAP[b64.charAt(i + 3)] : 0;
      if (c0 === undefined || c1 === undefined || (has2 && c2 === undefined) || (has3 && c3 === undefined)) {
        throw Jmlis.error('PARSE', '视频解析失败');
      }
      const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      out.push((triple >> 16) & 0xFF);
      if (has2) out.push((triple >> 8) & 0xFF);
      if (has3) out.push(triple & 0xFF);
    }
    return new Uint8Array(out);
  }

  // ===== Pure-JS AES-256-GCM (NIST SP 800-38D, QuickJS safe) =====
  const AES_SBOX = new Uint8Array([
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
  ]);
  const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40];

  function xtime(a) {
    return ((a << 1) ^ ((a & 0x80) ? 0x1B : 0)) & 0xFF;
  }

  function aes256ExpandKey(key) {
    const w = new Uint8Array(240);
    w.set(key);
    let rconIdx = 0;
    let bytesGen = 32;
    while (bytesGen < 240) {
      let t0 = w[bytesGen - 4];
      let t1 = w[bytesGen - 3];
      let t2 = w[bytesGen - 2];
      let t3 = w[bytesGen - 1];
      if (bytesGen % 32 === 0) {
        const tmp = AES_SBOX[t1] ^ AES_RCON[rconIdx++];
        t1 = AES_SBOX[t2];
        t2 = AES_SBOX[t3];
        t3 = AES_SBOX[t0];
        t0 = tmp;
      } else if (bytesGen % 32 === 16) {
        t0 = AES_SBOX[t0];
        t1 = AES_SBOX[t1];
        t2 = AES_SBOX[t2];
        t3 = AES_SBOX[t3];
      }
      w[bytesGen] = w[bytesGen - 32] ^ t0;
      w[bytesGen + 1] = w[bytesGen - 31] ^ t1;
      w[bytesGen + 2] = w[bytesGen - 30] ^ t2;
      w[bytesGen + 3] = w[bytesGen - 29] ^ t3;
      bytesGen += 4;
    }
    return w;
  }

  function aes256EncryptBlock(rk, input, out) {
    const s = new Uint8Array(16);
    for (let i = 0; i < 16; i++) s[i] = input[i] ^ rk[i];
    for (let round = 1; round <= 14; round++) {
      const b0 = AES_SBOX[s[0]], b1 = AES_SBOX[s[5]], b2 = AES_SBOX[s[10]], b3 = AES_SBOX[s[15]];
      const b4 = AES_SBOX[s[4]], b5 = AES_SBOX[s[9]], b6 = AES_SBOX[s[14]], b7 = AES_SBOX[s[3]];
      const b8 = AES_SBOX[s[8]], b9 = AES_SBOX[s[13]], b10 = AES_SBOX[s[2]], b11 = AES_SBOX[s[7]];
      const b12 = AES_SBOX[s[12]], b13 = AES_SBOX[s[1]], b14 = AES_SBOX[s[6]], b15 = AES_SBOX[s[11]];
      const off = round * 16;
      if (round < 14) {
        const t0 = b0 ^ b1 ^ b2 ^ b3;
        s[0] = b0 ^ t0 ^ xtime(b0 ^ b1) ^ rk[off];
        s[1] = b1 ^ t0 ^ xtime(b1 ^ b2) ^ rk[off + 1];
        s[2] = b2 ^ t0 ^ xtime(b2 ^ b3) ^ rk[off + 2];
        s[3] = b3 ^ t0 ^ xtime(b3 ^ b0) ^ rk[off + 3];
        const t1 = b4 ^ b5 ^ b6 ^ b7;
        s[4] = b4 ^ t1 ^ xtime(b4 ^ b5) ^ rk[off + 4];
        s[5] = b5 ^ t1 ^ xtime(b5 ^ b6) ^ rk[off + 5];
        s[6] = b6 ^ t1 ^ xtime(b6 ^ b7) ^ rk[off + 6];
        s[7] = b7 ^ t1 ^ xtime(b7 ^ b4) ^ rk[off + 7];
        const t2 = b8 ^ b9 ^ b10 ^ b11;
        s[8] = b8 ^ t2 ^ xtime(b8 ^ b9) ^ rk[off + 8];
        s[9] = b9 ^ t2 ^ xtime(b9 ^ b10) ^ rk[off + 9];
        s[10] = b10 ^ t2 ^ xtime(b10 ^ b11) ^ rk[off + 10];
        s[11] = b11 ^ t2 ^ xtime(b11 ^ b8) ^ rk[off + 11];
        const t3 = b12 ^ b13 ^ b14 ^ b15;
        s[12] = b12 ^ t3 ^ xtime(b12 ^ b13) ^ rk[off + 12];
        s[13] = b13 ^ t3 ^ xtime(b13 ^ b14) ^ rk[off + 13];
        s[14] = b14 ^ t3 ^ xtime(b14 ^ b15) ^ rk[off + 14];
        s[15] = b15 ^ t3 ^ xtime(b15 ^ b12) ^ rk[off + 15];
      } else {
        s[0] = b0 ^ rk[off]; s[1] = b1 ^ rk[off + 1]; s[2] = b2 ^ rk[off + 2]; s[3] = b3 ^ rk[off + 3];
        s[4] = b4 ^ rk[off + 4]; s[5] = b5 ^ rk[off + 5]; s[6] = b6 ^ rk[off + 6]; s[7] = b7 ^ rk[off + 7];
        s[8] = b8 ^ rk[off + 8]; s[9] = b9 ^ rk[off + 9]; s[10] = b10 ^ rk[off + 10]; s[11] = b11 ^ rk[off + 11];
        s[12] = b12 ^ rk[off + 12]; s[13] = b13 ^ rk[off + 13]; s[14] = b14 ^ rk[off + 14]; s[15] = b15 ^ rk[off + 15];
      }
    }
    out.set(s);
  }

  function gf128Mul(x, y) {
    const z = new Uint8Array(16);
    const v = new Uint8Array(y);
    for (let i = 0; i < 128; i++) {
      if ((x[i >> 3] & (0x80 >> (i & 7))) !== 0) {
        for (let j = 0; j < 16; j++) z[j] ^= v[j];
      }
      const lsb = v[15] & 1;
      for (let j = 15; j > 0; j--) {
        v[j] = ((v[j] >>> 1) | ((v[j - 1] & 1) << 7)) & 0xFF;
      }
      v[0] = (v[0] >>> 1) & 0xFF;
      if (lsb) v[0] ^= 0xE1;
    }
    return z;
  }

  function ghash(h, aad, data) {
    let y = new Uint8Array(16);
    function feed(buf) {
      for (let i = 0; i < buf.length; i += 16) {
        for (let j = 0; j < 16 && i + j < buf.length; j++) y[j] ^= buf[i + j];
        y = gf128Mul(y, h);
      }
    }
    if (aad && aad.length) feed(aad);
    if (data && data.length) feed(data);
    const lens = new Uint8Array(16);
    const aadBits = (aad ? aad.length : 0) * 8;
    const dataBits = (data ? data.length : 0) * 8;
    const aadHi = Math.floor(aadBits / 0x100000000);
    const aadLo = aadBits >>> 0;
    const dataHi = Math.floor(dataBits / 0x100000000);
    const dataLo = dataBits >>> 0;
    lens[0] = (aadHi >>> 24) & 0xFF; lens[1] = (aadHi >>> 16) & 0xFF; lens[2] = (aadHi >>> 8) & 0xFF; lens[3] = aadHi & 0xFF;
    lens[4] = (aadLo >>> 24) & 0xFF; lens[5] = (aadLo >>> 16) & 0xFF; lens[6] = (aadLo >>> 8) & 0xFF; lens[7] = aadLo & 0xFF;
    lens[8] = (dataHi >>> 24) & 0xFF; lens[9] = (dataHi >>> 16) & 0xFF; lens[10] = (dataHi >>> 8) & 0xFF; lens[11] = dataHi & 0xFF;
    lens[12] = (dataLo >>> 24) & 0xFF; lens[13] = (dataLo >>> 16) & 0xFF; lens[14] = (dataLo >>> 8) & 0xFF; lens[15] = dataLo & 0xFF;
    feed(lens);
    return y;
  }

  function inc32(counter) {
    let val = ((counter[12] << 24) | (counter[13] << 16) | (counter[14] << 8) | counter[15]) >>> 0;
    val = (val + 1) >>> 0;
    counter[12] = (val >>> 24) & 0xFF;
    counter[13] = (val >>> 16) & 0xFF;
    counter[14] = (val >>> 8) & 0xFF;
    counter[15] = val & 0xFF;
  }

  function aes256GcmCrypt(rk, iv12, input, out) {
    const cb = new Uint8Array(16);
    cb.set(iv12, 0);
    cb[15] = 1;
    const ks = new Uint8Array(16);
    for (let i = 0; i < input.length; i += 16) {
      inc32(cb);
      aes256EncryptBlock(rk, cb, ks);
      const end = Math.min(16, input.length - i);
      for (let j = 0; j < end; j++) out[i + j] = input[i + j] ^ ks[j];
    }
  }

  function aes256GcmEncrypt(plaintext, key32, iv12, aad) {
    const rk = aes256ExpandKey(key32);
    const h = new Uint8Array(16);
    aes256EncryptBlock(rk, new Uint8Array(16), h);
    const ct = new Uint8Array(plaintext.length);
    aes256GcmCrypt(rk, iv12, plaintext, ct);
    const s = ghash(h, aad, ct);
    const j0 = new Uint8Array(16);
    j0.set(iv12, 0);
    j0[15] = 1;
    const tagMask = new Uint8Array(16);
    aes256EncryptBlock(rk, j0, tagMask);
    const tag = new Uint8Array(16);
    for (let i = 0; i < 16; i++) tag[i] = s[i] ^ tagMask[i];
    return { data: ct, tag };
  }

  function aes256GcmDecrypt(ciphertext, tag16, key32, iv12, aad) {
    if (!tag16 || tag16.length !== 16) throw new Error('Invalid GCM tag');
    const rk = aes256ExpandKey(key32);
    const h = new Uint8Array(16);
    aes256EncryptBlock(rk, new Uint8Array(16), h);
    const s = ghash(h, aad, ciphertext);
    const j0 = new Uint8Array(16);
    j0.set(iv12, 0);
    j0[15] = 1;
    const tagMask = new Uint8Array(16);
    aes256EncryptBlock(rk, j0, tagMask);
    let diff = 0;
    for (let i = 0; i < 16; i++) diff |= (s[i] ^ tagMask[i] ^ tag16[i]);
    if (diff !== 0) throw new Error('GCM authentication failed');
    const pt = new Uint8Array(ciphertext.length);
    aes256GcmCrypt(rk, iv12, ciphertext, pt);
    return pt;
  }

  async function playerHeaders(url, csrf) {
    const time = String(Math.floor(Date.now() / 1000));
    const sig = await Jmlis.crypto.sha256(`${time},Xkdi29,${BASE},mn2,${time}`);
    const headers = {
      Referer: url,
      Origin: BASE,
      'x-signature-version': 'web2',
      'x-time': time,
      'x-signature': sig,
    };
    if (csrf !== undefined && csrf !== null) {
      headers['x-csrf-token'] = String(csrf);
    }
    return headers;
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'hanime',
    name: 'Hanime.tv',
    version: '1.1.1',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'anime',
    language: 'en',
    color: '#EC407A',
    description: '里番目录、排行与搜索；支持应用内多清晰度播放',
    homepage: BASE,
    domains: ['hanime.tv', 'hanime-cdn.com', 'guest.freeanimehentai.net'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    linkPatterns: ['hanime\\.tv/videos/hentai/([a-z0-9-]+)'],
    idPattern: '^[a-z0-9-]{1,220}$',
    defaultFeed: 'rank',
    layout: 'grid',
    pagination: 'paged',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [
      {
        key: 'rank',
        label: '排行',
        layout: 'grid',
        pagination: 'paged',
        options: [
          { key: 'sort', label: '排序', default: 'views', options: SORT_OPTIONS },
          { key: 'tag', label: '标签', default: '', dynamic: true, options: [] },
          { key: 'brand', label: '作者', default: '', dynamic: true, dependsOn: ['tag'], options: [] },
        ],
      },
      { key: 'trending', label: '热门', layout: 'grid', pagination: 'paged' },
    ],
    searchFilters: [
      { key: 'sort', label: '排序', default: 'newest', options: SORT_OPTIONS },
      { key: 'tag', label: '标签', default: '', dynamic: true, options: [] },
      { key: 'brand', label: '作者', default: '', dynamic: true, dependsOn: ['tag'], options: [] },
    ],

    async filterOptions(req = {}) {
      if ((req.scope === 'feed' && req.feed !== 'rank') || (req.filter !== 'tag' && req.filter !== 'brand')) {
        throw Jmlis.error('CONFIG', '筛选参数无效');
      }
      const rows = await loadRecords(this);
      const tag = String((req.values && req.values.tag) || '');
      const names = req.filter === 'tag'
        ? rows.reduce((acc, r) => acc.concat(extractTags(r)), [])
        : rows.filter((r) => !tag || extractTags(r).includes(tag)).map((r) => r.brand).filter(Boolean);
      const uniq = [...new Set(names)].sort((a, b) => a.localeCompare(b));
      return [{ value: '', label: '全部' }, ...uniq.map((value) => ({ value, label: value }))];
    },

    async feed(key, req = {}) {
      if (key === 'rank') {
        const rows = await loadRecords(this);
        return searchData(rows, { page: req.page, options: req.options, keyword: '' }, true);
      }
      if (key !== 'trending') {
        throw Jmlis.error('CONFIG', '未知列表');
      }
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      if (page > 1) return { items: [], page, hasNext: false };
      const { doc } = await fetchDoc(this, '/browse/trending');
      return { items: parseCards(doc), page: 1, hasNext: false };
    },

    async search(req = {}) {
      const kw = String(req.keyword || '').trim();
      const filters = req.filters || {};
      if (!kw && !filters.tag && !filters.brand) {
        return { items: [], page: 1, hasNext: false };
      }
      const rows = await loadRecords(this);
      return searchData(rows, req, false);
    },

    async detail(value) {
      const id = validId(value);
      const url = `${BASE}/videos/hentai/${id}`;
      const { html, doc } = await fetchDoc(this, `/videos/hentai/${id}`);
      let meta = null;
      for (const x of extractJsonLd(html)) {
        if (x && x['@type'] === 'VideoObject') {
          meta = x;
          break;
        }
      }
      if (!meta || !meta.name) {
        throw Jmlis.error('NOT_FOUND', '影片不存在');
      }
      const seenTags = new Set();
      const tags = [];
      for (const a of doc.select('main a[href*="/browse/tags/"]')) {
        const name = Jmlis.utils.collapseWhitespace(a.text());
        if (!name || seenTags.has(name)) continue;
        seenTags.add(name);
        tags.push({ name, keyword: '', filters: { tag: name } });
      }
      const thumbRaw = Array.isArray(meta.thumbnailUrl) ? meta.thumbnailUrl[0] : meta.thumbnailUrl;
      const duration = formatDuration(meta.duration);
      const uploaded = String(meta.uploadDate || meta.datePublished || '').trim();
      let brand = '';
      if (database) {
        const matchRow = database.find((r) => r && r.slug === id);
        if (matchRow && matchRow.brand) brand = String(matchRow.brand).trim();
      }
      if (!brand) {
        const brandEl = doc.selectFirst('main a[href*="/browse/brands/"], .brand-link, [itemprop="author"] [itemprop="name"]');
        if (brandEl) brand = Jmlis.utils.collapseWhitespace(brandEl.text());
      }
      let views = 0;
      if (meta.interactionStatistic) {
        const statsList = Array.isArray(meta.interactionStatistic) ? meta.interactionStatistic : [meta.interactionStatistic];
        for (const st of statsList) {
          const cnt = Number(st && st.userInteractionCount);
          if (Number.isFinite(cnt) && cnt > 0) {
            views = Math.floor(cnt);
            break;
          }
        }
      }
      const stats = {};
      if (views > 0) stats.views = views;
      const detail = {
        id,
        title: String(meta.name),
        cover: safeHttpsHref(thumbRaw, BASE),
        coverAspect: 16 / 9,
        url,
        description: String(meta.description || ''),
        chapters: null,
        singleChapterId: id,
        mediaType: 'video',
        tags: tags.length ? [{ namespace: 'tag', label: '标签', tags }] : [],
        authors: brand ? [brand] : [],
        authorSearch: brand ? { keyword: '', filters: { brand } } : null,
        related: parseCards(doc).filter((x) => x.id !== id),
      };
      if (duration) detail.duration = duration;
      if (uploaded) detail.uploaded = uploaded;
      if (views > 0) detail.views = views;
      if (Object.keys(stats).length) detail.stats = stats;
      return detail;
    },

    async comments(value, req = {}) {
      const id = validId(value);
      const sort = req.sort && req.sort !== 'default' ? String(req.sort) : 'new';
      const parent = req.parentId == null || String(req.parentId).trim() === '' ? null : String(req.parentId).trim();
      if (sort !== 'new' && sort !== 'top') {
        throw Jmlis.error('UNSUPPORTED', '评论暂不支持此操作');
      }
      if (parent && !/^thread:\d+$/.test(parent)) {
        throw Jmlis.error('CONFIG', '评论参数无效');
      }
      if (req.cursor != null && !/^[1-9]\d{0,8}$/.test(String(req.cursor))) {
        throw Jmlis.error('CONFIG', '评论参数无效');
      }
      const page = req.cursor == null ? Math.max(1, Math.floor(Number(req.page) || 1)) : Number(req.cursor);
      if (!Number.isSafeInteger(page) || page > 100000000) {
        throw Jmlis.error('CONFIG', '评论参数无效');
      }

      const url = `${BASE}/videos/hentai/${id}`;
      const headers = await playerHeaders(url, null);
      const suffix = parent ? `/${parent.slice(7)}/replies` : '';
      const res = this.http.ensureOk(await this.http.get(
        `${COMMENTS_API}${encodeURIComponent(id)}/comments${suffix}`,
        { headers, params: { page, page_size: parent ? 30 : 20, sort } }
      ));

      let payload;
      try {
        payload = JSON.parse(String(res.body || ''));
      } catch (_) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const data = payload && payload.data !== undefined ? payload.data : payload;
      const rows = parent ? (data && data.replies) : (data && data.comments);
      if (
        !Array.isArray(rows) ||
        rows.some((row) => !row || typeof row !== 'object') ||
        Number(data.page) !== page ||
        (parent && (!Array.isArray(data.reply_replies) || data.reply_replies.some((row) => !row || typeof row !== 'object')))
      ) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }

      const items = [];
      const seen = new Set();
      for (const row of rows) {
        const children = parent
          ? data.reply_replies.filter((child) => String(child.parent_id) === String(row.id) && !child.is_deleted)
          : [];
        if (row.is_deleted && !(parent ? children.length : Number(row.reply_count) > 0 || row.has_reply_records === true)) {
          continue;
        }
        const item = formatCommentItem(row, parent ? 'reply' : 'thread', parent || undefined);
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        if (parent) {
          const childIds = new Set();
          item.replies = children
            .map((child) => formatCommentItem(child, 'reply_reply', item.id))
            .filter((child) => {
              if (childIds.has(child.id)) return false;
              childIds.add(child.id);
              return true;
            });
        }
        items.push(item);
      }

      const next = Number(data.next_page);
      if (data.next_page != null && (!Number.isSafeInteger(next) || next < 1 || next > 100000000)) {
        throw Jmlis.error('PARSE', '评论数据无效');
      }
      const hasNext = Number.isSafeInteger(next) && next > page;
      const result = {
        items,
        page,
        hasNext,
        cursor: hasNext ? String(next) : null,
        sorts: [{ value: 'new', label: '最新' }, { value: 'top', label: '热门' }],
      };
      if (!parent && Number.isFinite(Number(data.total_threads))) {
        result.total = Math.max(0, Number(data.total_threads));
      }
      return result;
    },

    async videos(value) {
      const id = validId(value);
      const url = `${BASE}/videos/hentai/${id}`;
      await fetchDoc(this, `/videos/hentai/${id}`);

      const keyHex = await Jmlis.crypto.sha256('htv-insecure-handshake-v1');
      const keyBytes = hexToBytes(keyHex);
      const aadBytes = utf8Encode('htv-insecure-v1');

      let response = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const csrfRes = this.http.ensureOk(await this.http.get(CSRF_API));
        let csrf;
        try {
          csrf = JSON.parse(String(csrfRes.body || ''));
        } catch (_) {
          throw Jmlis.error('PARSE', '视频解析失败');
        }
        if (!csrf || typeof csrf.csrf_token !== 'string' || !csrf.csrf_token) {
          throw Jmlis.error('PARSE', '视频解析失败');
        }
        const ivHex = await Jmlis.crypto.sha256(`${Date.now()}:${Math.random()}:${++ivSeq}:${id}:${Math.random()}`);
        const ivBytes = hexToBytes(ivHex.slice(0, 24));
        const payloadJson = JSON.stringify({
          timestamp_unix: Math.floor(Date.now() / 1000),
          directive: 'htv_player_handshake',
          slug: id,
        });
        const encrypted = aes256GcmEncrypt(utf8Encode(payloadJson), keyBytes, ivBytes, aadBytes);
        const envelopeJson = JSON.stringify({
          v: 1,
          alg: 'AES-256-GCM',
          iv: base64UrlEncode(ivBytes),
          tag: base64UrlEncode(encrypted.tag),
          data: base64UrlEncode(encrypted.data),
        });
        const token = base64UrlEncode(utf8Encode(envelopeJson));
        const headers = await playerHeaders(url, csrf.csrf_token);
        headers['Content-Type'] = 'application/json';
        response = await this.http.post(HANDSHAKE_API, {
          headers,
          body: JSON.stringify({ token }),
        });
        if (response.status >= 200 && response.status < 300) break;
        let errId = '';
        try {
          const parsedErr = JSON.parse(String(response.body || ''));
          errId = parsedErr && parsedErr.error_id ? String(parsedErr.error_id) : '';
        } catch (_) {}
        if (attempt > 0 || !/^CSRF_ERROR_[1-4]$/.test(errId)) {
          this.http.ensureOk(response);
        }
      }

      const xToken = response && response.headers ? (response.headers['x-token'] || '') : '';
      let envelope;
      try {
        envelope = JSON.parse(utf8Decode(base64UrlDecode(xToken)));
      } catch (_) {
        throw Jmlis.error('PARSE', '视频解析失败');
      }
      if (!envelope || envelope.v !== 1 || envelope.alg !== 'AES-256-GCM') {
        throw Jmlis.error('PARSE', '视频解析失败');
      }

      let data;
      try {
        const iv = base64UrlDecode(envelope.iv);
        const ct = base64UrlDecode(envelope.data);
        const tag = base64UrlDecode(envelope.tag);
        const plaintext = aes256GcmDecrypt(ct, tag, keyBytes, iv, aadBytes);
        data = JSON.parse(utf8Decode(plaintext));
      } catch (_) {
        throw Jmlis.error('PARSE', '视频解析失败');
      }

      const streams = [];
      const seen = new Set();
      for (const source of Array.isArray(data && data.sources) ? data.sources : []) {
        // Skip promotion entries (membership upsell placeholders).
        if (
          !source ||
          source.kind !== 'normal' ||
          typeof source.src !== 'string' ||
          !/^\/hls\/\d+\/[A-Za-z0-9]{1,1024}$/.test(source.src) ||
          seen.has(source.src)
        ) {
          continue;
        }
        const quality = Number(source.height);
        if (!Number.isInteger(quality) || quality <= 0 || quality > 4320) continue;
        seen.add(source.src);
        streams.push({
          _rank: quality,
          quality: String(quality),
          label: `${quality}P`,
          url: `${BASE}${source.src}`,
          format: 'hls',
          headers: { Referer: url, Origin: BASE },
        });
      }
      if (!streams.length) {
        throw Jmlis.error('PARSE', '视频解析失败');
      }
      streams.sort((a, b) => b._rank - a._rank);
      return streams.map((item, idx) => {
        const entry = {
          quality: item.quality,
          label: item.label,
          url: item.url,
          format: item.format,
          headers: item.headers,
        };
        if (idx === 0) entry.preferred = true;
        return entry;
      });
    },
  });
})();
