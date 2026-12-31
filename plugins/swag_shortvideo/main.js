(() => {
  const BASE = 'https://swag.live';
  const API = 'https://api.swag.live';
  const PUBLIC = 'https://public.swag.live';
  const ID_RE = /^[a-f0-9]{24}$/;
  const SKIP_CODES = new Set(['NOT_FOUND', 'UNSUPPORTED', 'LOGIN_REQUIRED']);
  const MAX_MANIFEST_LEN = 2 * 1024 * 1024;
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function validId(value) {
    const id = String(value == null ? '' : value).toLowerCase();
    if (!ID_RE.test(id)) throw Jmlis.error('NOT_FOUND', '视频编号无效');
    return id;
  }

  function isPublicHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.local')) return false;
    if (h.startsWith('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return false;
    return h.includes('.');
  }

  function publicHttpsUrl(raw, base = PUBLIC) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const u = Jmlis.url.parse(s, base);
    if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!isPublicHost(u.hostname)) return null;
    u.hash = '';
    return u;
  }

  function isSiteHttpsUrl(raw) {
    const u = publicHttpsUrl(raw, PUBLIC);
    if (!u) return null;
    const h = u.hostname.toLowerCase();
    if (h !== 'swag.live' && !h.endsWith('.swag.live')) return null;
    return u;
  }

  function formatDuration(seconds) {
    const sec = Math.floor(Number(seconds) || 0);
    if (sec <= 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function uuidV4() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : ((r & 0x3) | 0x8);
      return v.toString(16);
    });
  }

  function hexToBytes(hex) {
    const clean = String(hex || '');
    const out = new Uint8Array(clean.length >> 1);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const has1 = i + 1 < bytes.length;
      const has2 = i + 2 < bytes.length;
      const b1 = has1 ? bytes[i + 1] : 0;
      const b2 = has2 ? bytes[i + 2] : 0;
      const n = (b0 << 16) | (b1 << 8) | b2;
      out += B64_CHARS[(n >> 18) & 63];
      out += B64_CHARS[(n >> 12) & 63];
      out += has1 ? B64_CHARS[(n >> 6) & 63] : '=';
      out += has2 ? B64_CHARS[n & 63] : '=';
    }
    return out;
  }

  // ===== Pure JS AES-256-GCM decrypt (for QuickJS runtime without WebCrypto) =====
  const SBOX = new Uint8Array(256);
  const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);
  (function initSbox() {
    function rotl8(x, shift) {
      return ((x << shift) | (x >>> (8 - shift))) & 0xff;
    }
    let p = 1;
    let q = 1;
    do {
      p = p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0);
      p &= 0xff;
      q ^= q << 1;
      q ^= q << 2;
      q ^= q << 4;
      q ^= q & 0x80 ? 0x09 : 0;
      q &= 0xff;
      const xf = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4);
      SBOX[p] = xf ^ 0x63;
    } while (p !== 1);
    SBOX[0] = 0x63;
  })();

  function gmul(a, b) {
    let p = 0;
    for (let i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      const hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1b;
      b >>>= 1;
    }
    return p;
  }

  function aes256ExpandKey(keyBytes) {
    const rk = new Uint8Array(240);
    rk.set(keyBytes.subarray(0, 32), 0);
    let offset = 32;
    let rconIdx = 0;
    const temp = new Uint8Array(4);
    while (offset < 240) {
      temp[0] = rk[offset - 4];
      temp[1] = rk[offset - 3];
      temp[2] = rk[offset - 2];
      temp[3] = rk[offset - 1];
      if (offset % 32 === 0) {
        const t = temp[0];
        temp[0] = SBOX[temp[1]] ^ RCON[rconIdx++];
        temp[1] = SBOX[temp[2]];
        temp[2] = SBOX[temp[3]];
        temp[3] = SBOX[t];
      } else if (offset % 32 === 16) {
        temp[0] = SBOX[temp[0]];
        temp[1] = SBOX[temp[1]];
        temp[2] = SBOX[temp[2]];
        temp[3] = SBOX[temp[3]];
      }
      for (let i = 0; i < 4; i++) {
        rk[offset + i] = rk[offset - 32 + i] ^ temp[i];
      }
      offset += 4;
    }
    return rk;
  }

  function aes256EncryptBlock(block, rk) {
    const s = new Uint8Array(16);
    for (let i = 0; i < 16; i++) s[i] = block[i] ^ rk[i];
    for (let r = 1; r <= 14; r++) {
      for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];
      let t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
      t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
      t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
      if (r < 14) {
        for (let c = 0; c < 16; c += 4) {
          const a0 = s[c], a1 = s[c + 1], a2 = s[c + 2], a3 = s[c + 3];
          s[c] = gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3;
          s[c + 1] = a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3;
          s[c + 2] = a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3);
          s[c + 3] = gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2);
        }
      }
      const ro = r * 16;
      for (let i = 0; i < 16; i++) s[i] ^= rk[ro + i];
    }
    return s;
  }

  function gf128Mul(x, y) {
    const z = new Uint8Array(16);
    const v = new Uint8Array(y);
    for (let i = 0; i < 16; i++) {
      for (let bit = 7; bit >= 0; bit--) {
        if ((x[i] >>> bit) & 1) {
          for (let k = 0; k < 16; k++) z[k] ^= v[k];
        }
        const lsb = v[15] & 1;
        for (let k = 15; k > 0; k--) {
          v[k] = (v[k] >>> 1) | ((v[k - 1] & 1) << 7);
        }
        v[0] >>>= 1;
        if (lsb) v[0] ^= 0xe1;
      }
    }
    return z;
  }

  function ghash(h, ct) {
    let y = new Uint8Array(16);
    for (let i = 0; i < ct.length; i += 16) {
      const block = new Uint8Array(16);
      const end = Math.min(16, ct.length - i);
      for (let j = 0; j < end; j++) block[j] = ct[i + j];
      for (let j = 0; j < 16; j++) y[j] ^= block[j];
      y = gf128Mul(y, h);
    }
    // Length block: 64-bit big-endian AAD bits (0) || 64-bit big-endian CT bits
    const lenBlock = new Uint8Array(16);
    const ctBits = ct.length * 8;
    lenBlock[12] = (ctBits >>> 24) & 0xff;
    lenBlock[13] = (ctBits >>> 16) & 0xff;
    lenBlock[14] = (ctBits >>> 8) & 0xff;
    lenBlock[15] = ctBits & 0xff;
    for (let j = 0; j < 16; j++) y[j] ^= lenBlock[j];
    return gf128Mul(y, h);
  }

  function incCounter(counter) {
    const out = new Uint8Array(counter);
    for (let i = 15; i >= 12; i--) {
      out[i] = (out[i] + 1) & 0xff;
      if (out[i] !== 0) break;
    }
    return out;
  }

  function aes256GcmDecrypt(cipherAndTagHex, keyHex, nonceHex) {
    const ctTag = hexToBytes(cipherAndTagHex);
    const key = hexToBytes(keyHex);
    const nonce = hexToBytes(nonceHex);
    if (key.length !== 32 || nonce.length !== 12 || ctTag.length < 16) return null;
    const ctLen = ctTag.length - 16;
    const ct = ctTag.subarray(0, ctLen);
    const tag = ctTag.subarray(ctLen);

    const rk = aes256ExpandKey(key);
    const h = aes256EncryptBlock(new Uint8Array(16), rk);
    const j0 = new Uint8Array(16);
    j0.set(nonce, 0);
    j0[15] = 1;

    const s = ghash(h, ct);
    const eJ0 = aes256EncryptBlock(j0, rk);
    let diff = 0;
    for (let i = 0; i < 16; i++) diff |= (s[i] ^ eJ0[i]) ^ tag[i];
    if (diff !== 0) return null;

    const pt = new Uint8Array(ctLen);
    let cb = j0;
    for (let i = 0; i < ctLen; i += 16) {
      cb = incCounter(cb);
      const ks = aes256EncryptBlock(cb, rk);
      const end = Math.min(16, ctLen - i);
      for (let j = 0; j < end; j++) pt[i + j] = ct[i + j] ^ ks[j];
    }
    return pt;
  }

  async function apiGet(ctx, path, options = {}) {
    const r = await ctx.http.get(API + path, {
      headers: {
        Referer: `${BASE}/`,
        'Accept-Language': 'zh-TW',
        ...(options.headers || {}),
      },
      timeout: 20000,
    });
    if (!resOk(r)) {
      const status = r && typeof r.status === 'number' ? r.status : 0;
      throw Jmlis.error(
        status === 404 ? 'NOT_FOUND' : 'HTTP',
        status === 404 ? '视频不存在' : '短视频请求失败',
        { statusCode: status },
      );
    }
    try {
      return { data: JSON.parse(String(r.body || '')), headers: r.headers || {}, url: r.url };
    } catch (_) {
      throw Jmlis.error('PARSE', '短视频数据无效');
    }
  }

  function resOk(r) {
    return Boolean(r && typeof r.status === 'number' && r.status >= 200 && r.status < 300);
  }

  async function fetchManifestText(ctx, url) {
    const parsed = isSiteHttpsUrl(url);
    if (!parsed || !/\.m3u8$/i.test(parsed.pathname)) {
      throw Jmlis.error('PARSE', '短视频数据无效');
    }
    const res = await ctx.http.get(parsed.href, {
      timeout: 20000,
      headers: { Referer: `${BASE}/` },
    });
    if (!resOk(res)) {
      const status = res && typeof res.status === 'number' ? res.status : 0;
      throw Jmlis.error('HTTP', '短视频请求失败', { statusCode: status });
    }
    const body = String(res.body || '');
    if (!body || body.length > MAX_MANIFEST_LEN) {
      throw Jmlis.error('PARSE', '短视频数据无效');
    }
    return body;
  }

  function extractCover(row) {
    const meta = (row && row.metadata) || {};
    const clear = publicHttpsUrl(meta.thumbnail_url || '', PUBLIC);
    if (clear) return { url: clear.href, blurred: false };
    const blurred = publicHttpsUrl(meta.thumbnail_blurred_url || '', PUBLIC);
    if (blurred) return { url: blurred.href, blurred: true };
    return { url: '', blurred: false };
  }

  function formatUploaded(postedAt) {
    const n = Number(postedAt);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n * 1000);
    return Number.isFinite(d.getTime()) ? d.toISOString() : '';
  }

  function isPaidMessage(row) {
    return Number((row && (row.unlockPrice || row.unlock_price)) || 0) > 0;
  }

  async function loadWork(ctx, id) {
    const value = validId(id);
    const { data } = await apiGet(ctx, `/messages/${value}`);
    if (!data || typeof data !== 'object') {
      throw Jmlis.error('PARSE', '短视频数据无效');
    }
    const locked = isPaidMessage(data);
    const rawCaption = data.caption && typeof data.caption === 'object' ? data.caption.text : data.caption;
    const fullText = String(rawCaption || data.text || '').trim();
    const title = (fullText || value)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, '') || value;
    const { url: cover, blurred } = extractCover(data);
    const tagsList = (Array.isArray(data.hashtags) ? data.hashtags : [])
      .filter((x) => typeof x === 'string' && x.trim())
      .map((name) => {
        const clean = name.trim();
        return { name: clean, keyword: clean };
      });
    const assetWithDur = Array.isArray(data.assets) ? data.assets.find((x) => x && x.duration) : null;
    const duration = formatDuration(data.duration || (assetWithDur && assetWithDur.duration));
    const meta = data.metadata || {};
    const views = Number(meta.views ?? data.views);
    const likes = Number(meta.likes ?? meta.likeCount ?? data.likes ?? data.likeCount);
    const comments = Number(meta.comments ?? meta.commentCount ?? data.comments ?? data.commentCount);
    const uploaded = formatUploaded(data.postedAt);
    const sender = (data.sender && typeof data.sender === 'object' ? data.sender : null)
      || (data.author && typeof data.author === 'object' ? data.author : null)
      || (data.user && typeof data.user === 'object' ? data.user : null);
    const authorName = String(
      (sender && (sender.displayName || sender.username || sender.name)) ||
      (typeof data.sender === 'string' ? data.sender : '') ||
      '',
    ).trim();
    const authorAvatar = sender
      ? publicHttpsUrl(sender.avatar || sender.profileImage || sender.photo || '', PUBLIC)
      : null;

    const out = {
      id: value,
      title,
      cover,
      coverAspect: 9 / 16,
      url: `${BASE}/post/${value}`,
      description: fullText || title,
      tags: tagsList.length ? [{ namespace: 'tag', label: '标签', tags: tagsList }] : [],
      chapters: null,
      singleChapterId: value,
      mediaType: 'video',
    };
    if (locked) out.locked = true;
    if (blurred && cover) {
      out.media = [{ type: 'video', preview: cover, aspect: 9 / 16, chapterId: value, blurred: true }];
    }
    if (authorName) {
      out.authors = [authorName];
      out.author = { name: authorName, search: { keyword: authorName } };
      if (authorAvatar) out.author.avatar = authorAvatar.href;
      out.authorSearch = { keyword: authorName };
    }
    const stats = {};
    if (Number.isFinite(views) && views > 0) {
      out.views = Math.floor(views);
      stats.views = Math.floor(views);
    }
    if (Number.isFinite(likes) && likes > 0) {
      out.likes = String(Math.floor(likes));
      stats.likes = Math.floor(likes);
    }
    if (Number.isFinite(comments) && comments > 0) {
      stats.comments = Math.floor(comments);
    }
    if (Object.keys(stats).length) out.stats = stats;
    if (duration) out.duration = duration;
    if (uploaded) out.uploaded = uploaded;
    return out;
  }

  async function loadList(ctx, path, page) {
    const sep = path.includes('?') ? '&' : '?';
    const { data } = await apiGet(ctx, `${path}${sep}limit=20&page=${page}`);
    if (!Array.isArray(data)) throw Jmlis.error('PARSE', '短视频数据无效');
    const ids = data
      .map((row) => String((row && row.id) || ''))
      .filter((id) => ID_RE.test(id));
    const results = await Jmlis.utils.mapLimit(ids, 4, async (id) => {
      try {
        return await loadWork(ctx, id);
      } catch (err) {
        if (!SKIP_CODES.has(err && err.code)) throw err;
        return null;
      }
    });
    return {
      items: results.filter(Boolean),
      page,
      hasNext: data.length === 20,
    };
  }

  Jmlis.register({
    apiVersion: 1,
    key: 'swag_shortvideo',
    name: 'SWAG 短视频',
    version: '1.1.2',
    minAppVersion: '3.0.0',
    type: 'video',
    category: 'shortvideo',
    language: 'zh-Hant',
    color: '#e83e8c',
    description: 'SWAG 短视频，支持全部推荐流与 MP4 / AES-128 HLS 原生播放',
    homepage: `${BASE}/`,
    domains: ['swag.live'],
    network: { mode: 'native', vpnHint: true },
    imageHeaders: { Referer: `${BASE}/` },
    idPattern: '^[a-f0-9]{24}$',
    linkPatterns: ['swag\\.live/(?:post|message)/([a-f0-9]{24})(?:[/?#]|$)'],
    defaultFeed: 'recommend',
    layout: 'shortVideo',
    pagination: 'infinite',
    detailLayout: 'standard',
    browseLayout: 'grid',
    feeds: [{ key: 'recommend', label: '推荐', layout: 'shortVideo', pagination: 'infinite' }],

    async feed(key, req = {}) {
      if (key !== 'recommend') throw Jmlis.error('CONFIG', '未知视频列表');
      const page = Math.max(1, Math.floor(Number(req && req.page) || 1));
      return loadList(this, '/feeds/shorts_curated', page);
    },

    async detail(id) {
      return loadWork(this, id);
    },

    async videos(id) {
      const value = validId(id);
      const { data } = await apiGet(this, `/messages/${value}`);
      if (!data || typeof data !== 'object') {
        throw Jmlis.error('PARSE', '短视频数据无效');
      }
      if (isPaidMessage(data)) {
        throw Jmlis.error('LOGIN_REQUIRED', '视频需要原站解锁');
      }
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const sources = [];
      const seenUrls = new Set();

      const aesAsset = assets.find(
        (x) =>
          x &&
          x.aes === true &&
          /^video\//i.test(String(x['content-type'] || '')) &&
          ID_RE.test(String(x.id || '')) &&
          typeof x.url === 'string' &&
          /\.m3u8$/i.test(x.url),
      );
      if (aesAsset) {
        const clientId = uuidV4();
        const sessionId = uuidV4();
        const keyEncryptionKey = await Jmlis.crypto.sha256(clientId + sessionId);
        const masterUrl = Jmlis.url.resolve(PUBLIC + '/', aesAsset.url);
        const master = await fetchManifestText(this, masterUrl);
        const lines = master.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        if (lines[0] !== '#EXTM3U') throw Jmlis.error('PARSE', '短视频数据无效');

        const variants = [];
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
          const size = lines[i].match(/(?:^|[:,])RESOLUTION=\d+x(\d+)/);
          const next = lines[i + 1] || '';
          if (!next || next.startsWith('#')) continue;
          const resolved = Jmlis.url.resolve(masterUrl, next);
          if (!resolved) continue;
          variants.push({ url: resolved, quality: size ? Number(size[1]) : 0 });
        }
        if (variants.length && variants.length <= 32) {
          const keyCache = {};
          for (const variant of variants) {
            const text = await fetchManifestText(this, variant.url);
            const textLines = text.split(/\r?\n/);
            if (!text.startsWith('#EXTM3U')) continue;
            const output = [];
            const variantKeys = {};
            for (const line of textLines) {
              if (!line.startsWith('#EXT-X-KEY:')) {
                output.push(line);
                continue;
              }
              const match = line.match(
                /^#EXT-X-KEY:METHOD=AES-128,URI="https:\/\/mock\.url\/messages\/<message_id>\/assets\/([a-f0-9]{24})\/key",IV=0x([0-9a-f]{32})$/i,
              );
              if (!match || match[1] !== aesAsset.id) {
                output.push(line);
                continue;
              }
              const keyPath = `/messages/${value}/assets/${aesAsset.id}/key`;
              const keyUrl = API + keyPath;
              if (!keyCache[keyUrl]) {
                const response = await apiGet(this, keyPath, {
                  headers: {
                    'X-Client-ID': clientId,
                    'X-Session-ID': sessionId,
                  },
                });
                const wrapped = response && response.data;
                const nonce = String((wrapped && wrapped.nonce) || '');
                const wrappedKey = String((wrapped && wrapped.wrapped_key) || '');
                if (!/^[a-f0-9]{24}$/i.test(nonce) || !/^[a-f0-9]{64}$/i.test(wrappedKey)) {
                  throw Jmlis.error('PARSE', '短视频数据无效');
                }
                const bytes = aes256GcmDecrypt(wrappedKey, keyEncryptionKey, nonce);
                if (!bytes || bytes.length !== 16) {
                  throw Jmlis.error('PARSE', '短视频数据无效');
                }
                keyCache[keyUrl] = bytesToBase64(bytes);
              }
              variantKeys[keyUrl] = keyCache[keyUrl];
              output.push(`#EXT-X-KEY:METHOD=AES-128,URI="${keyUrl}",IV=0x${match[2]}`);
            }
            if (seenUrls.has(variant.url)) continue;
            seenUrls.add(variant.url);
            const src = {
              url: variant.url,
              quality: variant.quality > 0 ? String(variant.quality) : 'auto',
              label: variant.quality > 0 ? `${variant.quality}P` : 'HLS',
              format: 'hls',
              headers: { Referer: `${BASE}/` },
            };
            if (Object.keys(variantKeys).length) {
              src.hls = { manifest: output.join('\n'), keys: variantKeys };
            }
            sources.push(src);
          }
        }
      }

      // Fallback / non-AES MP4 or HLS assets
      for (const x of assets) {
        if (!x || typeof x.url !== 'string') continue;
        const mime = String(x['content-type'] || '').toLowerCase();
        const isVideo = mime.startsWith('video/') || /\.(?:mp4|mov|m3u8)(?:$|\?)/i.test(x.url);
        if (!isVideo) continue;
        const u = publicHttpsUrl(x.url, PUBLIC);
        if (!u || seenUrls.has(u.href)) continue;
        seenUrls.add(u.href);
        const isHls = /\.m3u8$/i.test(u.pathname) || mime.includes('mpegurl');
        const h = Number(x.height) > 0 ? Math.round(Number(x.height)) : 0;
        sources.push({
          url: u.href,
          quality: h > 0 ? String(h) : (isHls ? 'auto' : '0'),
          label: h > 0 ? `${h}P` : (isHls ? 'HLS' : '原画'),
          format: isHls ? 'hls' : 'mp4',
          headers: { Referer: `${BASE}/` },
        });
      }

      if (!sources.length) throw Jmlis.error('UNSUPPORTED', '视频暂不可用');
      sources.sort((a, b) => {
        const qa = /^\d+$/.test(a.quality) ? Number(a.quality) : 0;
        const qb = /^\d+$/.test(b.quality) ? Number(b.quality) : 0;
        return qb - qa;
      });
      sources[0].preferred = true;
      return sources;
    },
  });
})();
