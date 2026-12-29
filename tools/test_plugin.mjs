#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const key = process.argv[2];

if (!key) {
  console.error('Usage: node tools/test_plugin.mjs <pluginKey>');
  process.exit(1);
}

const runtimePath = path.join(__dirname, 'jmlis_runtime.js');
const pluginPath = path.join(repoRoot, 'plugins', key, 'main.js');
if (!fs.existsSync(pluginPath)) {
  console.error(`Plugin not found: ${pluginPath}`);
  process.exit(1);
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&nbsp;/g, ' ');
}

function parseMiniHtml(html) {
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const root = { t: '#root', c: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(String(html || '')))) {
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].t === tag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs = {};
      const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am;
      while ((am = attrRe.exec(m[3] || ''))) {
        attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? '');
      }
      const node = { t: tag, a: attrs, c: [] };
      stack[stack.length - 1].c.push(node);
      if (!m[4] && !VOID.has(tag)) stack.push(node);
    } else if (m[5]) {
      const txt = decodeEntities(m[5]);
      if (txt) stack[stack.length - 1].c.push(txt);
    }
  }
  return root;
}

const memStore = new Map();
const memCookies = new Map();

function createNative() {
  return {
    async request(opts) {
      const headers = { ...(opts.headers || {}) };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeout || 15000);
      try {
        const res = await fetch(opts.url, {
          method: opts.method || 'GET',
          headers,
          body: opts.body ?? undefined,
          redirect: opts.followRedirects === false ? 'manual' : 'follow',
          signal: controller.signal,
        });
        const body = await res.text();
        const outHeaders = {};
        res.headers.forEach((v, k) => { outHeaders[k.toLowerCase()] = v; });
        return { status: res.status, headers: outHeaders, body, url: res.url };
      } finally {
        clearTimeout(timer);
      }
    },
    async html(op, args) {
      if (op === 'parse') return parseMiniHtml(args.html);
      throw new Error(`Unsupported html op: ${op}`);
    },
    async crypto(op, args) {
      if (op === 'md5') return crypto.createHash('md5').update(args.input || '').digest('hex');
      if (op === 'sha256') return crypto.createHash('sha256').update(args.input || '').digest('hex');
      if (op === 'hmacSha256') return crypto.createHmac('sha256', args.key || '').update(args.input || '').digest('hex');
      if (op === 'base64Encode') return Buffer.from(args.input || '', 'utf8').toString('base64');
      if (op === 'base64Decode') return Buffer.from(args.input || '', 'base64').toString('utf8');
      throw new Error(`Unsupported crypto op: ${op}`);
    },
    async cookies(op, args) {
      if (op === 'get') return memCookies.get(args.url) || '';
      if (op === 'set') { memCookies.set(args.url, args.cookie); return true; }
      if (op === 'clear') { memCookies.clear(); return true; }
      return true;
    },
    async store(op, args) {
      if (op === 'get') return memStore.get(args.key);
      if (op === 'set') { memStore.set(args.key, args.value); return true; }
      if (op === 'remove') { memStore.delete(args.key); return true; }
      return true;
    },
    log(level, payload) {
      console.log(`[${level}]`, payload);
    },
  };
}

async function run() {
  const runtimeCode = fs.readFileSync(runtimePath, 'utf8');
  const pluginCode = fs.readFileSync(pluginPath, 'utf8');
  const sandbox = {
    console,
    fetch,
    URL,
    URLSearchParams,
    Jmlis: { __native: createNative() },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(runtimeCode, ctx, { filename: 'jmlis_runtime.js' });
  vm.runInContext(pluginCode, ctx, { filename: `${key}/main.js` });
  const manifest = JSON.parse(vm.runInContext('Jmlis.__inspectManifest()', ctx));

  async function call(method, args = []) {
    const raw = await vm.runInContext(
      `Jmlis.__invoke('cli', ${JSON.stringify(method)}, ${JSON.stringify(JSON.stringify(args))}, '{}')`,
      ctx,
    );
    const env = JSON.parse(raw);
    if (!env.ok) throw new Error(`${env.error.code}: ${env.error.message}`);
    return env.data;
  }

  function resolveConcreteType(detail, item, feed) {
    const raw =
      (detail && (detail.mediaType || detail.mediaKind)) ||
      (item && (item.mediaType || item.mediaKind)) ||
      (feed && (feed.mediaType || feed.mediaKind)) ||
      (manifest.type !== 'mixed'
        ? manifest.type
        : (Array.isArray(manifest.mediaTypes) && manifest.mediaTypes[0]) || 'comic');
    return String(raw || 'comic').trim().toLowerCase();
  }

  async function smokeTestContent(detail, item, feed, labelPrefix = '') {
    const chapId = (detail.chapters && detail.chapters[0]?.id) || detail.singleChapterId || detail.id;
    const chapType = (detail.chapters && detail.chapters[0] && (detail.chapters[0].mediaType || detail.chapters[0].mediaKind)) || '';
    const concreteType = String(chapType || resolveConcreteType(detail, item, feed)).trim().toLowerCase();
    if (concreteType === 'comic' && manifest.capabilities.chapter) {
      const ch = await call('chapter', [detail.id, chapId]);
      console.log(`  [${labelPrefix}chapter:comic] pages=${ch.pages.length}`);
    } else if (concreteType === 'novel' && manifest.capabilities.textChapter) {
      const tc = await call('textChapter', [detail.id, chapId]);
      console.log(`  [${labelPrefix}textChapter:novel] paragraphs=${tc.paragraphs.length}`);
    } else if (concreteType === 'video' && manifest.capabilities.videos) {
      const vs = await call('videos', [detail.id, chapId]);
      console.log(`  [${labelPrefix}videos:video] sources=${vs.length}`);
    } else {
      console.log(`  [${labelPrefix}content:${concreteType}] skipped (capability unavailable)`);
    }
    return concreteType;
  }

  console.log(`Testing plugin: ${manifest.name} (${manifest.key}@${manifest.version}, ${manifest.type})`);
  if (manifest.capabilities.feed) {
    try { await call('init'); } catch (_) {}
    const defaultFeedObj = Array.isArray(manifest.feeds)
      ? manifest.feeds.find((f) => f.key === manifest.defaultFeed)
      : null;
    const p1 = await call('feed', [manifest.defaultFeed, { page: 1, options: {} }]);
    console.log(`  [feed p1] items=${p1.items.length}, hasNext=${p1.hasNext}`);
    if (p1.items.length === 0) throw new Error('defaultFeed returned 0 items');
    const first = p1.items[0];
    if (p1.hasNext) {
      const p2 = await call('feed', [manifest.defaultFeed, { page: 2, cursor: p1.cursor, options: {} }]);
      console.log(`  [feed p2] items=${p2.items.length}`);
    }
    if (manifest.capabilities.search) {
      const sr = await call('search', [{ keyword: first.title.slice(0, 2), page: 1, filters: {} }]);
      console.log(`  [search] items=${sr.items.length}`);
    }
    const testedTypes = new Set();
    if (manifest.capabilities.detail) {
      const detail = await call('detail', [first.id]);
      console.log(`  [detail] title="${detail.title}", chapters=${detail.chapters ? detail.chapters.length : 1}`);
      testedTypes.add(await smokeTestContent(detail, first, defaultFeedObj));

      if (manifest.type === 'mixed' && Array.isArray(manifest.feeds)) {
        for (const f of manifest.feeds) {
          if (!f || !f.mediaType || testedTypes.has(f.mediaType) || f.key === manifest.defaultFeed) continue;
          const fp = await call('feed', [f.key, { page: 1, options: {} }]);
          console.log(`  [feed:${f.key}] items=${fp.items.length}`);
          if (fp.items.length > 0) {
            const fd = await call('detail', [fp.items[0].id]);
            testedTypes.add(await smokeTestContent(fd, fp.items[0], f, `${f.key}/`));
          }
        }
      }
    }
  }
  console.log('ALL CHECKS PASSED');
}

run().catch((err) => {
  console.error('TEST FAILED:', err.message);
  process.exit(1);
});
