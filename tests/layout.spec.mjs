import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist');
const VIEWPORTS = [
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'mobile-430', width: 430, height: 932 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'tablet-1024', width: 1024, height: 768 },
  { name: 'desktop-1280', width: 1280, height: 800 },
  { name: 'desktop-1440', width: 1440, height: 900 },
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const filePath = path.resolve(DIST_DIR, relPath);

    if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function verifyViewport(browser, baseUrl, vp) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await context.newPage();
  const errors = [];
  const failedResponses = [];

  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    const docChecks = await page.evaluate(() => {
      const html = document.documentElement;
      const robots = document.querySelector('meta[name="robots"]')?.getAttribute('content') || '';
      const iconHref = document.querySelector('link[rel="icon"]')?.getAttribute('href') || '';
      const appleIconHref = document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') || '';
      const scripts = document.querySelectorAll('script').length;
      const stylesheets = document.querySelectorAll('link[rel="stylesheet"]').length;
      return {
        lang: html.lang,
        robots,
        iconHref,
        appleIconHref,
        scripts,
        stylesheets,
        scrollWidth: html.scrollWidth,
        innerWidth: window.innerWidth,
        scrollHeight: html.scrollHeight,
        innerHeight: window.innerHeight,
      };
    });

    assert.equal(errors.length, 0, `${vp.name}: unexpected runtime errors: ${errors.join('; ')}`);
    assert.equal(failedResponses.length, 0, `${vp.name}: failed HTTP responses: ${failedResponses.join('; ')}`);
    assert.equal(docChecks.lang, 'es', `${vp.name}: expected lang="es"`);
    assert.equal(docChecks.robots, 'noindex, nofollow', `${vp.name}: expected noindex, nofollow`);
    assert.equal(docChecks.iconHref, '/MYTEC-sinfon-M.png', `${vp.name}: expected icon link /MYTEC-sinfon-M.png`);
    assert.equal(
      docChecks.appleIconHref,
      '/MYTEC-sinfon-M.png',
      `${vp.name}: expected apple-touch-icon link /MYTEC-sinfon-M.png`,
    );
    assert.equal(docChecks.scripts, 0, `${vp.name}: expected 0 script tags`);
    assert.equal(docChecks.stylesheets, 0, `${vp.name}: expected 0 external stylesheets`);
    assert.ok(
      docChecks.scrollWidth <= docChecks.innerWidth,
      `${vp.name}: horizontal overflow detected (scrollWidth=${docChecks.scrollWidth} > innerWidth=${docChecks.innerWidth})`,
    );

    const targets = [
      { label: 'card', selector: '.card' },
      { label: 'logo', selector: 'img[alt="MYTEC - Tecnología sin preocupaciones"]' },
      { label: 'h1', selector: 'h1' },
      { label: 'notice', selector: '.notice' },
      { label: 'cta', selector: 'a.cta[href^="mailto:info@myteclabs.com"]' },
    ];

    let ctaHeight = 0;

    for (const target of targets) {
      const locator = page.locator(target.selector);
      await locator.waitFor({ state: 'visible' });
      const box = await locator.boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0, `${vp.name}: ${target.label} has empty bounding box`);
      assert.ok(box.x >= 0, `${vp.name}: ${target.label} clipped on left (x=${box.x})`);
      assert.ok(
        box.x + box.width <= vp.width + 0.5,
        `${vp.name}: ${target.label} overflows right edge (${box.x + box.width} > ${vp.width})`,
      );
      assert.ok(box.y >= 0, `${vp.name}: ${target.label} clipped at top (y=${box.y})`);

      const overflowCheck = await locator.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      assert.ok(
        overflowCheck.scrollWidth <= overflowCheck.clientWidth + 1,
        `${vp.name}: ${target.label} internal horizontal overflow (${overflowCheck.scrollWidth} > ${overflowCheck.clientWidth})`,
      );

      if (target.label === 'logo') {
        const imgState = await locator.evaluate((img) => ({
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
        }));
        assert.ok(imgState.complete && imgState.naturalWidth > 0 && imgState.naturalHeight > 0, `${vp.name}: logo image failed to load`);
        const renderedRatio = box.width / box.height;
        const naturalRatio = imgState.naturalWidth / imgState.naturalHeight;
        assert.ok(
          Math.abs(renderedRatio - naturalRatio) < 0.05,
          `${vp.name}: logo aspect ratio distorted (rendered=${renderedRatio.toFixed(3)}, natural=${naturalRatio.toFixed(3)})`,
        );
      }

      if (target.label === 'cta') {
        ctaHeight = box.height;
        assert.ok(ctaHeight >= 44, `${vp.name}: CTA height ${ctaHeight}px is below 44px`);
      }
    }

    console.log(
      `PASS ${vp.name} (${vp.width}x${vp.height}): scrollWidth=${docChecks.scrollWidth}/${docChecks.innerWidth}, ctaHeight=${ctaHeight.toFixed(1)}px`,
    );
  } finally {
    await context.close();
  }
}

async function main() {
  assert.ok(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'dist/index.html does not exist. Run pnpm run build first.');
  assert.ok(fs.existsSync(path.join(DIST_DIR, '_headers')), 'dist/_headers does not exist. Run pnpm run build first.');
  assert.ok(fs.existsSync(path.join(DIST_DIR, 'MYTEC-sinfon-M.png')), 'dist/MYTEC-sinfon-M.png does not exist. Run pnpm run build first.');

  const { server, url } = await startStaticServer();
  const browser = await chromium.launch({ headless: true });

  try {
    const faviconRes = await fetch(`${url}/MYTEC-sinfon-M.png`);
    assert.equal(faviconRes.status, 200, 'Favicon /MYTEC-sinfon-M.png returned non-200 status');
    assert.equal(faviconRes.headers.get('content-type'), 'image/png', 'Favicon /MYTEC-sinfon-M.png did not serve as image/png');

    for (const vp of VIEWPORTS) {
      await verifyViewport(browser, url, vp);
    }
    console.log(`All ${VIEWPORTS.length} viewports passed.`);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
