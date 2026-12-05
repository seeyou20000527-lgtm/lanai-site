import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(process.cwd());
const PUB = path.join(ROOT, 'public');
const DOCS = path.join(ROOT, 'docs');
const REPO = 'seeyou20000527-lgtm/lanai-site';
const BRANCH = 'data';
const CDN = `https://cdn.jsdelivr.net/gh/${REPO}@${BRANCH}/`;

const MAP = [
  ['/music/', 'public/music/'],
  ['/materials/uploads/', 'public/materials/uploads/'],
  ['/assets/img/uploads/', 'public/assets/img/uploads/'],
  ['/uploads/', 'uploads/']
];

function toCdn(u) {
  if (!u || typeof u !== 'string') return u;
  if (/^https?:|^data:|^#/.test(u)) return u;
  for (const [pre, repo] of MAP) {
    if (u.startsWith(pre)) return CDN + repo + u.slice(pre.length);
  }
  return u;
}

function deepRewrite(node) {
  if (Array.isArray(node)) return node.map(deepRewrite);
  if (node && typeof node === 'object') {
    const out = {};
    for (const k of Object.keys(node)) out[k] = deepRewrite(node[k]);
    return out;
  }
  if (typeof node === 'string') return toCdn(node);
  return node;
}

const BASE_PATH = process.env.BASE_PATH || '/lanai-site';

async function rewritePaths(dir) {
  const EXTS = new Set(['.html', '.js', '.css', '.webmanifest', '.json']);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { await rewritePaths(p); continue; }
    if (!EXTS.has(path.extname(e.name))) continue;
    let t = await fs.readFile(p, 'utf8');
    const before = t;
    // "/assets/…   '/assets/…   (/assets/…  → 加前缀
    t = t.replace(/(["'(=])\/(assets|music|uploads|materials)\//g, '$1' + BASE_PATH + '/$2/');
    // 其余根路径资源
    t = t.replace(/(["'(=])\/(manifest\.webmanifest|favicon\.ico|robots\.txt|sitemap\.xml|data\/)/g, '$1' + BASE_PATH + '/$2');
    if (t !== before) await fs.writeFile(p, t);
  }
}

async function main() {
  let site;
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (token) {
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/contents/data/site.json?ref=${BRANCH}&t=${Date.now()}`, {
        headers: { Authorization: 'Bearer ' + token, 'User-Agent': 'build', Accept: 'application/vnd.github+json' }
      });
      const j = await r.json();
      site = JSON.parse(Buffer.from(j.content, 'base64').toString('utf8'));
    } catch (e) { console.warn('remote read failed, using local', e.message); }
  }
  if (!site) site = JSON.parse(await fs.readFile(path.join(ROOT, 'data/site.json'), 'utf8'));

  const rewritten = deepRewrite(site);

  await fs.rm(DOCS, { recursive: true, force: true });
  await fs.cp(PUB, DOCS, { recursive: true });
  await fs.rm(path.join(DOCS, 'admin.html'), { force: true });
  // 媒体走 CDN，静态站不重复存一份
  await fs.rm(path.join(DOCS, 'music'), { recursive: true, force: true });
  await fs.rm(path.join(DOCS, 'materials'), { recursive: true, force: true });
  await fs.rm(path.join(DOCS, 'assets/img/uploads'), { recursive: true, force: true });
  await fs.writeFile(path.join(DOCS, 'site-data.json'), JSON.stringify(rewritten));

  // 注入静态版 shim：/api/site → 本地 json；其它写接口给出友好提示
  let html = await fs.readFile(path.join(DOCS, 'index.html'), 'utf8');
  const shim = `<script>
(function () {
  var real = window.fetch ? window.fetch.bind(window) : null;
  window.__STATIC__ = true;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    if (url.indexOf('/api/site') === 0) {
      return real('site-data.json', { cache: 'no-store' });
    }
    if (url.indexOf('/api/comments') === 0) {
      if (method === 'GET') return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      return Promise.resolve(new Response(JSON.stringify({ error: '静态版暂时不能发评论，去正式站试试～' }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
    }
    if (url.indexOf('/api/') === 0) {
      return Promise.resolve(new Response(JSON.stringify({ error: '静态版只读' }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
    }
    return real(input, init);
  };
})();
</script>`;
  html = html.replace('<script src="/assets/js/app.js', shim + '\n<script src="/assets/js/app.js');
  await fs.writeFile(path.join(DOCS, 'index.html'), html);

  // 404 页
  try { await fs.copyFile(path.join(DOCS, '404.html'), path.join(DOCS, '404.html')); } catch (e) {}
  await fs.writeFile(path.join(DOCS, '.nojekyll'), '');
  // manifest 的 start_url / scope 指向子路径
  try {
    const mp = path.join(DOCS, 'manifest.webmanifest');
    const man = JSON.parse(await fs.readFile(mp, 'utf8'));
    man.start_url = BASE_PATH + '/';
    man.scope = BASE_PATH + '/';
    await fs.writeFile(mp, JSON.stringify(man, null, 2));
  } catch (e) {}
  await rewritePaths(DOCS);
  // 静态站没有后台，把「站务登录」指到正式站
  try {
    const ip = path.join(DOCS, 'index.html');
    let t = await fs.readFile(ip, 'utf8');
    t = t.replace(/href="\/admin"/g, 'href="https://lanai-site.onrender.com/admin" target="_blank" rel="noopener"');
    await fs.writeFile(ip, t);
  } catch (e) {}

  console.log('[static] built docs/ — songs:', (rewritten.songs || []).length,
    'music:', (rewritten.music || []).length,
    'notices:', (rewritten.notices || []).length);
}

main().catch((e) => { console.error(e); process.exit(1); });
