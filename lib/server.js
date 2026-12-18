'use strict';
// PD4ML + Jodit: the editor page, the plugin, and the conversion endpoints.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Converter } = require('./converter');
const { FORMATS, PAGE_SIZES, PDF_SPECS, DEFAULTS } = require('./convert');
const { exportTemplate, importTemplate, loadTemplate } = require('./template');

function list(value) {
  return String(value || '').split(',').map(s => s.trim()).filter(Boolean);
}

const ROOT = path.join(__dirname, '..');

/** `templates` of the folder the server is started in, when there is one; else the app's examples. */
function defaultTemplateDir() {
  const local = path.join(process.cwd(), 'templates');
  try {
    if (fs.statSync(local).isDirectory()) {
      return local;
    }
  } catch (e) {
    // (none there)
  }
  return path.join(ROOT, 'templates');
}

/** Settings from the environment; `overrides` is for tests and for embedding the app. */
function configuration(overrides) {
  const env = process.env;
  return Object.assign({
    host: env.HOST || '127.0.0.1',
    port: Number(env.PORT || 3000),
    // a PD4ML serial number or license file URL; without one PD4ML marks its output
    license: env.PD4ML_LICENSE || '',
    // what a document may load (images, style sheets, fonts). Web addresses only by default:
    // the HTML comes from a browser and must not read the server's files
    // the folder of the templates a page address may name: ?template=<path inside it>
    templateDir: env.PD4ML_TEMPLATES || defaultTemplateDir(),
    systemFonts: !/^(false|0|no|off)$/i.test(env.PD4ML_SYSTEM_FONTS || ''),
    allowedLocations: env.PD4ML_ALLOWED_LOCATIONS ? list(env.PD4ML_ALLOWED_LOCATIONS) : ['http://', 'https://'],
    // relative URLs of the document are resolved against this
    baseUrl: env.PD4ML_BASE_URL || '',
    timeoutSeconds: Number(env.PD4ML_TIMEOUT || 120),
    maxQueue: Number(env.PD4ML_MAX_QUEUE || 20),
    previewPages: Number(env.PD4ML_PREVIEW_PAGES || 20),
    maxHtmlBytes: Number(env.PD4ML_MAX_HTML || 20 * 1024 * 1024),
  }, overrides || {});
}

function fileName(title, ext) {
  const base = String(title || '').replace(/[^\w .-]+/g, ' ').trim().replace(/\s+/g, '-').slice(0, 80) || 'document';
  return base + '.' + ext;
}

function createApp(overrides) {
  const config = configuration(overrides);
  const converter = new Converter(config);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: config.maxHtmlBytes, type: req => req.path !== '/api/template/import' && /json/i.test(req.headers['content-type'] || '') }));

  app.use('/vendor/jodit', express.static(path.join(path.dirname(require.resolve('jodit/package.json')), 'es2021'), { index: false }));
  // the plugin (plugin/) and the demo page (public/)
  app.use(express.static(path.join(ROOT, 'plugin'), { index: false }));
  app.use(express.static(path.join(ROOT, 'public')));

  /** The font families PD4ML has for a conversion: for the editor's font list. */
  let fontList = null;
  app.get('/api/fonts', async (req, res, next) => {
    try {
      if (!fontList || fontList.fonts.length === 0) {
        fontList = await converter.run('fonts', null);
      }
      res.json(fontList);
    } catch (e) {
      next(e);
    }
  });

  /** What the plugin needs to build its menus. */
  app.get('/api/info', async (req, res, next) => {
    try {
      const { version } = await converter.run('version', null);
      res.json({
        pd4ml: version,
        formats: Object.keys(FORMATS),
        pageSizes: PAGE_SIZES,
        pdfSpecs: Object.keys(PDF_SPECS),
        defaults: DEFAULTS,
        previewPages: config.previewPages,
      });
    } catch (e) {
      next(e);
    }
  });

  /** { html, format, options } -> the document, as a download. */
  app.post('/api/convert', async (req, res, next) => {
    try {
      const body = req.body || {};
      if (typeof body.html !== 'string') {
        throw Object.assign(new Error('"html" (a string) is required'), { status: 400 });
      }
      const r = await converter.run('convert', { html: body.html, css: body.css, format: String(body.format || 'pdf'), options: body.options });
      res.set('Content-Type', r.mime);
      res.set('Content-Disposition', 'attachment; filename="' + fileName(body.options && body.options.title, r.ext) + '"');
      res.set('Cache-Control', 'no-store');
      if (r.pages) {
        res.set('X-PD4ML-Pages', String(r.pages));
      }
      res.set('X-PD4ML-Evaluation', r.evaluation ? '1' : '0');
      res.send(Buffer.from(r.data));
    } catch (e) {
      next(e);
    }
  });

  /** { html, options } -> { total, pages: [data URL of a PNG, ...] } */
  app.post('/api/preview', async (req, res, next) => {
    try {
      const body = req.body || {};
      if (typeof body.html !== 'string') {
        throw Object.assign(new Error('"html" (a string) is required'), { status: 400 });
      }
      const r = await converter.run('preview', { html: body.html, css: body.css, options: body.options });
      res.set('Cache-Control', 'no-store');
      res.json({
        total: r.total,
        evaluation: r.evaluation,
        pages: r.pages.map(p => 'data:image/png;base64,' + Buffer.from(p).toString('base64')),
      });
    } catch (e) {
      next(e);
    }
  });

  /**
   * { html, css, options } -> the document as a template: a ZIP archive with index.html, what it
   * refers to (images, style sheets) in assets/, and the output options.
   */
  app.post('/api/template/export', async (req, res, next) => {
    try {
      const body = req.body || {};
      if (typeof body.html !== 'string') {
        throw Object.assign(new Error('"html" (a string) is required'), { status: 400 });
      }
      const r = await exportTemplate({ html: body.html, css: body.css, options: body.options }, config);
      res.set('Content-Type', 'application/zip');
      res.set('Content-Disposition', 'attachment; filename="' + fileName(r.title, 'zip').replace(/\.zip$/, '-template.zip') + '"');
      res.set('Cache-Control', 'no-store');
      res.set('X-PD4ML-Files', String(r.files.length));
      res.set('X-PD4ML-Warnings', encodeURIComponent(JSON.stringify(r.warnings.slice(0, 10))).slice(0, 4000));
      res.send(r.data);
    } catch (e) {
      next(e);
    }
  });

  /** A saved template (the ZIP archive, or an HTML file) as the request body -> { html, options, title, warnings } */
  app.post('/api/template/import', express.raw({ type: () => true, limit: config.maxHtmlBytes }), (req, res, next) => {
    try {
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        throw Object.assign(new Error('The file is empty'), { status: 400 });
      }
      res.set('Cache-Control', 'no-store');
      res.json(importTemplate(req.body, config));
    } catch (e) {
      next(e);
    }
  });

  /** A template of the server's templates folder, by its path inside it -> { html, options, title, warnings, name } */
  app.get('/api/template/load', (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(loadTemplate(typeof req.query.path === 'string' ? req.query.path : '', config));
    } catch (e) {
      next(e);
    }
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.type === 'entity.too.large' ? 413 : err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500 && ![501, 503, 504].includes(status)) {
      console.error(err.message);
    }
    res.status(status).json({ error: status === 413 ? 'The document is too large' : err.message });
  });

  app.locals.converter = converter;
  app.locals.config = config;
  return app;
}

/**
 * Starts the server and, with it, Java - so the first conversion does not wait for it.
 * @returns {Promise<{ app, server, url }>}
 */
function start(overrides) {
  const app = createApp(overrides);
  const { host, port } = app.locals.config;
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const url = 'http://' + (host === '0.0.0.0' || host === '::' ? 'localhost' : host) + ':' + server.address().port + '/';
      console.log('PD4ML + Jodit editor: ' + url);
      console.log('Templates: ' + app.locals.config.templateDir);
      app.locals.converter.run('version', null)
        .then(r => {
          console.log('PD4ML ' + r.version);
          if (/^([123]|4\.[01])\./.test(r.version)) {
            console.log("PD4ML 4.2 or newer is needed: run 'npm run setup' and start the server again.");
          }
        })
        .catch(e => console.error('PD4ML is not available: ' + e.message + "\nRun 'npm run setup' to see what is missing."));
      resolve({ app, server, url });
    });
    server.on('error', reject);
  });
}

module.exports = { createApp, configuration, start, ROOT };
