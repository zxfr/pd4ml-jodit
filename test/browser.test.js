'use strict';
// The plugin in a real browser: toolbar entries, tag shortcuts, options, convert and preview.
// Needs Chrome or Edge (CHROME_PATH, or a usual install place); skipped without one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createApp } = require('../lib/server');

const browserPath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => p && fs.existsSync(p));

let puppeteer = null;
try {
  puppeteer = require('puppeteer-core');
} catch (e) {
  // a production install has no dev dependencies
}

const pause = ms => new Promise(r => setTimeout(r, ms));

test('the plugin in a browser', { skip: !browserPath ? 'no Chrome or Edge found' : !puppeteer ? 'puppeteer-core is not installed' : false }, async t => {
  const app = createApp();
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const browser = await puppeteer.launch({ executablePath: browserPath, headless: true, args: ['--no-first-run'] });
  t.after(async () => {
    await browser.close();
    await app.locals.converter.close();
    await new Promise(r => server.close(r));
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 1000 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://127.0.0.1:' + server.address().port + '/', { waitUntil: 'networkidle0' });

  const button = label => page.evaluateHandle(
    l => [...document.querySelectorAll('.jodit-toolbar-button')].find(b => (b.getAttribute('aria-label') || '').startsWith(l)), label);
  const pick = async (handle, text) => {
    const trigger = await handle.$('.jodit-toolbar-button__trigger') || await handle.$('.jodit-toolbar-button__button');
    await trigger.click();
    await pause(250);
    const item = await page.evaluateHandle(
      x => [...document.querySelectorAll('.jodit-popup .pd4ml-list-item')].find(e => e.textContent.startsWith(x)), text);
    assert.ok(item.asElement(), 'list item ' + text);
    await item.click();
  };

  await t.test('the toolbar entries are there, after the print button', async () => {
    const order = await page.evaluate(() => [...document.querySelectorAll('.jodit-toolbar-button')].map(b => b.getAttribute('aria-label') || ''));
    const print = order.findIndex(l => /^print/i.test(l));
    assert.ok(print >= 0, 'a print button: ' + order.join(', '));
    assert.deepEqual(order.slice(print + 1, print + 6).map(l => l.replace(/ with PD4ML.*| \(PD4ML\)|:.*/g, '')),
      ['Insert a PD4ML tag', 'PD4ML output options', 'Open a saved HTML template (.zip or .html)', 'Convert to PDF', 'Preview the pages']);
  });

  await t.test('the editor keeps the PD4ML tags; its own attributes stay out of the export', async () => {
    const r = await page.evaluate(() => ({ value: editor.value, html: editor.pd4ml.html() }));
    for (const tag of ['pd4ml-page-footer height="30"', 'pd4ml-toc', 'pd4ml-footnote', 'pd4ml-page-break']) {
      assert.ok(r.html.includes('<' + tag + '>'), tag);
    }
    assert.match(r.value, /<pd4ml-toc contenteditable="false">/);
    assert.doesNotMatch(r.html, /contenteditable/);
  });

  await t.test('the default font of the editing area goes with the document', async () => {
    const r = await page.evaluate(() => ({ css: editor.pd4ml.css(), family: getComputedStyle(editor.editor).fontFamily, size: getComputedStyle(editor.editor).fontSize }));
    assert.match(r.css, /^body \{ font-family: /);
    assert.ok(r.css.includes('; font-size: ' + r.size + ';'), r.css);
    assert.doesNotMatch(r.css, /system-ui/);
    if (/system-ui/.test(r.family)) {
      assert.match(r.css, /"Segoe UI", .*sans-serif/);
    }
  });

  await t.test('the spacing and the table look of the editing area go with the document, which stays untouched', async () => {
    const r = await page.evaluate(() => {
      const before = editor.value;
      const css = editor.pd4ml.css();
      const p = getComputedStyle(editor.editor.querySelector('p'));
      const td = getComputedStyle(editor.editor.querySelector('td'));
      return { css, same: before === editor.value, probes: document.querySelectorAll('[aria-hidden=true].jodit-wysiwyg').length,
        margin: p.marginBottom, padding: td.paddingLeft, collapse: getComputedStyle(editor.editor.querySelector('table')).borderCollapse };
    });
    assert.ok(r.same, 'the document is not changed by reading the styles');
    assert.equal(r.probes, 0);
    assert.ok(r.css.includes('\np { margin-top: ' + r.margin + '; margin-bottom: ' + r.margin + ' }'), r.css);
    assert.match(r.css, new RegExp('\\ntable \\{[^}]*border-collapse: ' + r.collapse));
    assert.match(r.css, /\ntd:not\(\[class\^="ptoc-"\]\) \{ padding-top: \d[^}]*border-top-style: solid/);
    assert.match(r.css, /\nh1 \{[^}]*font-size: \d/);
    const off = await page.evaluate(() => { editor.pd4ml.config.matchEditorStyles = false; const c = editor.pd4ml.css(); editor.pd4ml.config.matchEditorStyles = true; return c; });
    assert.doesNotMatch(off, /\n/);
  });

  await t.test('convert: PDF with a click, the other formats from the list', async () => {
    await page.evaluate(() => {
      window.results = [];
      editor.e.on('pd4mlConverted', r => {
        r.blob.arrayBuffer().then(b => window.results.push({ format: r.format, name: r.fileName, pages: r.pages, head: String.fromCharCode(...new Uint8Array(b).slice(0, 5)) }));
        return false;                 // no download in the test
      });
    });
    const convert = await button('Convert to PDF');
    await (await convert.$('.jodit-toolbar-button__button')).click();
    await page.waitForFunction(() => window.results.length === 1, { timeout: 90000 });
    await pick(convert, 'Word');
    await page.waitForFunction(() => window.results.length === 2, { timeout: 90000 });
    await pick(convert, 'Rich');
    await page.waitForFunction(() => window.results.length === 3, { timeout: 90000 });
    const results = await page.evaluate(() => window.results);
    assert.deepEqual(results[0], { format: 'pdf', name: 'Quarterly-report.pdf', pages: 2, head: '%PDF-' });
    assert.equal(results[1].name, 'Quarterly-report.docx');
    assert.equal(results[1].head.slice(0, 2), 'PK');
    assert.equal(results[2].head, '{\\rtf');
  });

  await t.test('preview shows the pages', async () => {
    await (await (await button('Preview the pages')).$('.jodit-toolbar-button__button')).click();
    await page.waitForSelector('.pd4ml-preview img', { timeout: 90000 });
    assert.equal(await page.evaluate(() => document.querySelectorAll('.pd4ml-preview img').length), 2);
    await page.keyboard.press('Escape');
    await pause(300);
  });

  await t.test('tags are inserted: blocks between paragraphs, the footnote in the text', async () => {
    await page.evaluate(() => { editor.value = '<p>Alpha beta</p>'; editor.s.setCursorIn(editor.editor.firstChild, false); });
    const tags = await button('Insert a PD4ML tag');
    await pick(tags, 'Footnote');
    await pick(tags, 'Page break');
    await pick(tags, 'Table of contents');
    await pick(tags, 'Page header');
    await pause(200);
    await page.keyboard.down('Control');
    await page.keyboard.press('Enter');             // the page break shortcut
    await page.keyboard.up('Control');
    await pause(200);
    const html = await page.evaluate(() => editor.pd4ml.html());
    assert.match(html, /^<p>Alpha beta<pd4ml-footnote>Footnote text<\/pd4ml-footnote><\/p><pd4ml-page-break><\/pd4ml-page-break>/);
    assert.match(html, /<\/p><pd4ml-toc><\/pd4ml-toc>/);
    assert.match(html, /<pd4ml-page-header height="30">\$\[title\]<\/pd4ml-page-header>/);
    assert.equal(html.match(/<pd4ml-page-break>/g).length, 2);
    assert.doesNotMatch(html, /<p>\s*<pd4ml-(page-break|toc|page-header)/, 'block tags are not inside paragraphs');
  });

  await t.test('HTML template: saved from the format list, opened again with its images, styles and options', async () => {
    const origin = await page.evaluate(() => location.origin);
    await page.evaluate(o => {
      editor.pd4ml.setOptions({ pageSize: 'A5', title: 'Template test' });
      editor.value = '<style>h2 { color: rgb(200, 0, 0) }</style><h2>Saved</h2><p><img src="' + o + '/favicon.svg" width="32" alt="logo"></p><pd4ml-page-break contenteditable="false"></pd4ml-page-break><p>After the break</p>';
      window.results = [];
    }, origin);
    await pick(await button('Convert to PDF'), 'HTML template');
    await page.waitForFunction(() => window.results.length === 1, { timeout: 30000 });
    const saved = await page.evaluate(() => window.results[0]);
    assert.equal(saved.format, 'template');
    assert.equal(saved.name, 'Template-test-template.zip');
    assert.equal(saved.head.slice(0, 2), 'PK');

    // another document and other options in between; then the saved template is opened
    const r = await page.evaluate(async () => {
      const blob = (await editor.pd4ml.exportTemplate()).blob;
      editor.value = '<p>Something else</p>';
      editor.pd4ml.setOptions({ pageSize: 'Letter', title: 'Other' });
      await editor.pd4ml.loadTemplate(new File([blob], 'saved.zip'));
      return { value: editor.value, options: editor.pd4ml.getOptions(), html: editor.pd4ml.html() };
    });
    assert.equal(r.options.pageSize, 'A5');
    assert.equal(r.options.title, 'Template test');
    assert.match(r.value, /<h2>Saved<\/h2>/);
    assert.match(r.value, /<img src="data:image\/svg\+xml;base64,[^"]+" width="32" alt="logo">/);
    assert.match(r.value, /<pd4ml-page-break contenteditable="false"><\/pd4ml-page-break>/);
    assert.match(r.value, /<style>\s*h2 \{ color: rgb\(200, 0, 0\) \}\s*<\/style>/);
    assert.doesNotMatch(r.value, /editor\.css/);

    // the opened document converts: two pages, the image is in it
    await page.evaluate(() => { window.results = []; });
    await (await (await button('Convert to PDF')).$('.jodit-toolbar-button__button')).click();
    await page.waitForFunction(() => window.results.length === 1, { timeout: 90000 });
    assert.deepEqual(await page.evaluate(() => ({ name: window.results[0].name, pages: window.results[0].pages })), { name: 'Template-test.pdf', pages: 2 });

    // an HTML file is opened as well; the button is on the toolbar
    const plain = await page.evaluate(async () => {
      await editor.pd4ml.loadTemplate(new File(['<html><body><p>From a file</p></body></html>'], 'page.html'));
      return editor.value;
    });
    assert.equal(plain, '<p>From a file</p>');
    assert.ok((await button('Open a saved HTML template')).asElement());
    await page.evaluate(() => { localStorage.removeItem('pd4ml-jodit'); });
  });

  await t.test('the "..." of a tag opens its options; they are written into the tag', async () => {
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      editor.pd4ml.setHtml('<p>Text <pd4ml-footnote>A note</pd4ml-footnote> here.</p><pd4ml-toc></pd4ml-toc>'
        + '<pd4ml-watermark style="opacity: 30%; left: 20px; top: 0; scale: 900%; angle: 30deg; media: screen, print;" scope="1+"><b>DRAFT</b></pd4ml-watermark>'
        + '<pd4ml-page-break></pd4ml-page-break><p>Second page</p>');
    });
    const dots = name => page.evaluate(n => {
      const e = editor.editor.querySelector(n);
      const block = getComputedStyle(e).display === 'block';
      const r = block ? e.getBoundingClientRect() : [...e.getClientRects()].pop();
      return block ? { x: r.right - (n === 'pd4ml-page-break' ? 11 : 17), y: r.top + (n === 'pd4ml-page-break' ? -1 : 12) } : { x: r.right - 8, y: (r.top + r.bottom) / 2 };
    }, name);
    const open = async name => {
      const at = await dots(name);
      await page.mouse.click(at.x, at.y);
      await page.waitForSelector('.pd4ml-tag-options', { timeout: 5000 });
    };
    const apply = async values => {
      await page.evaluate(v => {
        const f = document.querySelector('.pd4ml-tag-options').elements;
        Object.keys(v).forEach(k => { if (f[k].type === 'checkbox') { f[k].checked = v[k]; } else { f[k].value = v[k]; } });
        [...document.querySelectorAll('.pd4ml-options__button')].find(b => b.textContent === 'Apply').click();
      }, values);
      await page.waitForFunction(() => !document.querySelector('.pd4ml-tag-options'));
    };
    const fields = () => page.evaluate(() => [...document.querySelector('.pd4ml-tag-options').elements].filter(e => e.name).map(e => e.name));

    // a click on a tag beside its dots is a click into the document
    const body = await page.evaluate(() => { const r = editor.editor.querySelector('pd4ml-toc').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 15 }; });
    await page.mouse.click(body.x, body.y);
    await pause(200);
    assert.equal(await page.evaluate(() => !!document.querySelector('.pd4ml-tag-options')), false);

    await open('pd4ml-page-break');
    assert.deepEqual(await fields(), ['pageformat', 'next', 'pagecounter', 'htmlwidth', 'ifspacebelowlessthan']);
    await apply({ pageformat: 'rotate', pagecounter: '5' });
    await open('pd4ml-watermark');
    assert.deepEqual(await fields(), ['scope', 'opacity', 'angle', 'scale', 'left', 'top', 'media']);
    assert.equal(await page.evaluate(() => document.querySelector('.pd4ml-tag-options').elements.opacity.value), '30');
    await apply({ opacity: '45', scope: '2+', media: 'print', left: '' });
    await open('pd4ml-toc');
    await apply({ nopagenum: true, numlen: '4' });
    await open('pd4ml-footnote');
    await apply({ nr: '*' });

    const html = await page.evaluate(() => editor.pd4ml.html());
    assert.ok(html.includes('<pd4ml-page-break pageformat="rotate" pagecounter="5"></pd4ml-page-break>'), html);
    // (the editor writes a style attribute in its own order and units)
    const style = /<pd4ml-watermark style="([^"]*)" scope="2\+">/.exec(html);
    assert.ok(style, html);
    assert.deepEqual(style[1].split(';').map(d => d.trim().replace(/^top: 0px$/, 'top: 0')).filter(Boolean).sort(),
      ['angle: 30deg', 'media: print', 'opacity: 45%', 'scale: 900%', 'top: 0']);
    assert.ok(html.includes('<pd4ml-toc nopagenum="" numlen="4"></pd4ml-toc>'), html);
    assert.ok(html.includes('<pd4ml-footnote nr="*">A note</pd4ml-footnote>'), html);

    // PD4ML takes them: the page after the break is turned
    const pages = await page.evaluate(async () => {
      const r = await (await editor.pd4ml.post('/preview', { html: editor.pd4ml.html(), options: editor.pd4ml.getOptions() })).json();
      return Promise.all(r.pages.map(src => new Promise(done => { const i = new Image(); i.onload = () => done([i.naturalWidth, i.naturalHeight]); i.src = src; })));
    });
    assert.equal(pages.length, 2);
    assert.ok(pages[0][0] < pages[0][1] && pages[1][0] > pages[1][1], 'portrait, then landscape: ' + JSON.stringify(pages));

    // a header of automatic height: -1 is taken, and the page makes room for all of its lines
    await page.evaluate(() => editor.pd4ml.setHtml('<pd4ml-page-header height="30"><div style="background:#00f;font-size:20px">1<br>2<br>3<br>4</div></pd4ml-page-header><p>Text</p><pd4ml-toc></pd4ml-toc><p>Text <pd4ml-footnote>A note</pd4ml-footnote></p>'));
    await open('pd4ml-page-header');
    // "auto" beside the height: ticked, the number is not asked for, and the tag gets -1
    assert.deepEqual(await page.evaluate(() => { const f = document.querySelector('.pd4ml-tag-options').elements; return [f.height.value, f.height.disabled, f.heightAuto.checked]; }), ['30', false, false]);
    await page.evaluate(() => document.querySelector('.pd4ml-tag-options').elements.heightAuto.click());
    assert.equal(await page.evaluate(() => document.querySelector('.pd4ml-tag-options').elements.height.disabled), true);
    await apply({});
    assert.ok((await page.evaluate(() => editor.pd4ml.html())).includes('<pd4ml-page-header height="-1">'));
    assert.equal(await page.evaluate(() => getComputedStyle(editor.editor.querySelector('pd4ml-page-header'), '::before').content), '"page header (auto height)"');
    await open('pd4ml-page-header');
    assert.deepEqual(await page.evaluate(() => { const f = document.querySelector('.pd4ml-tag-options').elements; return [f.height.value, f.height.disabled, f.heightAuto.checked]; }), ['', true, true]);
    // the space to the right of and below the buttons: twice the dialog's own 8px
    assert.deepEqual(await page.evaluate(() => {
      const panel = [...document.querySelectorAll('.jodit-dialog__panel')].pop().getBoundingClientRect();
      const last = [...document.querySelectorAll('.pd4ml-options__buttons')].pop().lastElementChild.getBoundingClientRect();
      return [Math.round(panel.right - last.right), Math.round(panel.bottom - last.bottom)];
    }), [16, 16]);
    await page.evaluate(() => [...document.querySelectorAll('.pd4ml-options__button')].find(b => b.textContent === 'Cancel').click());
    await page.waitForFunction(() => !document.querySelector('.pd4ml-tag-options'));
    const auto = await page.evaluate(async () => (await (await editor.pd4ml.post('/preview', { html: editor.pd4ml.html(), options: editor.pd4ml.getOptions() })).json()).total);
    assert.equal(auto, 1);

    // an option taken back, and a tag removed
    await open('pd4ml-toc');
    await apply({ nopagenum: false, numlen: '' });
    await open('pd4ml-footnote');
    await page.evaluate(() => [...document.querySelectorAll('.pd4ml-options__button')].find(b => b.textContent === 'Remove the tag').click());
    await page.waitForFunction(() => !document.querySelector('.pd4ml-tag-options'));
    const after = await page.evaluate(() => editor.pd4ml.html());
    assert.ok(after.includes('<pd4ml-toc></pd4ml-toc>'), after);
    assert.doesNotMatch(after, /pd4ml-footnote/);
  });

  await t.test('the font list has the fonts PD4ML has', async () => {
    const r = await page.evaluate(async () => {
      const fonts = (await (await fetch('/api/fonts')).json()).fonts;
      const added = await editor.pd4ml.loadFonts();
      const list = editor.o.controls.font.list;
      return { fonts: fonts.length, again: added.length, keys: Object.keys(list), labels: Object.values(list) };
    });
    assert.ok(r.fonts > 5, 'the machine has fonts: ' + r.fonts);
    assert.equal(r.again, 0, 'they were added when the editor started');
    assert.equal(r.keys[0], '');
    assert.ok(r.labels.length > 11 && r.labels.length >= r.fonts);
    assert.ok(r.keys.includes('Impact, Charcoal, sans-serif'), "Jodit's own entries stay");
    assert.deepEqual(r.labels.slice(1), r.labels.slice(1).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    assert.equal(new Set(r.labels.map(l => l.toLowerCase())).size, r.labels.length, 'no family twice');
  });

  await t.test('the font list marks the font at the cursor, and shows it', async () => {
    await page.evaluate(() => editor.pd4ml.setHtml('<p id="f1"><span style="font-family: Impact, Charcoal, sans-serif;">Impact text</span></p>'
      + '<p id="f2"><span style="font-family: NoSuchFontAtAll, \'Times New Roman\', serif;">Times by fallback</span></p>'));
    assert.equal(await page.evaluate(() => editor.pd4ml.fontEntry('NoSuchFontAtAll, serif')), undefined);
    for (const [id, font] of [['f1', 'Impact'], ['f2', 'Times New Roman']]) {
      const at = await page.evaluate(i => { const r = editor.editor.querySelector('#' + i).getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 }; }, id);
      await page.mouse.click(at.x, at.y);
      await pause(200);
      const trigger = await page.evaluateHandle(() => [...document.querySelectorAll('.jodit-toolbar-button')].find(b => /jodit-toolbar-button_font(\s|$)/.test(b.className)).querySelector('.jodit-toolbar-button__trigger'));
      await trigger.asElement().click();
      await page.waitForSelector('.jodit-popup [data-style]', { timeout: 5000 });
      await pause(200);
      const marked = await page.evaluate(() => {
        const popup = document.querySelector('.jodit-popup');
        const box = popup.getBoundingClientRect();
        return [...popup.querySelectorAll('[aria-pressed="true"]')].map(b => { const r = b.getBoundingClientRect(); return [b.textContent.trim(), r.top >= box.top && r.bottom <= box.bottom]; });
      });
      assert.deepEqual(marked, [[font, true]], id);
      await page.keyboard.press('Escape');
      await page.mouse.click(600, 700);
      await pause(200);
    }
  });

  await t.test('output options are edited, kept, and used', async () => {
    await (await (await button('PD4ML output options')).$('.jodit-toolbar-button__button')).click();
    await page.waitForSelector('.pd4ml-options');
    await page.evaluate(() => {
      const f = document.querySelector('.pd4ml-options').elements;
      f.pageSize.value = 'A5';
      f.landscape.value = 'true';
      f.title.value = 'Landscape test';
      [...document.querySelectorAll('.pd4ml-options__button')].find(b => b.textContent === 'Save').click();
    });
    await pause(300);
    const state = await page.evaluate(() => ({ o: editor.pd4ml.getOptions(), stored: JSON.parse(localStorage.getItem('pd4ml-jodit')), open: !!document.querySelector('.pd4ml-options') }));
    assert.equal(state.o.pageSize, 'A5');
    assert.equal(state.o.landscape, true);
    assert.equal(state.stored.title, 'Landscape test');
    assert.equal(state.open, false);
    await page.evaluate(() => { window.results = []; });
    await (await (await button('Convert to PDF')).$('.jodit-toolbar-button__button')).click();
    await page.waitForFunction(() => window.results.length === 1, { timeout: 90000 });
    assert.equal((await page.evaluate(() => window.results))[0].name, 'Landscape-test.pdf');
  });

  await t.test('?template= opens a template of the server\'s folder', async () => {
    await page.goto('http://127.0.0.1:' + server.address().port + '/?template=' + encodeURIComponent('invoice'), { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => /Invoice No/.test(editor.value), { timeout: 10000 });
    const html = await page.evaluate(() => editor.pd4ml.html());
    assert.match(html, /<pd4ml-page-header height="-1">/);
    assert.match(html, /<style>[^<]*table\.items/);
    assert.doesNotMatch(html, /Quarterly report/);
    // a path that is not there: a note, and the page's own document stays
    await page.goto('http://127.0.0.1:' + server.address().port + '/?template=' + encodeURIComponent('../package.json'), { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => /Not a template path/.test(document.body.textContent), { timeout: 10000 });
    assert.match(await page.evaluate(() => editor.value), /Quarterly report/);
    // (the browser logs the refusal that was asked for)
    assert.equal(errors.length, 1);
    assert.match(errors.pop(), /status of 400/);
  });

  assert.deepEqual(errors, [], 'no script errors on the page');
});
