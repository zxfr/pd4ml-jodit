'use strict';
// HTML templates: the edited document saved with what it refers to (images, style sheets, the
// fonts and images of those) as a ZIP archive, and such an archive read back for the editor.
//
//   index.html            the document; its links point into assets/
//   assets/...            images, style sheets, fonts; editor.css is the editor's default look
//   pd4ml-options.json    the PD4ML output options the document was saved with
const fs = require('fs');
const path = require('path');
const { zip, unzip } = require('./zip');
const { normalizeOptions } = require('./convert');

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp',
  bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', css: 'text/css', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf',
};
const EXTENSIONS = Object.keys(TYPES).reduce((all, ext) => { if (!all[TYPES[ext]]) { all[TYPES[ext]] = ext; } return all; },
  { 'image/jpg': 'jpg', 'image/vnd.microsoft.icon': 'ico', 'application/font-woff': 'woff', 'application/x-font-ttf': 'ttf' });

const LIMITS = { files: 200, fileBytes: 15 * 1024 * 1024, totalBytes: 60 * 1024 * 1024, seconds: 15, redirects: 5 };
const EDITOR_CSS = 'assets/editor.css';
const OPTIONS_FILE = 'pd4ml-options.json';

function decodeAttribute(value) {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function encodeAttribute(value) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** url(...) references of a style sheet text, each through `replace(url) -> new url or null`. */
function mapCssUrls(css, replace) {
  return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s][^)]*?))\s*\)/gi, (all, a, b, c) => {
    const url = (a !== undefined ? a : b !== undefined ? b : c).trim();
    const changed = replace(url, 'file');
    if (changed === null || changed === undefined) {
      return all;
    }
    // single quotes: the text may stand in a style attribute written with double ones
    return changed.includes("'") ? 'url("' + changed.replace(/["\\]/g, '\\$&') + '")' : "url('" + changed + "')";
  });
}

const URL_TAGS = /<(img|source|input|link|video|audio|embed|image|use|body|table|tr|td|th)\b[^>]*>/gi;
const URL_ATTRIBUTE = /(\s)(src|href|poster|background|xlink:href)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

/**
 * What a document refers to, each reference through `replace(url, kind, tag) -> new url, or null
 * to keep it`: images and the like (kind 'file') and style sheets (kind 'css') named by
 * attributes, and url(...) in style attributes and style elements.
 */
function mapUrls(html, replace) {
  // style elements first: their text is not markup
  html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (all, open, css, close) => open + mapCssUrls(css, replace) + close);
  html = html.replace(URL_TAGS, (tag, name) => {
    name = name.toLowerCase();
    const sheet = name === 'link' && /\srel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(tag);
    if (name === 'link' && !sheet) {
      return tag;
    }
    return tag.replace(URL_ATTRIBUTE, (all, space, attribute, equals, a, b, c) => {
      if (name === 'link' && attribute.toLowerCase() !== 'href') {
        return all;
      }
      const url = decodeAttribute(a !== undefined ? a : b !== undefined ? b : c).trim();
      const changed = replace(url, sheet ? 'css' : 'file', tag);
      return changed === null || changed === undefined ? all : space + attribute + '="' + encodeAttribute(changed) + '"';
    });
  });
  return html.replace(/(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (all, lead, a, b) => {
    const css = decodeAttribute(a !== undefined ? a : b);
    const changed = mapCssUrls(css, replace);
    return changed === css ? all : lead + '"' + encodeAttribute(changed) + '"';
  });
}

function parseDataUrl(url) {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,([\s\S]*)$/i.exec(url);
  if (!m) {
    return null;
  }
  let data;
  try {
    data = m[3] ? Buffer.from(m[4], 'base64') : Buffer.from(decodeURIComponent(m[4]), 'utf8');
  } catch (e) {
    return null;
  }
  return { type: (m[1] || 'text/plain').toLowerCase(), data };
}

function allowed(url, config) {
  const lower = url.toLowerCase();
  return /^https?:\/\//.test(lower) && (config.allowedLocations || []).some(prefix => lower.startsWith(String(prefix).toLowerCase()));
}

/** A web resource the server is allowed to read, every redirect checked like the first address. */
async function download(url, config, budget) {
  let address = url;
  for (let hop = 0; hop <= LIMITS.redirects; hop++) {
    if (!allowed(address, config)) {
      throw new Error('not an allowed location');
    }
    const response = await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(LIMITS.seconds * 1000) });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      address = new URL(response.headers.get('location'), address).href;
      continue;
    }
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }
    const length = Number(response.headers.get('content-length') || 0);
    if (length > LIMITS.fileBytes) {
      throw new Error('too large');
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > LIMITS.fileBytes || (budget.bytes += data.length) > LIMITS.totalBytes) {
      throw new Error('too large');
    }
    return { type: String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), data, url: address };
  }
  throw new Error('too many redirects');
}

function safeName(name) {
  return name.replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(-60) || 'file';
}

function titleOf(html, options) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return (options && options.title) || (m ? decodeAttribute(m[1]).trim() : '');
}

/**
 * The document as a template archive. job: { html, css, options } as for a conversion.
 * Returns { data, files, warnings }; a reference that cannot be read stays as it is, with a warning.
 */
async function exportTemplate(job, config) {
  const options = normalizeOptions(job.options);
  const css = typeof job.css === 'string' ? job.css.slice(0, 20000).replace(/</g, '') : '';
  let html = String(job.html || '');
  const whole = /<html[\s>]/i.test(html);
  const files = new Map();          // archive path -> data
  const byUrl = new Map();          // absolute url -> archive path, or null when it could not be read
  const warnings = [];
  const budget = { bytes: 0 };
  const base = config.baseUrl || '';

  const absolute = (url, from) => {
    if (/^data:/i.test(url)) {
      return url;
    }
    if (!url || /^(#|about:|javascript:|mailto:|blob:|cid:)/i.test(url)) {
      return null;
    }
    try {
      return new URL(url, from || base || undefined).href;
    } catch (e) {
      return null;                  // relative, and nothing to resolve it against
    }
  };

  const place = (wanted, type, data) => {
    let ext = EXTENSIONS[type] || (/\.([a-z0-9]{2,5})$/i.exec(wanted) || [])[1] || 'bin';
    ext = ext.toLowerCase();
    const stem = safeName(wanted.replace(/\.[a-z0-9]{2,5}$/i, ''));
    let name = 'assets/' + stem + '.' + ext;
    for (let n = 2; files.has(name) || name === EDITOR_CSS; n++) {
      name = 'assets/' + stem + '-' + n + '.' + ext;
    }
    files.set(name, data);
    return name;
  };

  // reads one reference into the archive; style sheets bring what they refer to
  const take = async (url, kind, depth) => {
    if (byUrl.has(url)) {
      return;
    }
    byUrl.set(url, null);
    if (files.size >= LIMITS.files) {
      warnings.push('Too many files; left as a link: ' + url.slice(0, 200));
      return;
    }
    let got;
    let wanted;
    try {
      if (/^data:/i.test(url)) {
        got = parseDataUrl(url);
        if (!got) {
          throw new Error('not readable');
        }
        if ((budget.bytes += got.data.length) > LIMITS.totalBytes) {
          throw new Error('too large');
        }
        wanted = kind === 'css' ? 'style' : got.type.startsWith('font/') ? 'font' : 'image';
      } else {
        got = await download(url, config, budget);
        wanted = decodeURIComponent(path.posix.basename(new URL(got.url).pathname)) || (kind === 'css' ? 'style' : 'file');
      }
    } catch (e) {
      warnings.push('Not saved (' + e.message + '), left as a link: ' + (/^data:/i.test(url) ? 'a data: address' : url.slice(0, 200)));
      return;
    }
    if (kind === 'css' && depth < 3) {
      let text = got.data.toString('utf8');
      const from = /^data:/i.test(url) ? base : got.url;
      const inner = [];
      mapCssUrls(text, u => { const a = absolute(u, from); if (a) { inner.push(a); } return null; });
      for (const a of inner) {
        await take(a, 'file', depth + 1);
      }
      text = mapCssUrls(text, u => {
        const a = absolute(u, from);
        const name = a && byUrl.get(a);
        return name ? name.replace(/^assets\//, '') : a && !/^data:/i.test(a) ? a : null;   // beside it in assets/
      });
      got = { type: 'text/css', data: Buffer.from(text, 'utf8') };
    }
    byUrl.set(url, place(wanted, kind === 'css' ? 'text/css' : got.type, got.data));
  };

  const found = [];
  mapUrls(html, (url, kind) => { const a = absolute(url); if (a) { found.push([a, kind]); } return null; });
  for (const [url, kind] of found) {
    await take(url, kind, 0);
  }
  html = mapUrls(html, url => {
    const a = absolute(url);
    return a ? byUrl.get(a) || null : null;
  });

  if (!whole) {
    const title = encodeAttribute(options.title || '').replace(/>/g, '&gt;');
    html = '<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>' + title + '</title>\n'
      + (css ? '<link rel="stylesheet" href="' + EDITOR_CSS + '" data-pd4ml-editor>\n' : '')
      + '</head>\n<body>\n' + html + '\n</body>\n</html>\n';
    if (css) {
      files.set(EDITOR_CSS, Buffer.from('/* The default look of the editor the document was written in. */\n' + css.replace(/\}\s*/g, '}\n'), 'utf8'));
    }
  }

  const entries = [{ name: 'index.html', data: Buffer.from(html, 'utf8') }];
  for (const name of [...files.keys()].sort()) {
    entries.push({ name, data: files.get(name) });
  }
  entries.push({ name: OPTIONS_FILE, data: Buffer.from(JSON.stringify(options, null, 2) + '\n', 'utf8') });
  return { data: zip(entries), files: entries.map(e => e.name), warnings, title: titleOf(html, options) };
}

function dataUrl(name, data) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
  return 'data:' + (TYPES[String(ext).toLowerCase()] || 'application/octet-stream') + ';base64,' + data.toString('base64');
}

/** The part of a whole document the editor works on: its style elements and what its body holds. */
function fragment(html) {
  if (!/<html[\s>]|<body[\s>]/i.test(html)) {
    return html.trim();
  }
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html);
  const body = /<body\b[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(html);
  const styles = head ? (head[1].match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []) : [];
  return (styles.join('\n') + '\n' + (body ? body[1] : html.replace(/<head\b[\s\S]*?<\/head>/i, ''))).trim();
}

/**
 * A saved template for the editor: a ZIP archive made by exportTemplate() (or any archive with an
 * HTML file and what it refers to), or a single HTML file. What the document refers to inside the
 * archive is put into it (images as data: addresses, style sheets as style elements).
 * Returns { html, options, title, warnings }; options is null when the file has none.
 */
function importTemplate(buffer, config) {
  const warnings = [];
  if (!(buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 3 || buffer[2] === 5))) {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    if (buffer.includes(0) || !/<[a-z!][\s\S]*>/i.test(text)) {
      throw Object.assign(new Error('Not an HTML template: a .zip archive or an .html file is expected'), { status: 400 });
    }
    return { html: fragment(text), options: null, title: titleOf(text), warnings };
  }
  const entries = new Map();
  for (const entry of unzip(buffer, { maxEntries: LIMITS.files + 10, maxBytes: LIMITS.totalBytes })) {
    entries.set(entry.name, entry.data);
  }
  const pages = [...entries.keys()].filter(n => /\.html?$/i.test(n))
    .sort((a, b) => a.split('/').length - b.split('/').length || (/(^|\/)index\.html?$/i.test(b) - /(^|\/)index\.html?$/i.test(a)) || a.localeCompare(b));
  if (!pages.length) {
    throw Object.assign(new Error('The archive has no HTML file'), { status: 400 });
  }
  const index = pages[0];
  const folder = path.posix.dirname(index) === '.' ? '' : path.posix.dirname(index) + '/';

  const locate = (url, from) => {
    if (!url || /^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(url)) {
      return null;                                  // not a file of the archive
    }
    let file = url.replace(/[?#].*$/, '');
    try {
      file = decodeURIComponent(file);
    } catch (e) {
      // (as it is written)
    }
    const name = path.posix.normalize(from + file);
    return entries.has(name) ? name : null;
  };
  const inlineCss = (text, from) => mapCssUrls(text, u => { const name = locate(u, from); return name ? dataUrl(name, entries.get(name)) : null; });

  let html = entries.get(index).toString('utf8').replace(/^\uFEFF/, '');
  // the editor's own default look is the editor's again; other style sheets become style elements
  html = html.replace(/<link\b[^>]*>/gi, tag => {
    if (!/\srel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(tag)) {
      return tag;
    }
    const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const name = href && locate(decodeAttribute(href[1] !== undefined ? href[1] : href[2] !== undefined ? href[2] : href[3]).trim(), folder);
    if (!name) {
      return tag;
    }
    if (/\sdata-pd4ml-editor\b/i.test(tag)) {
      return '';
    }
    const media = /\smedia\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const css = inlineCss(entries.get(name).toString('utf8').replace(/^\uFEFF/, ''), path.posix.dirname(name) + '/');
    return '<style' + (media ? ' media="' + encodeAttribute(media[1] !== undefined ? media[1] : media[2]) + '"' : '') + '>\n' + css.replace(/<\/style/gi, '<\\/style') + '\n</style>';
  });
  html = mapUrls(html, url => {
    const name = locate(url, folder);
    return name ? dataUrl(name, entries.get(name)) : null;
  });

  let options = null;
  const saved = entries.get(folder + OPTIONS_FILE);
  if (saved) {
    try {
      options = normalizeOptions(JSON.parse(saved.toString('utf8')));
    } catch (e) {
      warnings.push('The output options of the template are not readable; the current ones are kept');
    }
  }
  return { html: fragment(html), options, title: titleOf(html, options), warnings };
}

/**
 * A template kept on the server, in the templates folder: `relative` names a .zip archive, an
 * .html file, or a folder with an index.html. An HTML file is read with the files beside and
 * below it (its images and style sheets). Only what is inside the folder can be named.
 * @returns {{ html, options, title, warnings, name }}
 */
function loadTemplate(relative, config) {
  const refuse = (message, status) => Object.assign(new Error(message), { status: status || 400 });
  const root = config.templateDir;
  const asked = String(relative || '').replace(/\\/g, '/');
  if (!asked || asked.length > 500 || asked.includes('\0') || /^\/|^[a-z]:|(^|\/)\.\.?(\/|$)/i.test(asked)) {
    throw refuse('Not a template path: a path relative to the templates folder is expected');
  }
  let base, file;
  try {
    base = fs.realpathSync(root);
    file = fs.realpathSync(path.join(base, asked));      // (links followed: where it really is)
  } catch (e) {
    throw refuse('No such template: ' + asked, 404);
  }
  if (file !== base && !file.startsWith(base + path.sep)) {
    throw refuse('No such template: ' + asked, 404);
  }
  let stat = fs.statSync(file);
  if (stat.isDirectory()) {
    const index = ['index.html', 'index.htm'].map(n => path.join(file, n)).find(f => fs.existsSync(f));
    if (!index) {
      throw refuse('No such template: ' + asked + ' has no index.html', 404);
    }
    file = index;
    stat = fs.statSync(file);
  }
  const name = path.basename(file);
  let result;
  if (/\.zip$/i.test(name)) {
    if (stat.size > LIMITS.totalBytes) {
      throw refuse('The template is too large');
    }
    result = importTemplate(fs.readFileSync(file), config);
  } else if (/\.html?$/i.test(name)) {
    // the page and what is beside it, as an archive: one code path with the uploaded templates
    const folder = path.dirname(file);
    const entries = [{ name, data: fs.readFileSync(file) }];
    let total = entries[0].data.length;
    const walk = (dir, prefix) => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name);
        if (item.isDirectory()) {
          walk(full, prefix + item.name + '/');
        } else if (item.isFile() && !/\.(html?|zip)$/i.test(item.name)) {
          const size = fs.statSync(full).size;
          if (size > LIMITS.fileBytes || entries.length >= LIMITS.files || total + size > LIMITS.totalBytes) {
            continue;                                   // (left out: the page shows what is missing)
          }
          total += size;
          entries.push({ name: prefix + item.name, data: fs.readFileSync(full) });
        }
      }
    };
    walk(folder, '');
    result = importTemplate(zip(entries), config);
  } else {
    throw refuse('Not a template: a .zip archive, an .html file or a folder with an index.html is expected');
  }
  return Object.assign(result, { name });
}

module.exports = { exportTemplate, importTemplate, loadTemplate, mapUrls, mapCssUrls, fragment, LIMITS };
