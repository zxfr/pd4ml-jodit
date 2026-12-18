/*
 * PD4ML plugin for the Jodit editor.
 *
 * Toolbar entries (add them to `buttons` or `extraButtons`):
 *   pd4mlTags     insert a PD4ML tag: page break, table of contents, page header/footer, ...
 *   pd4mlOptions  output options: page size, margins, PDF flavour, header and footer
 *   pd4mlOpen     open a saved HTML template (the ZIP archive of the list below, or an HTML file)
 *   pd4mlConvert  convert the document: PDF with a click, the other formats from its list, and
 *                 "HTML template": the document with its images and styles as a ZIP archive
 *   pd4mlPreview  page images of the document as PD4ML lays it out
 *   pd4mlPdf, pd4mlDocx, pd4mlRtf, pd4mlMd, pd4mlPng  a button for one format (not in the default set)
 *
 * Editor options:
 *   pd4ml: {
 *     endpoint: '/api',            // the server: POST <endpoint>/convert, POST <endpoint>/preview
 *     options: { pageSize: 'A4' }, // initial output options (see DEFAULT_OPTIONS)
 *     storageKey: 'pd4ml-jodit',   // localStorage key the options are kept under; '' to not keep them
 *     fetchOptions: {},            // added to every fetch() call (credentials, headers)
 *     matchEditorFont: true,       // the document's default font is the one of the editing area
 *     matchEditorStyles: true,     // also its paragraph, heading and list spacing and its table look
 *     fonts: true,                 // the editor's font list gets the fonts PD4ML has (GET <endpoint>/fonts)
 *   }
 *
 * API, on the editor: editor.pd4ml.convert(format), .preview(), .html(), .getOptions(), .setOptions(o)
 *
 * The PD4ML tags are written in their hyphenated form (<pd4ml-page-break>, the same tag as
 * <pd4ml:page.break>): a browser keeps such elements as they are, which it does not do for
 * names with a colon.
 */
(function (global) {
  'use strict';

  var Jodit = global.Jodit;
  if (!Jodit) {
    throw new Error('pd4ml-jodit-plugin: load Jodit first');
  }

  var FORMATS = {
    pdf: 'PDF',
    docx: 'Word (DOCX)',
    rtf: 'Rich Text (RTF)',
    md: 'Markdown',
    png: 'Image (PNG, first page)'
  };

  var PAGE_SIZES = ['A3', 'A4', 'A5', 'A6', 'B5', 'LETTER', 'HALFLETTER', 'LEGAL', 'TABLOID'];

  var PDF_SPECS = {
    '': 'PDF',
    'pdf/a-1b': 'PDF/A-1b',
    'pdf/a-2b': 'PDF/A-2b',
    'pdf/a-2u': 'PDF/A-2u',
    'pdf/a-3b': 'PDF/A-3b',
    'pdf/a-4': 'PDF/A-4',
    'pdf/ua-1': 'PDF/UA-1',
    'pdf/x-4': 'PDF/X-4'
  };

  var DEFAULT_OPTIONS = {
    pageSize: 'A4',
    landscape: false,
    margins: { left: 15, top: 15, right: 15, bottom: 15 },
    htmlWidth: 800,
    pdfSpec: '',
    bookmarks: true,
    title: '',
    author: '',
    headerHtml: '',
    headerHeight: 30,
    footerHtml: '',
    footerHeight: 30,
    pageMarkers: false
  };

  /*
   * The tags of the "PD4ML tags" list. `atom`: the element has no content of its own and is
   * kept as one uneditable unit in the editor. `block`: it stands between paragraphs.
   */
  var TAGS = {
    'page-break': {
      title: 'Page break',
      block: true,
      html: '<pd4ml-page-break contenteditable="false"></pd4ml-page-break>'
    },
    toc: {
      title: 'Table of contents',
      block: true,
      html: '<pd4ml-toc contenteditable="false"></pd4ml-toc>'
    },
    'page-header': {
      title: 'Page header (from next page on)',
      block: true,
      html: '<pd4ml-page-header height="30">$[title]</pd4ml-page-header>'
    },
    'page-footer': {
      title: 'Page footer (from next page on)',
      block: true,
      html: '<pd4ml-page-footer height="30">Page $[page] of $[total]</pd4ml-page-footer>'
    },
    watermark: {
      title: 'Watermark',
      block: true,
      html: '<pd4ml-watermark style="opacity: 30%; left: 20px; top: 0; scale: 900%; angle: 30deg; media: screen, print;" scope="1+"><b>DRAFT</b></pd4ml-watermark>'
    },
    footnote: {
      title: 'Footnote',
      wrap: true,
      html: '<pd4ml-footnote>Footnote text</pd4ml-footnote>'
    },
    'page-number': {
      title: 'Page number',
      html: '<pd4ml-page-number contenteditable="false"></pd4ml-page-number>'
    },
    '$[page]': { title: '$[page] - page number (header, footer)', text: '$[page]' },
    '$[total]': { title: '$[total] - number of pages (header, footer)', text: '$[total]' },
    '$[title]': { title: '$[title] - document title (header, footer)', text: '$[title]' }
  };

  /*
   * The options of each tag: what the dialog behind the "..." of a tag shows. A field is an
   * attribute of the element (`name`), or with `style: true` a declaration of its style attribute
   * - PD4ML reads the watermark's placement from there. `flag`: an attribute without a value.
   * An empty field removes the attribute: PD4ML's default applies.
   */
  var PAGE_SCOPE_HINT = 'for example 1+ (all), 2+ (from page 2), 1,3-5, even, odd, skiplast';
  var AUTO_HEIGHT_HINT = 'auto: as high as the content';
  var TAG_OPTIONS = {
    'page-break': [
      { name: 'pageformat', label: 'Page format from here', type: 'select', values: {
        '': 'Unchanged', rotate: 'Rotate (portrait / landscape)', reset: 'Back to the document\'s format',
        A4: 'A4', 'A4,landscape': 'A4 landscape', A3: 'A3', 'A3,landscape': 'A3 landscape', A5: 'A5',
        Letter: 'Letter', 'Letter,landscape': 'Letter landscape', Legal: 'Legal' } },
      { name: 'next', label: 'Continue on', type: 'select', values: { '': 'The next page', odd: 'The next odd page', even: 'The next even page' } },
      { name: 'pagecounter', label: 'Restart page numbers at', type: 'number', min: 1, max: 99999 },
      { name: 'htmlwidth', label: 'HTML width from here', type: 'text', hint: 'in pixels, or "reset" for the document\'s width' },
      { name: 'ifspacebelowlessthan', label: 'Only if less space is left than, px', type: 'number', min: 0, max: 5000,
        hint: 'the break is made only when the rest of the page is lower than this' }
    ],
    toc: [
      { name: 'nopagenum', label: 'Page numbers', type: 'flag', text: ' leave them out' },
      { name: 'pncorr', label: 'Page number correction', type: 'number', min: -9999, max: 9999, hint: 'added to every page number of the list, for example -2 after a title page and the list itself' },
      { name: 'numlen', label: 'Digits of a page number', type: 'number', min: 1, max: 6, hint: 'the room kept for the numbers; 3 by default' }
    ],
    'page-header': [
      { name: 'height', label: 'Height, px', type: 'number', min: 5, max: 400, auto: -1, hint: AUTO_HEIGHT_HINT },
      { name: 'scope', label: 'Pages', type: 'text', hint: 'empty: from next page on; ' + PAGE_SCOPE_HINT }
    ],
    'page-footer': [
      { name: 'height', label: 'Height, px', type: 'number', min: 5, max: 400, auto: -1, hint: AUTO_HEIGHT_HINT },
      { name: 'scope', label: 'Pages', type: 'text', hint: 'empty: from next page on; ' + PAGE_SCOPE_HINT }
    ],
    watermark: [
      { name: 'scope', label: 'Pages', type: 'text', hint: 'empty: every page; ' + PAGE_SCOPE_HINT },
      { name: 'opacity', label: 'Opacity, %', type: 'number', style: true, unit: '%', min: 1, max: 100 },
      { name: 'angle', label: 'Angle, degrees', type: 'number', style: true, unit: 'deg', min: -360, max: 360 },
      { name: 'scale', label: 'Scale, %', type: 'number', style: true, unit: '%', min: 1, max: 5000 },
      { name: 'left', label: 'Left, px', type: 'number', style: true, unit: 'px', min: -5000, max: 5000 },
      { name: 'top', label: 'Top, px', type: 'number', style: true, unit: 'px', min: -5000, max: 5000 },
      { name: 'media', label: 'Shown', type: 'select', style: true, values: { '': 'Default (screen and print)', 'screen, print': 'On screen and in print', print: 'In print only', screen: 'On screen only' } }
    ],
    footnote: [
      { name: 'nr', label: 'Number or mark', type: 'text', hint: 'empty: numbered automatically; a number also sets where the numbering goes on' },
      { name: 'noref', label: 'Reference', type: 'flag', text: ' no reference mark in the text' }
    ],
    'page-number': [
      { name: 'of', label: 'Of the element with the id', type: 'text', hint: 'the number of the page that element is on' }
    ]
  };

  /** The PD4ML tag an element of the editing area is, as a key of TAGS; null for other elements. */
  function tagKey(node) {
    var name = node && node.nodeType === 1 ? node.nodeName.toLowerCase() : '';
    return name.indexOf('pd4ml-') === 0 && TAG_OPTIONS[name.slice(6)] ? name.slice(6) : null;
  }

  /** The declarations of a style attribute, in their order: [[name, value], ...]. */
  function declarations(style) {
    return String(style || '').split(';').map(function (part) {
      var colon = part.indexOf(':');
      return colon > 0 ? [part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim()] : null;
    }).filter(Boolean);
  }

  // outline icons on a 24 grid, drawn in the colour of the toolbar
  function icon(shapes) {
    return '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><g fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round">' + shapes + '</g></svg>';
  }

  var PAGE = '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>';
  var ICONS = {
    // the PD4ML mark - a blue 4 in grey brackets - redrawn from the site's icon; the brackets are
    // darker than the logo's (#b7b7b7), which fade on a light toolbar at this size
    'pd4ml-mark': '<svg viewBox="0 0 235 235" xmlns="http://www.w3.org/2000/svg">' +
      '<path fill="#7a7a7a" d="M17 5H70V29H44V203H70V229H17ZM218 5H166V29H191V203H166V229H218Z"/>' +
      '<path fill="#4583c8" d="M79 31H107V118H129V71H157V118H163V143H157V201H129V143H93A14 14 0 0 1 79 129Z"/></svg>',
    // convert: a page with an arrow down - the document comes out as a file
    'pd4ml-convert': icon(PAGE + '<path d="M12 11v6.5"/><path d="M9 15l3 3 3-3"/>'),
    // open a saved template: a page with an arrow up
    'pd4ml-open': icon(PAGE + '<path d="M12 18v-6.5"/><path d="M9 14l3-3 3 3"/>'),
    // output options: three sliders
    'pd4ml-options': icon('<path d="M3 6h9.5M17.5 6H21M3 12h2.5M10.5 12H21M3 18h11.5M19.5 18H21"/>' +
      '<circle cx="15" cy="6" r="2.5"/><circle cx="8" cy="12" r="2.5"/><circle cx="17" cy="18" r="2.5"/>'),
    // preview: a page under a magnifying glass
    'pd4ml-preview': icon('<path d="M11 21H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h8l5 5v2.5"/><path d="M14 3v5h5"/>' +
      '<circle cx="15.5" cy="16" r="3.5"/><path d="M18.2 18.7L21 21.5"/>')
  };
  Object.keys(ICONS).forEach(function (name) {
    Jodit.modules.Icon.set(name, ICONS[name]);
  });

  function merge(base, extra) {
    var out = {};
    Object.keys(base).forEach(function (k) {
      out[k] = base[k] && typeof base[k] === 'object' ? merge(base[k], {}) : base[k];
    });
    Object.keys(extra || {}).forEach(function (k) {
      if (!(k in base)) {
        return;
      }
      out[k] = base[k] && typeof base[k] === 'object' ? merge(base[k], extra[k] || {}) : extra[k];
    });
    return out;
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') {
        node.textContent = attrs[k];
      } else if (k in node && k !== 'list' && k !== 'form') {
        node[k] = attrs[k];
      } else {
        node.setAttribute(k, attrs[k]);
      }
    });
    (children || []).forEach(function (c) {
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  /** The state and the actions of the plugin for one editor: `editor.pd4ml`. */
  function Pd4ml(editor) {
    this.editor = editor;
    this.config = Object.assign({ endpoint: '/api', options: {}, storageKey: 'pd4ml-jodit', fetchOptions: {}, matchEditorFont: true, matchEditorStyles: true, fonts: true }, editor.o.pd4ml || {});
    var stored = {};
    if (this.config.storageKey) {
      try {
        stored = JSON.parse(global.localStorage.getItem(this.config.storageKey) || '{}') || {};
      } catch (e) {
        stored = {};
      }
    }
    this.options = merge(merge(DEFAULT_OPTIONS, this.config.options), stored);
    this.busy = false;
  }

  Pd4ml.prototype.getOptions = function () {
    return merge(this.options, {});
  };

  Pd4ml.prototype.setOptions = function (options) {
    this.options = merge(this.options, options);
    if (this.config.storageKey) {
      try {
        global.localStorage.setItem(this.config.storageKey, JSON.stringify(this.options));
      } catch (e) {
        // no storage (private mode): the options live as long as the page
      }
    }
  };

  /** The document as PD4ML gets it: the editor's HTML without the editor's own attributes. */
  Pd4ml.prototype.html = function () {
    return String(this.editor.value).replace(/<pd4ml-[a-z-]+\b[^>]*>/g, function (tag) {
      return tag.replace(/\s+contenteditable=("[^"]*"|'[^']*'|[^\s>]+)/g, '');
    });
  };

  // what system-ui is on Windows, macOS and the usual Linux desktops; the server uses the first it has
  var SYSTEM_UI_FONTS = '"Segoe UI", "SF Pro Text", "Helvetica Neue", Roboto, Ubuntu, Cantarell, "Noto Sans", "DejaVu Sans", "Liberation Sans"';

  /**
   * The default styles of the document: the font of the editing area (family, size, line height,
   * colour) and, with matchEditorStyles, the spacing and table look of its elements, so that the
   * converted document reads as it does in the editor. A style of the document itself goes
   * first. Empty with the option matchEditorFont: false.
   */
  Pd4ml.prototype.css = function () {
    if (this.config.matchEditorFont === false || !this.editor.editor || !global.getComputedStyle) {
      return '';
    }
    var style = global.getComputedStyle(this.editor.editor);
    var rules = ['font-family', 'font-size', 'line-height', 'color'].map(function (name) {
      var value = style.getPropertyValue(name);
      if (name === 'font-family') {
        // the browser's names for "the font of the system" are not font names: the fonts they stand for
        value = value.replace(/(^|,)\s*(system-ui|-apple-system|BlinkMacSystemFont|ui-sans-serif)\s*(?=,|$)/gi, function (m, comma) {
          return comma + (comma ? ' ' : '') + SYSTEM_UI_FONTS;
        });
      }
      return value && value !== 'normal' ? name + ': ' + value : '';
    }).filter(Boolean);
    var css = rules.length ? ['body { ' + rules.join('; ') + ' }'] : [];
    if (this.config.matchEditorStyles !== false) {
      css = css.concat(this.elementStyles());
    }
    return css.join('\n');
  };

  /**
   * The spacing of paragraphs, headings and lists and the look of tables in the editing area, as
   * style rules: read from sample elements laid out beside it under the editor's own style sheets
   * (the document being edited is not touched).
   */
  Pd4ml.prototype.elementStyles = function () {
    var area = this.editor.editor;
    var doc = area.ownerDocument;
    var view = doc.defaultView || global;
    if (!area.parentNode || !view.getComputedStyle) {
      return [];
    }
    var probe = doc.createElement('div');
    probe.className = area.className;
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;left:-20000px;top:0;height:auto;min-height:0;' +
      'box-sizing:border-box;width:' + (area.clientWidth || 800) + 'px';
    // each sample between two paragraphs: rules for a first or a last child do not show
    var samples = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'table'];
    probe.innerHTML = '<p>x</p>' + samples.map(function (tag) {
      if (tag === 'table') {
        return '<table><thead><tr><th>x</th><th>x</th></tr></thead><tbody><tr><td>x</td><td>x</td></tr><tr><td>x</td><td>x</td></tr></tbody></table>';
      }
      if (tag === 'ul' || tag === 'ol') {
        return '<' + tag + '><li>x</li><li>x</li><li>x</li></' + tag + '>';
      }
      return tag === 'hr' ? '<hr>' : '<' + tag + '>x</' + tag + '>';
    }).join('<p>x</p>') + '<p>x <a href="#">x</a></p>';
    area.parentNode.appendChild(probe);
    var rules = [];
    try {
      var read = function (selector, names) {
        var node = probe.querySelector(selector);
        if (!node) {
          return {};
        }
        var style = view.getComputedStyle(node);
        var found = {};
        names.forEach(function (name) { found[name] = style.getPropertyValue(name); });
        return found;
      };
      var rule = function (selector, found, skip) {
        var parts = Object.keys(found).filter(function (name) {
          return found[name] !== '' && !(skip && skip(name, found[name]));
        }).map(function (name) { return name + ': ' + found[name]; });
        if (parts.length) {
          rules.push(selector + ' { ' + parts.join('; ') + ' }');
        }
      };
      var clear = function (name, value) {
        return (name === 'background-color' && /^(transparent|rgba\(0, 0, 0, 0\))$/.test(value));
      };
      var margins = ['margin-top', 'margin-bottom'];
      var sides = ['top', 'right', 'bottom', 'left'];
      var box = function (prefix, suffix) { return sides.map(function (side) { return prefix + '-' + side + (suffix || ''); }); };
      var borders = box('border', '-width').concat(box('border', '-style'), box('border', '-color'));

      rule('p', read('p:nth-of-type(2)', margins));
      ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].forEach(function (tag) {
        rule(tag, read(tag, margins.concat(['font-size', 'font-weight', 'line-height'])));
      });
      ['ul', 'ol'].forEach(function (tag) {
        rule(tag, read(tag, margins.concat(['padding-left', 'list-style-type'])));
        rule(tag + ' li', read(tag + ' > li:nth-child(2)', margins));
      });
      rule('blockquote', read('blockquote', margins.concat(['margin-left', 'margin-right'], box('padding'), box('border', '-width'), box('border', '-style'), box('border', '-color'), ['background-color', 'color', 'font-style'])), clear);
      rule('pre', read('pre', margins.concat(box('padding'), ['font-family', 'font-size', 'background-color'])), clear);
      rule('hr', read('hr', margins.concat(borders)));
      // (not for the table of contents PD4ML generates: a table of links with a look of its own)
      rule('a:not(.ptoc-link)', read('a', ['color', 'text-decoration-line']));

      var table = probe.querySelector('table');
      var found = read('table', margins.concat(['border-collapse', 'border-spacing'], borders));
      // a table as wide as the text column is one of width 100%, whatever the pixels say
      var inner = probe.clientWidth - parseFloat(view.getComputedStyle(probe).paddingLeft || 0) - parseFloat(view.getComputedStyle(probe).paddingRight || 0);
      if (table && Math.abs(table.offsetWidth - inner) <= 2) {
        found.width = '100%';
      }
      rule('table', found);
      var cell = box('padding').concat(borders, ['vertical-align', 'background-color', 'text-align', 'font-weight']);
      rule('td:not([class^="ptoc-"])', read('tbody tr:nth-child(1) td:nth-child(1)', cell), clear);
      rule('th', read('thead th:nth-child(1)', cell), clear);
    } finally {
      area.parentNode.removeChild(probe);
    }
    return rules;
  };

  /** A font family as the value of the editor's font list: a CSS font-family. */
  function fontValue(name) {
    return "'" + name.replace(/['\\]/g, '') + "'";
  }

  /**
   * Adds the font families PD4ML has (GET <endpoint>/fonts) to the editor's font list, in
   * alphabetical order with the editor's own. They show in the editing area when the browser's
   * machine has them too - PD4ML and the browser on one machine: always.
   * @returns {Promise<string[]>} the families added
   */
  Pd4ml.prototype.loadFonts = function () {
    var editor = this.editor;
    var init = Object.assign({}, this.config.fetchOptions, { method: 'GET' });
    return global.fetch(this.config.endpoint.replace(/\/+$/, '') + '/fonts', init).then(function (response) {
      return response.ok ? response.json() : { fonts: [] };
    }).then(function (result) {
      var control = editor.o.controls && editor.o.controls.font;
      var names = (result && result.fonts) || [];
      if (!control || !control.list || names.length === 0) {
        return [];
      }
      var entries = [];   // [value, label]
      var have = {};
      Object.keys(control.list).forEach(function (value) {
        if (value !== '') {
          entries.push([value, control.list[value]]);
          have[String(control.list[value]).toLowerCase()] = true;
        }
      });
      var added = [];
      names.forEach(function (name) {
        if (!have[name.toLowerCase()]) {
          have[name.toLowerCase()] = true;
          entries.push([fontValue(name), name]);
          added.push(name);
        }
      });
      entries.sort(function (a, b) { return String(a[1]).localeCompare(String(b[1]), 'en', { sensitivity: 'base' }); });
      // the list object itself is refilled: the toolbar button made from it keeps reading it
      // (it is Jodit's own, so the other editors of the page get the fonts too)
      var first = control.list[''] || 'Default';
      Object.keys(control.list).forEach(function (value) { delete control.list[value]; });
      control.list[''] = first;
      entries.forEach(function (e) { control.list[e[0]] = e[1]; });
      if (control.data) {
        delete control.data.cacheListSet;     // (Jodit's set of the list's keys: the old list's)
      }
      editor.e.fire('pd4mlFonts', added);
      return added;
    }).catch(function () { return []; });
  };

  var fontWidths = {};
  /** Has the browser this font? Its text is as wide as none of the generic fonts' then. */
  function hasFont(name) {
    var key = name.toLowerCase();
    if (fontWidths[key] === undefined) {
      try {
        var context = document.createElement('canvas').getContext('2d');
        var width = function (family) {
          context.font = '72px ' + family;
          return context.measureText('mmwwlliiQ@0123 abcdefghij').width;
        };
        var quoted = '"' + name.replace(/["\\]/g, '') + '"';
        fontWidths[key] = ['monospace', 'serif', 'sans-serif'].some(function (generic) {
          return width(quoted + ', ' + generic) !== width(generic);
        });
      } catch (e) {
        fontWidths[key] = false;
      }
    }
    return fontWidths[key];
  }

  function firstFamily(value) {
    return String(value).split(',')[0].replace(/["']/g, '').trim().toLowerCase();
  }

  /**
   * The entry of the font list for a font-family as the browser computes it ("a, b, sans-serif"):
   * the first of its fonts the browser has, when the list has it. Undefined when there is none.
   */
  Pd4ml.prototype.fontEntry = function (computed) {
    var list = (this.editor.o.controls.font || {}).list || {};
    var keys = {};
    Object.keys(list).forEach(function (value) {
      if (value !== '' && keys[firstFamily(value)] === undefined) {
        keys[firstFamily(value)] = value;
      }
    });
    var stack = String(computed).replace(/(^|,)\s*(system-ui|-apple-system|BlinkMacSystemFont|ui-sans-serif)\s*(?=,|$)/gi,
      function (all, comma) { return comma + SYSTEM_UI_FONTS; });
    var families = stack.split(',').map(function (f) { return f.replace(/["']/g, '').trim(); }).filter(Boolean);
    for (var i = 0; i < families.length; i++) {
      if (/^(serif|sans-serif|monospace|cursive|fantasy|emoji|math)$/i.test(families[i])) {
        return undefined;
      }
      if (hasFont(families[i])) {
        return keys[families[i].toLowerCase()];     // (the font the text is shown in: that one or none)
      }
    }
    return undefined;
  };

  /**
   * The font list follows the cursor: its entry of the font the text there is shown in is the
   * chosen one - also for text in the editor's default font - and is in view when the list opens.
   */
  Pd4ml.prototype.trackFont = function () {
    var self = this;
    var editor = this.editor;
    var control = editor.o.controls && editor.o.controls.font;
    if (!control || !control.list) {
      return;
    }
    if (!control.pd4mlValue) {
      var original = control.value;
      control.pd4mlValue = true;
      control.value = function (jodit, button) {
        var pd4ml = jodit.pd4ml;
        if (pd4ml && pd4ml.config.fonts !== false) {
          try {
            var current = jodit.s.current();
            var box = current && (current.nodeType === 1 ? current : current.parentElement);
            if (box && jodit.editor.contains(box)) {
              var entry = pd4ml.fontEntry(global.getComputedStyle(box).fontFamily);
              if (entry !== undefined) {
                return entry;
              }
            }
          } catch (e) {
            // (Jodit's own answer)
          }
        }
        return original ? original.call(this, jodit, button) : undefined;
      };
    }
    editor.e.on('afterOpenPopup', function (popup) {
      var box = popup && popup.container;
      var show = function () {
        var chosen = box && box.querySelector('[data-style]') && box.querySelector('[aria-pressed="true"]');
        if (chosen && chosen.scrollIntoView) {
          chosen.scrollIntoView({ block: 'center' });
        }
      };
      show();
      global.setTimeout(show, 0);        // (once more, when the list has its place on the page)
    });
  };

  Pd4ml.prototype.post = function (path, body) {
    // a file goes as it is, anything else as JSON
    var file = global.Blob && body instanceof global.Blob;
    var init = Object.assign({}, this.config.fetchOptions, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': file ? 'application/octet-stream' : 'application/json' }, (this.config.fetchOptions || {}).headers || {}),
      body: file ? body : JSON.stringify(body)
    });
    return global.fetch(this.config.endpoint.replace(/\/+$/, '') + path, init).then(function (response) {
      if (response.ok) {
        return response;
      }
      return response.json().then(
        function (j) { throw new Error(j && j.error || 'HTTP ' + response.status); },
        function () { throw new Error('HTTP ' + response.status); }
      );
    });
  };

  /** One action at a time; errors go to the editor's message area. */
  Pd4ml.prototype.guard = function (label, action) {
    var self = this;
    var editor = this.editor;
    if (this.busy) {
      editor.message.info('PD4ML is still working on the previous request');
      return Promise.resolve();
    }
    this.busy = true;
    editor.message.info(label, 2000);
    return action().then(
      function (result) { self.busy = false; return result; },
      function (error) {
        self.busy = false;
        editor.message.error('PD4ML: ' + error.message, 8000);
        editor.e.fire('pd4mlError', error);
      }
    );
  };

  /** Converts the document and hands the result to the browser as a download. */
  Pd4ml.prototype.convert = function (format) {
    var self = this;
    format = FORMATS[format] ? format : 'pdf';
    return this.guard('Converting to ' + FORMATS[format].replace(/ \(.*/, '') + '...', function () {
      return self.post('/convert', { html: self.html(), css: self.css(), format: format, options: self.options }).then(function (response) {
        var name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '');
        var pages = response.headers.get('X-PD4ML-Pages');
        var evaluation = response.headers.get('X-PD4ML-Evaluation') === '1';
        return response.blob().then(function (blob) {
          var result = { format: format, blob: blob, fileName: name ? name[1] : 'document.' + format, pages: pages ? Number(pages) : null, evaluation: evaluation };
          // a listener that returns false takes the document over (upload it, open it, ...)
          if (self.editor.e.fire('pd4mlConverted', result) !== false) {
            self.download(blob, result.fileName);
          }
          self.editor.message.success(result.fileName + (result.pages ? ': ' + result.pages + (result.pages === 1 ? ' page' : ' pages') : '')
            + (evaluation ? ' (PD4ML evaluation mode)' : ''), 5000);
          return result;
        });
      });
    });
  };

  Pd4ml.prototype.download = function (blob, name) {
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: name, style: 'display:none' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  };

  /**
   * Saves the document as an HTML template: a ZIP archive with index.html, the images and style
   * sheets it refers to, the editor's default look and the output options. loadTemplate() reads
   * it back; unpacked, it is a document PD4ML converts as it is.
   */
  Pd4ml.prototype.exportTemplate = function () {
    var self = this;
    return this.guard('Saving the HTML template...', function () {
      return self.post('/template/export', { html: self.html(), css: self.css(), options: self.options }).then(function (response) {
        var name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '');
        var warnings = [];
        try {
          warnings = JSON.parse(decodeURIComponent(response.headers.get('X-PD4ML-Warnings') || '[]'));
        } catch (e) {
          // (no list)
        }
        return response.blob().then(function (blob) {
          var result = { format: 'template', blob: blob, fileName: name ? name[1] : 'template.zip', files: Number(response.headers.get('X-PD4ML-Files') || 0), warnings: warnings };
          if (self.editor.e.fire('pd4mlConverted', result) !== false) {
            self.download(blob, result.fileName);
          }
          if (warnings.length) {
            self.editor.message.info(result.fileName + ': ' + warnings.length + (warnings.length === 1 ? ' reference was' : ' references were') + ' left as a link. ' + warnings[0], 9000);
          } else {
            self.editor.message.success(result.fileName + ': ' + result.files + ' files', 5000);
          }
          return result;
        });
      });
    });
  };

  /** A document for the editing area: the tags shown as one piece get their mark back. */
  Pd4ml.prototype.setHtml = function (html) {
    var atoms = Object.keys(TAGS).filter(function (key) { return /contenteditable="false"/.test(TAGS[key].html || ''); })
      .map(function (key) { return 'pd4ml-' + key; });
    this.editor.value = String(html).replace(/<(pd4ml-[a-z-]+)\b([^>]*)>/g, function (tag, name, rest) {
      return atoms.indexOf(name) < 0 || /\scontenteditable\s*=/.test(rest) ? tag : '<' + name + rest + ' contenteditable="false">';
    });
  };

  /**
   * Opens a saved template in the editor: a ZIP archive of exportTemplate() or an HTML file. The
   * document replaces the one being edited (the editor's undo brings that back); output options
   * saved with the template become the current ones. Without a file a file dialog is shown.
   */
  Pd4ml.prototype.loadTemplate = function (file) {
    var self = this;
    if (!file) {
      var input = el('input', { type: 'file', accept: '.zip,.html,.htm,application/zip,text/html', style: 'display:none' });
      input.addEventListener('change', function () {
        var chosen = input.files && input.files[0];
        input.remove();
        if (chosen) {
          self.loadTemplate(chosen);
        }
      });
      document.body.appendChild(input);
      input.click();
      return Promise.resolve();
    }
    return this.guard('Opening ' + (file.name || 'the template') + '...', function () {
      return self.post('/template/import', file).then(function (response) { return response.json(); }).then(function (template) {
        return self.applyTemplate(template, file.name);
      });
    });
  };

  /** Puts a template ({ html, options, warnings }) into the editor; `name` is for the note. */
  Pd4ml.prototype.applyTemplate = function (template, name) {
    if (this.editor.e.fire('pd4mlTemplate', template) === false) {
      return template;                // a listener took it over
    }
    this.setHtml(template.html);
    if (template.options) {
      this.options = merge(DEFAULT_OPTIONS, {});
      this.setOptions(template.options);
    }
    var note = (name || 'Template') + ' opened' + (template.options ? ', with its output options' : '');
    if (template.warnings && template.warnings.length) {
      this.editor.message.info(note + '. ' + template.warnings[0], 9000);
    } else {
      this.editor.message.success(note, 5000);
    }
    return template;
  };

  /**
   * Opens a template kept on the server: `path` is relative to the server's templates folder
   * and names a .zip archive, an .html file or a folder with an index.html.
   */
  Pd4ml.prototype.openTemplate = function (path) {
    var self = this;
    return this.guard('Opening ' + path + '...', function () {
      var init = Object.assign({}, self.config.fetchOptions, { method: 'GET' });
      return global.fetch(self.config.endpoint.replace(/\/+$/, '') + '/template/load?path=' + encodeURIComponent(path), init).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok) {
            throw new Error(data && data.error || ('The server answered ' + response.status));
          }
          return self.applyTemplate(data, data.name || path);
        });
      });
    });
  };

  /** Shows the pages as PD4ML lays them out. */
  Pd4ml.prototype.preview = function () {
    var self = this;
    return this.guard('Rendering the preview...', function () {
      return self.post('/preview', { html: self.html(), css: self.css(), options: self.options }).then(function (response) {
        return response.json();
      }).then(function (data) {
        var pages = el('div', { className: 'pd4ml-preview' }, data.pages.map(function (src, i) {
          return el('figure', {}, [el('img', { src: src, alt: 'Page ' + (i + 1) }), el('figcaption', { text: 'Page ' + (i + 1) + ' of ' + data.total })]);
        }));
        if (data.total > data.pages.length) {
          pages.appendChild(el('p', { className: 'pd4ml-preview__more', text: 'The first ' + data.pages.length + ' of ' + data.total + ' pages are shown.' }));
        }
        self.dialog('Preview: ' + data.total + (data.total === 1 ? ' page' : ' pages') + (data.evaluation ? ' (PD4ML evaluation mode)' : ''), pages, null, 900, 900);
        return data;
      });
    });
  };

  /** A dialog of at most width x height, centred in the window. */
  Pd4ml.prototype.dialog = function (title, content, footer, width, height) {
    var dialog = typeof this.editor.dlg === 'function' ? this.editor.dlg() : new Jodit.modules.Dialog();
    dialog.setHeader(title);
    dialog.setContent(content);
    if (footer) {
      dialog.setFooter(footer);
    }
    width = Math.min(width, global.innerWidth - 40);
    dialog.setSize(width, Math.min(height, global.innerHeight - 40));
    dialog.open();
    // a form is shown whole: the dialog grows by what would scroll, as far as the window lets it
    var area = footer && dialog.container && dialog.container.querySelector('.jodit-dialog__content');
    if (area && area.scrollHeight > area.clientHeight) {
      var panel = dialog.container.querySelector('.jodit-dialog__panel');
      var now = panel ? panel.getBoundingClientRect().height : height;
      dialog.setSize(width, Math.min(Math.ceil(now + area.scrollHeight - area.clientHeight + 1), global.innerHeight - 40));
    }
    if (typeof dialog.setPosition === 'function') {
      dialog.setPosition();
    }
    return dialog;
  };

  /** The options of a tag of the document as the dialog shows them: { name: value }, '' for what is not set. */
  Pd4ml.prototype.getTagOptions = function (element) {
    var fields = TAG_OPTIONS[tagKey(element)] || [];
    var style = {};
    declarations(element.getAttribute('style')).forEach(function (d) { style[d[0]] = d[1]; });
    var values = {};
    fields.forEach(function (f) {
      if (f.type === 'flag') {
        values[f.name] = element.hasAttribute(f.name);
      } else if (f.style) {
        var raw = style[f.name] === undefined ? '' : style[f.name];
        values[f.name] = f.unit ? raw.replace(/\s*(%|px|deg)$/i, '') : raw.replace(/\s*,\s*/g, ', ');
      } else {
        values[f.name] = element.getAttribute(f.name) || '';
      }
    });
    return values;
  };

  /** Sets options of a tag of the document; '' (or false for a flag) takes one away. */
  Pd4ml.prototype.setTagOptions = function (element, values) {
    var fields = TAG_OPTIONS[tagKey(element)] || [];
    var style = declarations(element.getAttribute('style'));
    var styled = false;
    fields.forEach(function (f) {
      if (!(f.name in values)) {
        return;
      }
      var value = values[f.name];
      if (f.type === 'flag') {
        if (value) {
          element.setAttribute(f.name, '');
        } else {
          element.removeAttribute(f.name);
        }
        return;
      }
      value = String(value === null || value === undefined ? '' : value).trim();
      if (f.type === 'number' && value !== '') {
        var n = Number(value);
        if (!isFinite(n)) {
          return;                       // not a number: what the tag has stays
        }
        // (a field with "auto": any negative number is that)
        value = f.auto !== undefined && n < 0 ? String(f.auto) : String(Math.min(f.max, Math.max(f.min, n)));
      }
      if (!f.style) {
        if (value === '') {
          element.removeAttribute(f.name);
        } else {
          element.setAttribute(f.name, value);
        }
        return;
      }
      styled = true;
      style = style.filter(function (d) { return d[0] !== f.name; });
      if (value !== '') {
        style.push([f.name, value + (f.unit && !/[a-z%]$/i.test(value) ? f.unit : '')]);
      }
    });
    if (styled) {
      if (style.length) {
        element.setAttribute('style', style.map(function (d) { return d[0] + ': ' + d[1] + ';'; }).join(' '));
      } else {
        element.removeAttribute('style');
      }
    }
    this.changed();
  };

  /** The document was changed in place: the editor's value and its undo history follow. */
  Pd4ml.prototype.changed = function () {
    var editor = this.editor;
    if (typeof editor.synchronizeValues === 'function') {
      editor.synchronizeValues();
    }
    editor.e.fire('change');
  };

  /**
   * A number field with an "auto" box beside it (named <name>Auto): ticked, the number is
   * not asked for. A negative value is "auto".
   */
  function autoNumber(name, value, min, max) {
    var auto = value !== '' && value !== null && value !== undefined && Number(value) < 0;
    var input = el('input', { type: 'number', name: name, value: auto ? '' : String(value === null || value === undefined ? '' : value), min: String(min), max: String(max), step: 'any', disabled: auto });
    var box = el('input', { type: 'checkbox', name: name + 'Auto', checked: auto });
    box.addEventListener('change', function () {
      input.disabled = box.checked;
      if (!box.checked && input.value === '') {
        input.value = '30';
      }
    });
    return el('span', { className: 'pd4ml-options__auto' }, [input, el('span', {}, [box, ' auto'])]);
  }

  /** The options dialog of a tag of the document: what the "..." of the tag opens. */
  Pd4ml.prototype.openTagOptions = function (element) {
    var self = this;
    var key = tagKey(element);
    if (!key) {
      return null;
    }
    var values = this.getTagOptions(element);
    var form = el('form', { className: 'pd4ml-options pd4ml-tag-options' }, [el('fieldset', {}, TAG_OPTIONS[key].map(function (f) {
      var control;
      var current = values[f.name];
      if (f.type === 'select') {
        var keys = Object.keys(f.values);
        // a value written by hand that the list does not have is kept as it is
        var known = keys.some(function (k) { return k.toLowerCase() === String(current).toLowerCase(); });
        control = el('select', { name: f.name }, (known ? [] : [el('option', { value: current, text: current, selected: true })]).concat(keys.map(function (k) {
          return el('option', { value: k, text: f.values[k], selected: known && k.toLowerCase() === String(current).toLowerCase() });
        })));
      } else if (f.type === 'flag') {
        control = el('span', {}, [el('input', { type: 'checkbox', name: f.name, checked: !!current }), f.text || '']);
      } else if (f.type === 'number' && f.auto !== undefined) {
        control = autoNumber(f.name, current, f.min, f.max);
      } else if (f.type === 'number') {
        control = el('input', { type: 'number', name: f.name, value: current, min: String(f.min), max: String(f.max), step: 'any' });
      } else {
        control = el('input', { type: 'text', name: f.name, value: current });
      }
      return el('label', { className: 'pd4ml-options__field' }, [el('span', { text: f.label }), control].concat(f.hint ? [el('small', { text: f.hint })] : []));
    }))]);
    var dialog;
    var save = el('button', { type: 'button', className: 'pd4ml-options__button pd4ml-options__button--primary', text: 'Apply' });
    var remove = el('button', { type: 'button', className: 'pd4ml-options__button pd4ml-options__button--danger', text: 'Remove the tag' });
    var cancel = el('button', { type: 'button', className: 'pd4ml-options__button', text: 'Cancel' });
    save.addEventListener('click', function () {
      var read = {};
      TAG_OPTIONS[key].forEach(function (f) {
        var control = form.elements[f.name];
        read[f.name] = f.type === 'flag' ? control.checked : control.value;
        if (f.auto !== undefined && form.elements[f.name + 'Auto'].checked) {
          read[f.name] = String(f.auto);
        }
      });
      self.setTagOptions(element, read);
      dialog.close();
    });
    remove.addEventListener('click', function () {
      if (element.parentNode) {
        element.parentNode.removeChild(element);
        self.changed();
      }
      dialog.close();
    });
    cancel.addEventListener('click', function () { dialog.close(); });
    form.addEventListener('submit', function (e) { e.preventDefault(); save.click(); });
    dialog = this.dialog('PD4ML ' + TAGS[key].title.replace(/ \(.*/, '').toLowerCase(), form,
      el('div', { className: 'pd4ml-options__buttons' }, [remove, cancel, save]), 460, 158 + 40 * TAG_OPTIONS[key].length + 34 * TAG_OPTIONS[key].filter(function (f) { return f.hint; }).length);
    return dialog;
  };

  /**
   * Whether a mouse event is on the "..." a tag shows in the editing area (drawn by the style
   * sheet at the top right of a block tag, at the end of an inline one).
   */
  function onDots(element, event) {
    var block = TAGS[tagKey(element)].block;
    if (block) {
      var box = element.getBoundingClientRect();
      return event.clientX >= box.right - 30 && event.clientX <= box.right + 2 && event.clientY >= box.top - 12 && event.clientY <= box.top + 24;
    }
    var rects = element.getClientRects();
    var last = rects[rects.length - 1];
    return !!last && event.clientX >= last.right - 20 && event.clientX <= last.right + 2 && event.clientY >= last.top - 2 && event.clientY <= last.bottom + 2;
  }

  /** The "..." of the tags, and a double click on a tag, open its options. */
  Pd4ml.prototype.watchTags = function () {
    var self = this;
    var area = this.editor.editor;
    if (!area || area.pd4mlWatched) {
      return;
    }
    area.pd4mlWatched = true;
    var tagAt = function (event) {
      var node = event.target;
      while (node && node !== area && !tagKey(node)) {
        node = node.parentNode;
      }
      return node && node !== area ? node : null;
    };
    area.addEventListener('mousedown', function (event) {
      var tag = tagAt(event);
      if (tag && onDots(tag, event)) {
        event.preventDefault();          // the cursor stays where it is
      }
    });
    area.addEventListener('click', function (event) {
      var tag = tagAt(event);
      if (tag && onDots(tag, event)) {
        event.preventDefault();
        event.stopPropagation();
        self.openTagOptions(tag);
      }
    });
    area.addEventListener('dblclick', function (event) {
      var tag = tagAt(event);
      // (in a tag with a text of its own a double click selects a word)
      if (tag && tag.getAttribute('contenteditable') === 'false') {
        event.preventDefault();
        self.openTagOptions(tag);
      }
    });
  };

  /** Inserts a tag of TAGS at the cursor. */
  Pd4ml.prototype.insertTag = function (key) {
    var tag = TAGS[key];
    var editor = this.editor;
    if (!tag) {
      return;
    }
    if (tag.text) {
      editor.s.insertHTML(tag.text);
    } else if (tag.wrap && !editor.s.isCollapsed()) {
      // the selected text becomes the content of the tag
      var holder = el('div', {});
      holder.innerHTML = tag.html;
      holder.firstChild.textContent = editor.s.range.toString();
      editor.s.insertHTML(holder.innerHTML);
    } else if (tag.block) {
      this.insertBlock(tag.html);
    } else {
      editor.s.insertHTML(tag.html);
    }
    editor.synchronizeValues();
  };

  /**
   * A block-level tag goes after the paragraph (or table, list ...) the cursor is in, not into
   * it; the cursor moves on to the block that follows, which is a new paragraph when there is none.
   */
  Pd4ml.prototype.insertBlock = function (html) {
    var editor = this.editor;
    var root = editor.editor;
    var create = editor.createInside;
    var top = editor.s.current();
    while (top && top !== root && top.parentNode !== root) {
      top = top.parentNode;
    }
    var holder = create.element('div');
    holder.innerHTML = html;
    var node = holder.firstChild;
    root.insertBefore(node, top && top !== root ? top.nextSibling : null);
    var next = node.nextSibling;
    if (!next || next.nodeType !== 1 || /^pd4ml-/i.test(next.nodeName)) {
      next = create.element('p');
      next.appendChild(create.element('br'));
      root.insertBefore(next, node.nextSibling);
    }
    editor.s.setCursorIn(next, true);
  };

  /** The output options dialog. */
  Pd4ml.prototype.openOptions = function () {
    var self = this;
    var o = this.getOptions();
    function field(label, control, hint) {
      return el('label', { className: 'pd4ml-options__field' }, [el('span', { text: label }), control].concat(hint ? [el('small', { text: hint })] : []));
    }
    function select(name, values, current) {
      var keys = Array.isArray(values) ? values : Object.keys(values);
      return el('select', { name: name }, keys.map(function (k) {
        return el('option', { value: k, text: Array.isArray(values) ? k : values[k], selected: k === current });
      }));
    }
    function num(name, value, min, max) {
      return el('input', { type: 'number', name: name, value: String(value), min: String(min), max: String(max), step: '1' });
    }
    function cols(fields) {
      return el('div', { className: 'pd4ml-options__cols' }, fields);
    }
    function margin(name, value, side) {
      var input = num(name, value, 0, 100);
      input.title = side + ' margin, mm';
      input.setAttribute('aria-label', side + ' margin, mm');
      return input;
    }
    var htmlWidth = num('htmlWidth', o.htmlWidth, 0, 5000);
    htmlWidth.title = 'The width the page is laid out in before it is scaled to the paper; 0: the document\'s own width';
    var pdfSpec = select('pdfSpec', PDF_SPECS, o.pdfSpec);
    pdfSpec.title = 'PDF/A, PDF/UA and PDF/X need a PD4ML license that includes them';
    // two fields to a line: the dialog fits a low window (the lines fold in a narrow one)
    var form = el('form', { className: 'pd4ml-options pd4ml-options--compact' }, [
      el('fieldset', {}, [
        el('legend', { text: 'Page' }),
        cols([
          field('Size', select('pageSize', PAGE_SIZES, o.pageSize)),
          field('Orientation', select('landscape', { 'false': 'Portrait', 'true': 'Landscape' }, String(o.landscape)))
        ]),
        cols([
          field('Margins, mm', el('span', { className: 'pd4ml-options__row' }, [
            margin('marginLeft', o.margins.left, 'Left'), margin('marginTop', o.margins.top, 'Top'),
            margin('marginRight', o.margins.right, 'Right'), margin('marginBottom', o.margins.bottom, 'Bottom')
          ]), 'left, top, right, bottom'),
          field('HTML width', htmlWidth, 'px; 0: the document\'s own width')
        ])
      ]),
      el('fieldset', {}, [
        el('legend', { text: 'Document' }),
        cols([
          field('Title', el('input', { type: 'text', name: 'title', value: o.title })),
          field('Author', el('input', { type: 'text', name: 'author', value: o.author }))
        ]),
        cols([
          field('PDF flavour', pdfSpec),
          el('div', { className: 'pd4ml-options__checks' }, [
            el('label', {}, [el('input', { type: 'checkbox', name: 'bookmarks', checked: o.bookmarks }), ' Bookmarks from the headings (PDF)']),
            el('label', {}, [el('input', { type: 'checkbox', name: 'pageMarkers', checked: o.pageMarkers }), ' Page marks in Markdown'])
          ])
        ])
      ]),
      el('fieldset', {}, [
        el('legend', { text: 'Header and footer of every page' }),
        cols([
          field('Header HTML', el('textarea', { name: 'headerHtml', rows: 2, value: o.headerHtml })),
          field('Footer HTML', el('textarea', { name: 'footerHtml', rows: 2, value: o.footerHtml, placeholder: 'Page $[page] of $[total]' }))
        ]),
        cols([
          field('Height, px', autoNumber('headerHeight', o.headerHeight, 5, 400)),
          field('Height, px', autoNumber('footerHeight', o.footerHeight, 5, 400))
        ]),
        el('small', { className: 'pd4ml-options__note', text: '$[page], $[total] and $[title] are filled in on each page. Height "auto": as high as the content.' })
      ])
    ]);
    var dialog;
    function read() {
      var f = form.elements;
      return {
        pageSize: f.pageSize.value,
        landscape: f.landscape.value === 'true',
        margins: { left: Number(f.marginLeft.value), top: Number(f.marginTop.value), right: Number(f.marginRight.value), bottom: Number(f.marginBottom.value) },
        htmlWidth: Number(f.htmlWidth.value),
        title: f.title.value,
        author: f.author.value,
        pdfSpec: f.pdfSpec.value,
        bookmarks: f.bookmarks.checked,
        pageMarkers: f.pageMarkers.checked,
        headerHtml: f.headerHtml.value,
        headerHeight: f.headerHeightAuto.checked ? -1 : Number(f.headerHeight.value),
        footerHtml: f.footerHtml.value,
        footerHeight: f.footerHeightAuto.checked ? -1 : Number(f.footerHeight.value)
      };
    }
    var save = el('button', { type: 'button', className: 'pd4ml-options__button pd4ml-options__button--primary', text: 'Save' });
    var reset = el('button', { type: 'button', className: 'pd4ml-options__button', text: 'Defaults' });
    var cancel = el('button', { type: 'button', className: 'pd4ml-options__button', text: 'Cancel' });
    save.addEventListener('click', function () {
      self.setOptions(read());
      dialog.close();
      self.editor.message.success('PD4ML output options saved', 2500);
    });
    reset.addEventListener('click', function () {
      self.options = merge(DEFAULT_OPTIONS, self.config.options);
      self.setOptions({});
      dialog.close();
      self.openOptions();
    });
    cancel.addEventListener('click', function () { dialog.close(); });
    form.addEventListener('submit', function (e) { e.preventDefault(); save.click(); });
    dialog = this.dialog('PD4ML output options', form, el('div', { className: 'pd4ml-options__buttons' }, [reset, cancel, save]), 760, 470);
    return dialog;
  };

  // ---- toolbar entries ----

  function child(options) {
    var c = options && options.control || {};
    return c.args && c.args[0] !== undefined ? String(c.args[0]) : String(c.name || '');
  }

  var controls = Jodit.defaultOptions.controls;

  // a text button for every output format: pd4mlPdf, pd4mlDocx, pd4mlRtf, pd4mlMd, pd4mlPng
  var FORMAT_BUTTONS = Object.keys(FORMATS).map(function (format) {
    var name = 'pd4ml' + format.charAt(0).toUpperCase() + format.slice(1);
    controls[name] = {
      text: format.toUpperCase(),
      tooltip: 'Convert to ' + FORMATS[format] + ' with PD4ML',
      exec: function (editor) { return editor.pd4ml.convert(format); }
    };
    return name;
  });

  controls.pd4mlConvert = {
    // an icon button: PDF with a click, all the formats in its list
    icon: 'pd4ml-convert',
    tooltip: 'Convert to PDF with PD4ML (other formats: the list)',
    list: Object.assign({}, FORMATS, { template: 'HTML template (ZIP: the document, its images and styles)' }),
    exec: function (editor) { return editor.pd4ml.convert('pdf'); },
    childExec: function (editor, current, options) {
      var format = child(options);
      return format === 'template' ? editor.pd4ml.exportTemplate() : editor.pd4ml.convert(format);
    },
    childTemplate: function (editor, key, value) { return '<span class="pd4ml-list-item">' + value + '</span>'; }
  };

  controls.pd4mlOpen = {
    icon: 'pd4ml-open',
    tooltip: 'Open a saved HTML template (.zip or .html)',
    exec: function (editor) { return editor.pd4ml.loadTemplate(); }
  };

  controls.pd4mlPreview = {
    icon: 'pd4ml-preview',
    tooltip: 'Preview the pages (PD4ML)',
    exec: function (editor) { return editor.pd4ml.preview(); }
  };

  controls.pd4mlTags = {
    icon: 'pd4ml-mark',
    tooltip: 'Insert a PD4ML tag',
    list: Object.keys(TAGS).reduce(function (all, key) { all[key] = TAGS[key].title; return all; }, {}),
    childExec: function (editor, current, options) { editor.pd4ml.insertTag(child(options)); },
    childTemplate: function (editor, key, value) { return '<span class="pd4ml-list-item">' + value + '</span>'; }
  };

  controls.pd4mlOptions = {
    icon: 'pd4ml-options',
    tooltip: 'PD4ML output options: page, PDF flavour, header and footer',
    exec: function (editor) { editor.pd4ml.openOptions(); }
  };

  Jodit.plugins.add('pd4ml', {
    init: function (editor) {
      editor.pd4ml = new Pd4ml(editor);
      // the block-level tags stand between paragraphs: Jodit would wrap them into <p> as loose text
      var wrap = editor.o.wrapNodes;
      if (wrap && wrap.exclude) {
        var exclude = new Set(wrap.exclude);
        Object.keys(TAGS).forEach(function (key) {
          if (TAGS[key].block) {
            exclude.add('pd4ml-' + key);
          }
        });
        try {
          wrap.exclude = exclude;
        } catch (e) {
          exclude.forEach(function (name) { wrap.exclude.add(name); });
        }
      }
      // the fonts PD4ML has, in the editor's font list
      if (editor.pd4ml.config.fonts !== false) {
        editor.pd4ml.loadFonts();
        editor.pd4ml.trackFont();
      }
      // the "..." of the tags in the editing area
      if (editor.editor) {
        editor.pd4ml.watchTags();
      }
      editor.e.on('afterInit', function () { editor.pd4ml.watchTags(); });
      // Ctrl+Enter: a page break
      editor.registerCommand('pd4mlPageBreak', {
        hotkeys: ['ctrl+enter', 'cmd+enter'],
        exec: function () { editor.pd4ml.insertTag('page-break'); return false; }
      });
    },
    destruct: function (editor) {
      delete editor.pd4ml;
    }
  });

  // the default set and order; FORMAT_BUTTONS are there for a toolbar with a button a format
  var BUTTONS = ['pd4mlTags', 'pd4mlOptions', 'pd4mlOpen', 'pd4mlConvert', 'pd4mlPreview'];

  /**
   * A toolbar with the PD4ML entries added after the print button (at the end, if the list has
   * none). `buttons`: a Jodit button list; Jodit's default one if left out.
   */
  function withButtons(buttons) {
    var list = (buttons || Jodit.defaultOptions.buttons).slice();
    var at = list.indexOf('print');
    if (at < 0) {
      // Jodit's default list names groups, not buttons: print is the last one of "other"
      list.forEach(function (entry, i) {
        if (entry && entry.group === 'other') {
          at = i;
        }
      });
    }
    var added = ['|'].concat(BUTTONS);
    if (at < 0) {
      return list.concat(added);
    }
    if (typeof list[at + 1] === 'string' && !/^(\||\n|---)$/.test(list[at + 1])) {
      added.push('|');
    }
    return list.slice(0, at + 1).concat(added, list.slice(at + 1));
  }

  global.Pd4mlJodit = { FORMATS: FORMATS, TAGS: TAGS, TAG_OPTIONS: TAG_OPTIONS, PAGE_SIZES: PAGE_SIZES, PDF_SPECS: PDF_SPECS, DEFAULT_OPTIONS: DEFAULT_OPTIONS, BUTTONS: BUTTONS, FORMAT_BUTTONS: FORMAT_BUTTONS, withButtons: withButtons };
})(window);
