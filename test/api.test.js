'use strict';
// The conversion endpoints, over HTTP, with the PD4ML build the module finds.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { createApp } = require('../lib/server');
const { normalizeOptions, wrapDocument, fontFamilies, DEFAULTS } = require('../lib/convert');

const HTML = '<h1>Report</h1><p>First page</p><pd4ml-page-break></pd4ml-page-break><h2>Details</h2><p>Second page</p>';

function start(overrides) {
  const app = createApp(overrides);
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => resolve({
      app,
      url: 'http://127.0.0.1:' + server.address().port,
      close: async () => { await app.locals.converter.close(); await new Promise(r => server.close(r)); },
    }));
  });
}

function post(base, route, body) {
  return fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

test('options: unknown keys and values fall back to the defaults', () => {
  const o = normalizeOptions({ pageSize: 'a5', landscape: true, margins: { left: 500, top: 'x' }, htmlWidth: 1e9, pdfSpec: 'pdf/a-2b', evil: 1, title: 5 });
  assert.equal(o.pageSize, 'A5');
  assert.equal(o.landscape, true);
  assert.deepEqual(o.margins, { left: 100, top: 15, right: 15, bottom: 15 });
  assert.equal(o.htmlWidth, 5000);
  assert.equal(o.pdfSpec, 'pdf/a-2b');
  assert.equal(o.title, '');
  assert.equal('evil' in o, false);
  assert.equal(normalizeOptions({ pageSize: 'nope', pdfSpec: 'x' }).pageSize, DEFAULTS.pageSize);
  assert.equal(normalizeOptions({ pdfSpec: 'constructor' }).pdfSpec, '');
  assert.equal(normalizeOptions({ htmlWidth: 0 }).htmlWidth, 0);
  // -1: a header or footer as high as its content
  assert.equal(normalizeOptions({ headerHeight: -1 }).headerHeight, -1);
  assert.equal(normalizeOptions({ footerHeight: -50 }).footerHeight, -1);
  assert.deepEqual(normalizeOptions(null), normalizeOptions({}));
});

test('a fragment is wrapped into a document, a document is left alone', () => {
  assert.match(wrapDocument('<p>x</p>', 'A <b> & c'), /^<!DOCTYPE html>[\s\S]*<title>A &lt;b&gt; &amp; c<\/title>[\s\S]*<p>x<\/p>/);
  assert.equal(wrapDocument('<html><body>x</body></html>', 't'), '<html><body>x</body></html>');
  assert.match(wrapDocument('<p>x</p>', 't', 'body { font-size: 14px }'), /<\/title><style>body \{ font-size: 14px \}<\/style><\/head>/);
  assert.doesNotMatch(wrapDocument('<p>x</p>', 't', 'a{}</style><script>x</script>'), /<script>/);
  assert.equal(wrapDocument('<html><head><style>p{}</style></head><body>x</body></html>', 't', 'body{}'), '<html><head><style>body{}</style><style>p{}</style></head><body>x</body></html>');
});

test('conversion endpoints', async t => {
  const s = await start();
  t.after(() => s.close());
  const info = await (await fetch(s.url + '/api/info')).json();
  assert.match(info.pd4ml, /^\d+\.\d+/);
  const v42 = !/^4\.[01]\./.test(info.pd4ml) && !/^[123]\./.test(info.pd4ml);

  await t.test('PDF: two pages, with a file name from the title', async () => {
    const r = await post(s.url, '/api/convert', { html: HTML, format: 'pdf', options: { title: 'My report / 2026' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename="My-report-2026.pdf"');
    assert.equal(r.headers.get('x-pd4ml-pages'), '2');
    const data = Buffer.from(await r.arrayBuffer());
    assert.equal(data.subarray(0, 5).toString('latin1'), '%PDF-');
  });

  await t.test('page setup reaches PD4ML: A5 landscape', async () => {
    const r = await post(s.url, '/api/convert', { html: '<p>x</p>', format: 'png', options: { pageSize: 'A5', landscape: true } });
    assert.equal(r.status, 200);
    const png = Buffer.from(await r.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    assert.ok(width > height, 'landscape: ' + width + 'x' + height);
  });

  await t.test('DOCX and RTF', async () => {
    const docx = await post(s.url, '/api/convert', { html: HTML, format: 'docx' });
    assert.equal(docx.status, 200);
    assert.equal(Buffer.from(await docx.arrayBuffer()).subarray(0, 2).toString('latin1'), 'PK');
    const rtf = await post(s.url, '/api/convert', { html: HTML, format: 'rtf' });
    assert.equal(rtf.status, 200);
    assert.equal(Buffer.from(await rtf.arrayBuffer()).subarray(0, 5).toString('latin1'), '{\\rtf');
  });

  await t.test('Markdown, with page markers', { skip: v42 ? false : 'needs PD4ML 4.2 or newer' }, async () => {
    const r = await post(s.url, '/api/convert', { html: HTML, format: 'md', options: { pageMarkers: true } });
    assert.equal(r.status, 200);
    const md = await r.text();
    assert.match(md, /<!-- page 2 -->/);
    assert.match(md, /# Report/);
  });

  await t.test('preview: a PNG per page', async () => {
    const r = await post(s.url, '/api/preview', { html: HTML });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.total, 2);
    assert.equal(j.pages.length, 2);
    assert.match(j.pages[0], /^data:image\/png;base64,iVBOR/);
  });

  await t.test('bad requests are refused', async () => {
    assert.equal((await post(s.url, '/api/convert', { html: HTML, format: 'exe' })).status, 400);
    assert.equal((await post(s.url, '/api/convert', { format: 'pdf' })).status, 400);
    assert.equal((await post(s.url, '/api/preview', { html: 5 })).status, 400);
    const r = await post(s.url, '/api/convert', { html: '<p>x</p>', format: 'png', options: { page: 9 } });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /no page 9/);
  });

  await t.test('the editor page and the plugin are served', async () => {
    for (const p of ['/', '/pd4ml-jodit-plugin.js', '/pd4ml-jodit-plugin.css', '/vendor/jodit/jodit.min.js', '/vendor/jodit/jodit.min.css']) {
      assert.equal((await fetch(s.url + p)).status, 200, p);
    }
  });
});

test('a document does not load local files unless the server allows them', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd4ml-jodit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // a 40x40 red PNG
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAIAAAADnC86AAAAJklEQVR42u3NMQEAAAgDoGn/zjOGDxRgk7zYLBaLxWKxWCwWi8XfOk5jAU8HMn8PAAAAAElFTkSuQmCC', 'base64');
  const file = path.join(dir, 'red.png');
  fs.writeFileSync(file, png);
  const withImage = '<p>x</p><img src="' + pathToFileURL(file).href + '" width="200" height="200">';
  const missing = '<p>x</p><img src="' + pathToFileURL(path.join(dir, 'none.png')).href + '" width="200" height="200">';
  const render = async (s, html) => Buffer.from(await (await post(s.url, '/api/convert', { html, format: 'png' })).arrayBuffer());

  const closed = await start();
  t.after(() => closed.close());
  const a = await render(closed, withImage);
  const b = await render(closed, missing);
  assert.ok(a.equals(b), 'the local image must not be loaded by default');

  const open = await start({ allowedLocations: ['http://', 'https://', dir] });
  t.after(() => open.close());
  const c = await render(open, withImage);
  assert.ok(!c.equals(a), 'the image is loaded when its folder is allowed');
});

test('a conversion over the time limit is stopped, the next one works', async t => {
  const s = await start({ timeoutSeconds: 0.02 });
  t.after(() => s.close());
  const r = await post(s.url, '/api/convert', { html: HTML, format: 'pdf' });   // starting Java alone takes longer
  assert.equal(r.status, 504);
  assert.match((await r.json()).error, /was stopped/);
  s.app.locals.config.timeoutSeconds = 120;
  assert.equal((await post(s.url, '/api/convert', { html: HTML, format: 'pdf' })).status, 200);
});

test('the fonts of the machine are used and embedded, unless switched off', async t => {
  const html = '<p style="font-family: Arial, Helvetica, DejaVu Sans, sans-serif">Sans text</p><p>Serif text</p>';
  const size = async overrides => {
    const s = await start(overrides);
    try {
      const r = await post(s.url, '/api/convert', { html, format: 'pdf' });
      assert.equal(r.status, 200);
      return Buffer.from(await r.arrayBuffer()).length;
    } finally {
      await s.close();
    }
  };
  const builtIn = await size({ systemFonts: false });
  const embedded = await size({ systemFonts: true });
  // a font program is some kilobytes even as a subset; the built-in fonts are only named
  assert.ok(embedded > builtIn + 5000, 'with system fonts ' + embedded + ' bytes, without ' + builtIn);
});

test('the style sheet sent with a document sets its default font', async t => {
  const s = await start();
  t.after(() => s.close());
  const png = async css => Buffer.from(await (await post(s.url, '/api/convert', { html: '<p>Some text to measure</p>', css, format: 'png' })).arrayBuffer());
  const plain = await png(undefined);
  const large = await png('body { font-family: sans-serif; font-size: 40px }');
  assert.equal(large.subarray(1, 4).toString('latin1'), 'PNG');
  assert.ok(!plain.equals(large), 'the page differs with the style');
});

test('font families out of the face names of a font index', () => {
  assert.deepEqual(
    fontFamilies(['Arial Bold Italic', 'Arial', 'Arial Bold', 'Arial Black', 'Arial Rounded MT Bold', 'arial italic', 'Segoe UI Light', 'Segoe UI']),
    ['Arial', 'Arial Black', 'Arial Rounded MT Bold', 'Segoe UI', 'Segoe UI Light']);
});
