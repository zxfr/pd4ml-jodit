'use strict';
// HTML from the editor -> PDF, DOCX, RTF, Markdown or page images, with PD4ML.
// Runs inside the worker thread (lib/worker.js): a conversion blocks the thread it runs on.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { PD4ML, PageSize, PageMargins, Units, PdfSpec, Constants, version, installedJar } = require('pd4ml');

/** Output formats: file extension and media type. */
const FORMATS = {
  pdf: { ext: 'pdf', mime: 'application/pdf' },
  docx: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  rtf: { ext: 'rtf', mime: 'application/rtf' },
  md: { ext: 'md', mime: 'text/markdown; charset=utf-8' },
  png: { ext: 'png', mime: 'image/png' },
};

/** Page sizes the options dialog offers (names of PD4ML's PageSize constants). */
const PAGE_SIZES = ['A3', 'A4', 'A5', 'A6', 'B5', 'LETTER', 'HALFLETTER', 'LEGAL', 'TABLOID'];

/** PDF flavours: the key the client sends -> the PdfSpec constant. An empty key is plain PDF. */
const PDF_SPECS = {
  'pdf/a-1b': 'PDFA_1B', 'pdf/a-2b': 'PDFA_2B', 'pdf/a-2u': 'PDFA_2U', 'pdf/a-3b': 'PDFA_3B',
  'pdf/a-4': 'PDFA_4', 'pdf/ua-1': 'PDFUA_1', 'pdf/x-4': 'PDFX_4',
};

const DEFAULTS = {
  pageSize: 'A4',
  landscape: false,
  margins: { left: 15, top: 15, right: 15, bottom: 15 },   // mm
  htmlWidth: 800,           // px; 0: the document's own width
  pdfSpec: '',
  bookmarks: true,
  title: '',
  author: '',
  headerHtml: '',
  headerHeight: 30,         // px
  footerHtml: '',
  footerHeight: 30,
  pageMarkers: false,       // Markdown: <!-- page N --> before each page
  page: 1,                  // PNG download: the page
};

function number(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function text(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** The client's options reduced to known keys and sane values: nothing else reaches PD4ML. */
function normalizeOptions(input) {
  const o = input && typeof input === 'object' ? input : {};
  const m = o.margins && typeof o.margins === 'object' ? o.margins : {};
  const d = DEFAULTS;
  return {
    pageSize: PAGE_SIZES.includes(String(o.pageSize).toUpperCase()) ? String(o.pageSize).toUpperCase() : d.pageSize,
    landscape: o.landscape === true,
    margins: {
      left: number(m.left, 0, 100, d.margins.left),
      top: number(m.top, 0, 100, d.margins.top),
      right: number(m.right, 0, 100, d.margins.right),
      bottom: number(m.bottom, 0, 100, d.margins.bottom),
    },
    htmlWidth: Number(o.htmlWidth) === 0 ? 0 : Math.round(number(o.htmlWidth, 200, 5000, d.htmlWidth)),
    pdfSpec: Object.prototype.hasOwnProperty.call(PDF_SPECS, o.pdfSpec) ? o.pdfSpec : '',
    bookmarks: o.bookmarks === undefined ? d.bookmarks : o.bookmarks === true,
    title: text(o.title, 300),
    author: text(o.author, 300),
    headerHtml: text(o.headerHtml, 20000),
    headerHeight: Math.round(number(o.headerHeight, -1, 400, d.headerHeight)),   // -1: as high as the content
    footerHtml: text(o.footerHtml, 20000),
    footerHeight: Math.round(number(o.footerHeight, -1, 400, d.footerHeight)),
    pageMarkers: o.pageMarkers === true,
    page: Math.round(number(o.page, 1, 100000, 1)),
  };
}

/**
 * The editor holds a body fragment. A complete document is passed on as it is.
 */
/** The style sheet a client sends for the document (the editor's default font): text of a <style>, nothing else. */
function cleanCss(css) {
  return typeof css === 'string' ? css.slice(0, 20000).replace(/</g, '') : '';
}

function wrapDocument(html, title, css) {
  const style = cleanCss(css) ? '<style>' + cleanCss(css) + '</style>' : '';
  if (/<html[\s>]/i.test(html)) {
    // a whole document: its own styles come after, and win
    return style && /<head[\s>][^]*?>|<head>/i.test(html) ? html.replace(/<head(\s[^>]*)?>/i, m => m + style) : html;
  }
  const safeTitle = String(title || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>' + safeTitle + '</title>' + style + '</head>\n<body>\n' + html + '\n</body></html>';
}

/** The app needs PD4ML 4.2: the v42 engine, page images, Markdown, and the resource restriction. */
function requireCurrentBuild() {
  const v = version();
  if (/^([123]|4\.[01])\./.test(v)) {
    throw Object.assign(new Error('PD4ML 4.2 or newer is needed (installed: ' + v + "). Update it with 'npx pd4ml install' and restart the server."), { status: 501 });
  }
}

/** PD4ML 4.3 indexes the fonts of the machine itself, on useTTF('', ''); 4.2 takes that call and does nothing. */
function indexesSystemFonts() {
  const m = /^(\d+)\.(\d+)/.exec(version());
  return !m || Number(m[1]) > 4 || (Number(m[1]) === 4 && Number(m[2]) >= 3);
}

function systemFontDirectory() {
  const candidates = process.platform === 'win32'
    ? [path.join(process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows', 'Fonts')]
    : process.platform === 'darwin' ? ['/Library/Fonts', '/System/Library/Fonts'] : ['/usr/share/fonts'];
  return candidates.find(d => fs.existsSync(d)) || null;
}

let fontIndex;   // undefined: not looked for yet; null: there is none

/**
 * For PD4ML 4.2: a folder with an index (pd4fonts.properties) of the machine's fonts, made once
 * by PD4ML's own command line and kept in the temp directory. Delete the folder to index anew
 * after installing fonts. Null when it cannot be made: PD4ML's built-in fonts are used then.
 */
function systemFontIndex() {
  if (fontIndex !== undefined) {
    return fontIndex;
  }
  fontIndex = null;
  const fonts = systemFontDirectory();
  const jar = installedJar();
  if (!fonts || !jar) {
    return null;
  }
  const dir = path.join(os.tmpdir(), 'pd4ml-jodit-fonts');
  const file = path.join(dir, 'pd4fonts.properties');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    const java = process.env.PD4ML_JAVA
      || (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java');
    spawnSync(java, ['-Djava.awt.headless=true', '-jar', jar, '-configure.fonts', fonts, dir], { timeout: 180000, windowsHide: true, stdio: 'ignore' });
  }
  fontIndex = fs.existsSync(file) && fs.statSync(file).size > 0 ? dir : null;
  return fontIndex;
}

/** The font names of a PD4ML font index (a Java properties file: name=file). */
function indexedFontNames(file) {
  const names = [];
  for (const line of fs.readFileSync(file, 'latin1').split(/\r?\n/)) {
    if (!line || line[0] === '#' || line[0] === '!') {
      continue;
    }
    const m = /^((?:\\.|[^\\=:])*)[=:]/.exec(line);
    if (!m) {
      continue;
    }
    const name = m[1].replace(/\\u([0-9a-fA-F]{4})/g, (all, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(.)/g, '$1').trim();
    // ("font." entries are settings of the index, not fonts; and plain names only: a name in
    // another script is not written readably in the index)
    if (name && !/^font\./i.test(name) && /^[\x20-\x7E]+$/.test(name)) {
      names.push(name);
    }
  }
  return names;
}

/** Font families out of face names: "Arial Bold Italic" is a face of "Arial" when that is there too. */
function fontFamilies(names) {
  const known = new Set(names.map(n => n.toLowerCase()));
  const families = new Map();
  for (const name of names) {
    const base = name.replace(/(\s+(Bold|Italic|Oblique|Regular|Normal))+$/i, '');
    if (base !== name && base && known.has(base.toLowerCase())) {
      continue;
    }
    if (!families.has(name.toLowerCase())) {
      families.set(name.toLowerCase(), name);
    }
  }
  return [...families.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

/**
 * The font families PD4ML has for a conversion: the machine's, by its font index. None when the
 * system fonts are switched off, or no index could be made.
 * @returns {{ fonts: string[] }}
 */
function fonts(config) {
  if (config.systemFonts === false) {
    return { fonts: [] };
  }
  let file = null;
  try {
    if (indexesSystemFonts()) {
      file = path.join(os.tmpdir(), 'fonts.properties');
      if (!fs.existsSync(file)) {
        new PD4ML().useTTF('', '');   // (writes the index)
      }
    } else {
      const dir = systemFontIndex();
      file = dir && path.join(dir, 'pd4fonts.properties');
    }
    return { fonts: file && fs.existsSync(file) ? fontFamilies(indexedFontNames(file)) : [] };
  } catch (e) {
    return { fonts: [] };
  }
}

/** A converter with the document read: page setup comes first, PD4ML applies it when reading. */
function prepare(html, options, config, css) {
  requireCurrentBuild();
  const pd = new PD4ML(config.license ? { license: config.license } : {});
  if (config.systemFonts !== false) {
    // the fonts of the machine, embedded as the document uses them: what PD4ML does with its
    // chrome renderer. They are indexed once, into fonts.properties of the temp directory.
    try {
      if (indexesSystemFonts()) {
        pd.useTTF('', '');
      } else {
        const index = systemFontIndex();
        if (index) {
          pd.useTTF(index);
        }
      }
    } catch (e) {
      // no font directory, or no temp directory to write to: PD4ML's built-in fonts
    }
  }
  let size = PageSize[options.pageSize];
  if (options.landscape) {
    size = size.rotate();
  }
  pd.setPageSize(size);
  const m = options.margins;
  pd.setPageMargins(new PageMargins(m.left, m.top, m.right, m.bottom, Units.MM));
  if (options.htmlWidth === 0) {
    pd.adjustHtmlWidth(true);
  } else {
    pd.setHtmlWidth(options.htmlWidth);
  }
  pd.generateBookmarksFromHeadings(options.bookmarks);
  if (options.title) {
    pd.setDocumentTitle(options.title);
  }
  if (options.author) {
    pd.setAuthorName(options.author);
  }
  // the header and the footer are documents of their own: the same default font for them
  const style = cleanCss(css) ? '<style>' + cleanCss(css) + '</style>' : '';
  if (options.headerHtml.trim()) {
    pd.setPageHeader(style + options.headerHtml, options.headerHeight, '1+');
  }
  if (options.footerHtml.trim()) {
    pd.setPageFooter(style + options.footerHtml, options.footerHeight, '1+');
  }
  // the HTML comes from a browser: it may load only what the server allows (no local files)
  for (const location of config.allowedLocations) {
    pd.addAllowedResourceLocation(location);
  }
  pd.readHtmlString(wrapDocument(html, options.title, css), config.baseUrl || null);
  return pd;
}

/**
 * @returns {{ format, ext, mime, data: Buffer, pages: number|null, evaluation: boolean }}
 */
function convert(job, config) {
  const format = Object.prototype.hasOwnProperty.call(FORMATS, job.format) ? job.format : null;
  if (!format) {
    throw Object.assign(new Error('Unknown format: ' + job.format), { status: 400 });
  }
  const options = normalizeOptions(job.options);
  const pd = prepare(String(job.html || ''), options, config, job.css);
  let data;
  switch (format) {
    case 'pdf':
      data = options.pdfSpec ? pd.writePDF(null, PdfSpec[PDF_SPECS[options.pdfSpec]]) : pd.writePDF();
      break;
    case 'docx':
      data = pd.writeDOCX();
      break;
    case 'rtf':
      data = pd.writeRTF();
      break;
    case 'md':
      data = pd.writeMarkdown(null, options.pageMarkers);
      break;
    default: {
      const pages = pd.renderPng();
      if (options.page > pages.length) {
        throw Object.assign(new Error('The document has ' + pages.length + ' page(s): no page ' + options.page), { status: 400 });
      }
      data = pages[options.page - 1];
    }
  }
  const total = Number(pd.getLastRenderInfo(Constants.PD4ML_TOTAL_PAGES));
  return {
    format, ext: FORMATS[format].ext, mime: FORMATS[format].mime, data,
    pages: Number.isFinite(total) && total > 0 ? total : null,
    evaluation: pd.isDemoMode() === true,
  };
}

/** Page images for the preview dialog: at most `limit` pages. */
function preview(job, config) {
  const options = normalizeOptions(job.options);
  const pd = prepare(String(job.html || ''), options, config, job.css);
  const pages = pd.renderPng();
  return {
    total: pages.length,
    pages: pages.slice(0, config.previewPages),
    evaluation: pd.isDemoMode() === true,
  };
}

module.exports = { convert, preview, fonts, fontFamilies, normalizeOptions, wrapDocument, FORMATS, PAGE_SIZES, PDF_SPECS, DEFAULTS, version };
