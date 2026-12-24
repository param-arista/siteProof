/**
 * Local test site for SiteProof (http://127.0.0.1:4320). Serves files from
 * fixtures/site/ — each agent adds pages there with its own prefix (seo-*,
 * a11y-*, forms-*, …) holding deliberate problems for its checks.
 *
 * Special routes:
 *   /staging/*            HTTP basic auth (user "qa", password "letmein")
 *   /shop/*               fake Shopify password page until the "shop_digest" cookie is set
 *   /redirect-chain       301 → 302 → /
 *   /server-error         500
 * Run scans against it with SITEPROOF_ALLOW_PRIVATE=1.
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./site', import.meta.url));
const port = Number(process.env.FIXTURE_PORT ?? 4320);
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const path = decodeURIComponent(url.pathname);

  if (path.startsWith('/staging')) {
    const ok = req.headers.authorization === 'Basic ' + Buffer.from('qa:letmein').toString('base64');
    if (!ok) { res.writeHead(401, { 'www-authenticate': 'Basic realm="Staging"' }); return res.end('Authentication required'); }
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<!doctype html><html lang="en"><head><title>Staging home</title></head><body><h1>Staging</h1></body></html>');
  }
  if (path.startsWith('/shop')) {
    const unlocked = /shop_digest=ok/.test(req.headers.cookie ?? '');
    if (path === '/shop/password' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const good = new URLSearchParams(body).get('password') === 'opensesame';
        res.writeHead(302, good ? { location: '/shop/', 'set-cookie': 'shop_digest=ok; Path=/' } : { location: '/shop/password' });
        res.end();
      });
      return;
    }
    if (!unlocked && path !== '/shop/password') { res.writeHead(302, { location: '/shop/password' }); return res.end(); }
    if (path === '/shop/password') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><html lang="en"><head><title>Opening soon</title><link rel="stylesheet" href="https://cdn.shopify.com/s/files/x.css"></head>
<body class="template-password"><form method="post" action="/shop/password"><input type="hidden" name="form_type" value="storefront_password">
<label for="p">Password</label><input id="p" type="password" name="password"><button>Enter</button></form><script>window.Shopify={shop:"fixture.myshopify.com"}</script></body></html>`);
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<!doctype html><html lang="en"><head><title>Fixture store</title></head><body><h1>Store home</h1><script>window.Shopify={shop:"fixture.myshopify.com"}</script></body></html>');
  }
  if (path === '/redirect-chain') { res.writeHead(301, { location: '/redirect-chain-2' }); return res.end(); }
  if (path === '/redirect-chain-2') { res.writeHead(302, { location: '/' }); return res.end(); }
  if (path === '/server-error') { res.writeHead(500); return res.end('Internal error'); }

  let file = normalize(join(root, path));
  if (!file.startsWith(root)) { res.writeHead(400); return res.end(); }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file) && existsSync(file + '.html')) file += '.html';
  if (!existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/html' });
    return res.end('<!doctype html><html lang="en"><head><title>Not found</title></head><body><h1>Page not found</h1></body></html>');
  }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(port, '127.0.0.1', () => console.log(`Fixture site on http://127.0.0.1:${port}`));
