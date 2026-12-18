'use strict';
// HTML templates: the archive that is written, what is read back, and what is refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { zip, unzip } = require('../lib/zip');
const { exportTemplate, importTemplate, loadTemplate, mapUrls } = require('../lib/template');
const { createApp } = require('../lib/server');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAIAAAADnC86AAAAJklEQVR42u3NMQEAAAgDoGn/zjOGDxRgk7zYLBaLxWKxWCwWi8XfOk5jAU8HMn8PAAAAAElFTkSuQmCC', 'base64');
const WEB = { allowedLocations: ['http://', 'https://'], baseUrl: '' };

/** A web server with an image, a style sheet that refers to it, and a redirect to a local file. */
function site() {
  const server = http.createServer((req, res) => {
    if (req.url === '/img/red.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG);
    } else if (req.url === '/css/site.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' }).end('h1 { background: url(../img/red.png) }\np { color: green }');
    } else if (req.url === '/away') {
      res.writeHead(302, { Location: 'file:///etc/passwd' }).end();
    } else {
      res.writeHead(404).end();
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ url: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(r => server.close(r)) })));
}

test('zip: what is written is read back; archives that are not safe are refused', () => {
  const files = [{ name: 'index.html', data: Buffer.from('<p>x</p>'.repeat(500)) }, { name: 'assets/a b.png', data: PNG }, { name: 'empty.txt', data: Buffer.alloc(0) }];
  const back = unzip(zip(files));
  assert.deepEqual(back.map(f => f.name), files.map(f => f.name));
  assert.ok(back.every((f, i) => f.data.equals(files[i].data)));
  assert.throws(() => unzip(zip([{ name: '../outside.txt', data: Buffer.from('x') }])), /leaves the archive/);
  assert.throws(() => unzip(Buffer.from('PK not an archive at all')), /Not a readable ZIP/);
  assert.throws(() => unzip(zip(files), { maxBytes: 1000 }), /too large/);
  assert.throws(() => unzip(zip(files), { maxEntries: 2 }), /too many/);
});

test('the references of a document are found where they stand', () => {
  const seen = [];
  const out = mapUrls('<img alt="a" src="a.png"><link rel="stylesheet" href=s.css><link rel="icon" href="i.ico"><a href="page.html">x</a>'
    + '<p style="background: url(b.png) no-repeat">x</p><style>div { background: url("c.png") }</style><td background=\'d.png\'>',
    (url, kind) => { seen.push(kind + ':' + url); return 'X/' + url; });
  assert.deepEqual(seen.sort(), ['css:s.css', 'file:a.png', 'file:b.png', 'file:c.png', 'file:d.png']);
  assert.match(out, /<img alt="a" src="X\/a.png"><link rel="stylesheet" href="X\/s.css"><link rel="icon" href="i.ico"><a href="page.html">/);
  assert.match(out, /url\('X\/b.png'\) no-repeat/);
});

test('export: the document, its images and style sheets, and the options; import brings them back', async t => {
  const web = await site();
  t.after(() => web.close());
  const data = 'data:image/png;base64,' + PNG.toString('base64');
  const html = '<link rel="stylesheet" href="' + web.url + '/css/site.css"><h1>Title</h1><p><img src="' + web.url + '/img/red.png" alt="web">'
    + '<img src="' + data + '" alt="inline"></p><pd4ml-page-break></pd4ml-page-break><p><img src="' + web.url + '/missing.png"><a href="https://example.com/">link</a></p>';
  const r = await exportTemplate({ html, css: 'body { font-size: 15px }', options: { title: 'Report', pageSize: 'A5' } }, WEB);
  assert.deepEqual(r.files, ['index.html', 'assets/editor.css', 'assets/image.png', 'assets/red.png', 'assets/site.css', 'pd4ml-options.json']);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /HTTP 404.*missing\.png/);

  const files = new Map(unzip(r.data).map(f => [f.name, f.data]));
  const index = files.get('index.html').toString();
  assert.match(index, /<title>Report<\/title>\n<link rel="stylesheet" href="assets\/editor.css" data-pd4ml-editor>/);
  assert.match(index, /<link rel="stylesheet" href="assets\/site.css"><h1>Title<\/h1><p><img src="assets\/red.png" alt="web"><img src="assets\/image.png" alt="inline">/);
  assert.ok(index.includes('<img src="' + web.url + '/missing.png">'), 'what cannot be read stays a link');
  assert.ok(index.includes('<a href="https://example.com/">'), 'links to pages are not resources');
  assert.ok(files.get('assets/red.png').equals(PNG));
  assert.equal(files.get('assets/site.css').toString(), "h1 { background: url('red.png') }\np { color: green }");
  assert.equal(JSON.parse(files.get('pd4ml-options.json')).pageSize, 'A5');

  const back = importTemplate(r.data, WEB);
  assert.equal(back.options.pageSize, 'A5');
  assert.equal(back.title, 'Report');
  assert.doesNotMatch(back.html, /editor\.css|<html|<body/);
  assert.match(back.html, /^<style>\nh1 \{ background: url\('data:image\/png;base64,[^']+'\) \}\np \{ color: green \}\n<\/style><h1>Title<\/h1>/);
  assert.ok(back.html.includes('<img src="' + data + '" alt="web"><img src="' + data + '" alt="inline">'));
  assert.ok(back.html.includes('<pd4ml-page-break></pd4ml-page-break>'));
});

test('export reads only what the server may read', async t => {
  const web = await site();
  t.after(() => web.close());
  const html = '<img src="file:///C:/Windows/win.ini"><img src="' + web.url + '/away"><img src="' + web.url + '/img/red.png">';
  const closed = await exportTemplate({ html, options: {} }, { allowedLocations: ['https://only.example/'], baseUrl: '' });
  assert.deepEqual(closed.files, ['index.html', 'pd4ml-options.json']);
  assert.equal(closed.warnings.length, 3);
  const open = await exportTemplate({ html, options: {} }, WEB);
  assert.deepEqual(open.files, ['index.html', 'assets/red.png', 'pd4ml-options.json']);
  assert.equal(open.warnings.filter(w => /not an allowed location/.test(w)).length, 2, 'the local file, and the redirect to one');
});

test('import: an HTML file, a foreign archive, and what is not a template', () => {
  assert.deepEqual(importTemplate(Buffer.from('\uFEFF<html><head><title>T</title><style>p{color:red}</style></head><body class="x"><p>hi</p></body></html>'), WEB),
    { html: '<style>p{color:red}</style>\n<p>hi</p>', options: null, title: 'T', warnings: [] });
  assert.equal(importTemplate(Buffer.from('<p>just a fragment</p>'), WEB).html, '<p>just a fragment</p>');
  const foreign = zip([
    { name: 'site/page.html', data: Buffer.from('<html><head><link rel="stylesheet" href="css/a.css"></head><body><img src="img/r%20ed.png"><img src="https://example.com/x.png"><img src="../../etc/passwd"></body></html>') },
    { name: 'site/css/a.css', data: Buffer.from('p { background: url(../img/r%20ed.png) }') },
    { name: 'site/img/r ed.png', data: PNG },
    { name: 'site/pd4ml-options.json', data: Buffer.from('{ not json') },
  ]);
  const r = importTemplate(foreign, WEB);
  assert.equal(r.options, null);
  assert.equal(r.warnings.length, 1);
  assert.match(r.html, /^<style>\np \{ background: url\('data:image\/png;base64,/);
  assert.match(r.html, /<img src="data:image\/png;base64,[^"]+"><img src="https:\/\/example.com\/x.png"><img src="..\/..\/etc\/passwd">$/);
  assert.throws(() => importTemplate(Buffer.from([1, 2, 0, 3]), WEB), /Not an HTML template/);
  assert.throws(() => importTemplate(zip([{ name: 'a.txt', data: Buffer.from('x') }]), WEB), /no HTML file/);
});

test('the template endpoints', async t => {
  const app = createApp();
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await app.locals.converter.close(); await new Promise(r => server.close(r)); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const saved = await fetch(url + '/api/template/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ html: '<p>x</p><img src="' + url + '/favicon.svg">', css: 'body { color: #222 }', options: { title: 'My doc' } }) });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('content-type'), 'application/zip');
  assert.equal(saved.headers.get('content-disposition'), 'attachment; filename="My-doc-template.zip"');
  const archive = Buffer.from(await saved.arrayBuffer());
  assert.deepEqual(unzip(archive).map(f => f.name), ['index.html', 'assets/editor.css', 'assets/favicon.svg', 'pd4ml-options.json']);
  const opened = await fetch(url + '/api/template/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: archive });
  assert.equal(opened.status, 200);
  const template = await opened.json();
  assert.match(template.html, /^<p>x<\/p><img src="data:image\/svg\+xml;base64,/);
  assert.equal(template.options.title, 'My doc');
  assert.equal((await fetch(url + '/api/template/import', { method: 'POST', body: Buffer.from([0, 1, 2]) })).status, 400);
  assert.equal((await fetch(url + '/api/template/import', { method: 'POST' })).status, 400);
  assert.equal((await fetch(url + '/api/template/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
});

test('templates of the server\'s folder: by a path inside it, and nothing outside it', async t => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'pd4ml-jodit-test-'));
  const dir = path.join(outer, 'templates');
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'report', 'img'), { recursive: true });
  fs.writeFileSync(path.join(outer, 'secret.html'), '<p>secret</p>');
  fs.writeFileSync(path.join(dir, 'plain.html'), '<html><head><title>Plain</title></head><body><p>plain one</p></body></html>');
  fs.writeFileSync(path.join(dir, 'report', 'index.html'), '<html><head><link rel="stylesheet" href="look.css"></head><body><p class="a">report</p><img src="img/dot.png"></body></html>');
  fs.writeFileSync(path.join(dir, 'report', 'other.html'), '<p>another page of the folder</p>');
  fs.writeFileSync(path.join(dir, 'report', 'look.css'), '.a { color: red }');
  fs.writeFileSync(path.join(dir, 'report', 'img', 'dot.png'), PNG);
  fs.writeFileSync(path.join(dir, 'packed.zip'), zip([{ name: 'index.html', data: Buffer.from('<p>packed</p>') }, { name: 'pd4ml-options.json', data: Buffer.from('{"options":{"pageSize":"A5"}}') }]));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  const config = Object.assign({ templateDir: dir }, WEB);

  const plain = loadTemplate('plain.html', config);
  assert.equal(plain.html.trim(), '<p>plain one</p>');
  assert.equal(plain.title, 'Plain');
  assert.equal(plain.name, 'plain.html');

  for (const asked of ['report', 'report/', 'report/index.html', 'report\\index.html']) {
    const r = loadTemplate(asked, config);
    assert.match(r.html, /<style>\s*\.a \{ color: red \}/, asked);
    assert.match(r.html, /<img src="data:image\/png;base64,/, asked);
    assert.doesNotMatch(r.html, /another page/);
  }
  assert.match(loadTemplate('report/other.html', config).html, /another page of the folder/);
  assert.match(loadTemplate('packed.zip', config).html, /packed/);

  for (const asked of ['', '../secret.html', 'report/../../secret.html', '/etc/passwd', 'C:/Windows/win.ini', path.join(outer, 'secret.html'), './plain.html', 'report/./index.html']) {
    assert.throws(() => loadTemplate(asked, config), e => e.status === 400, 'refused: ' + asked);
  }
  assert.throws(() => loadTemplate('missing.html', config), e => e.status === 404);
  assert.throws(() => loadTemplate('notes.txt', config), e => e.status === 400);
  assert.throws(() => loadTemplate('plain.html', Object.assign({}, config, { templateDir: path.join(outer, 'none') })), e => e.status === 404);

  const app = createApp({ templateDir: dir });
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await app.locals.converter.close(); await new Promise(r => server.close(r)); });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/template/load?path=';
  const ok = await fetch(url + encodeURIComponent('report'));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).name, 'index.html');
  assert.equal((await fetch(url + encodeURIComponent('../secret.html'))).status, 400);
  assert.equal((await fetch(url + 'missing.html')).status, 404);
  assert.equal((await fetch(url.replace('?path=', ''))).status, 400);
});
