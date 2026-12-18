# Building a PD4ML document editor from scratch

This guide describes how **pd4ml-jodit** is built, in enough detail to build an equivalent
application yourself: a visual HTML editor in the browser whose toolbar converts the document with
[PD4ML](https://pd4ml.com) to PDF, DOCX, RTF, Markdown or page images.

If you only want to *use* the editor, you do not need this file: see the [README](README.md).

Read this guide when you want to:

- build the same integration for **another editor** (TinyMCE, CKEditor, Quill, ...);
- build it on **another server platform** (Java, .NET, PHP, Python: PD4ML has an API for each);
- understand the design before changing this application;
- give an AI coding assistant a specification to build from.

Written against: Jodit 4.22, PD4ML 4.2 and newer, the `pd4ml` npm package 1.3, Node.js 18+,
Express 4. Sections 6 and 7 depend on Jodit internals and are the most likely to age.

## 1. Architecture

```
Browser                               Server (Node.js)                    Java
+--------------------------+  JSON   +--------------------------+       +---------+
| Jodit editor             | ------> | Express routes           |       |         |
|  + PD4ML plugin          |         |   queue (one at a time)  |       |  PD4ML  |
|    toolbar, tag boxes,   | <------ |   worker thread ---------+-----> |         |
|    dialogs, preview      |  file   |     pd4ml npm module     |       |         |
+--------------------------+         +--------------------------+       +---------+
```

Three decisions shape everything else:

1. **The browser never converts.** It sends HTML to the server and gets a file or page images back.
   The preview is the real PD4ML layout, not an approximation in the browser.
2. **The document stays plain HTML.** PD4ML's page features (page break, header, footer, table of
   contents, footnote, watermark) are PD4ML tags inside that HTML. There is no private document
   format, so a saved document converts with any PD4ML integration, without the editor.
3. **The document is untrusted input.** It comes from a browser, so the server limits what it may
   load, how large it is, and how long a conversion runs.

## 2. Project layout

| Path | Lines | Role |
|---|---|---|
| `plugin/pd4ml-jodit-plugin.js` | ~1270 | Everything in the browser: buttons, tag boxes, dialogs, preview, fonts. |
| `plugin/pd4ml-jodit-plugin.css` | ~370 | How tags and dialogs look. |
| `public/index.html`, `public/app.js` | ~70 | The page that hosts the editor. |
| `lib/server.js` | ~220 | Express application: configuration and routes. |
| `lib/converter.js` | ~90 | Queue in front of one worker thread. |
| `lib/worker.js` | ~30 | The worker: receives a job, calls `convert.js`. |
| `lib/convert.js` | ~320 | All PD4ML calls. |
| `lib/template.js`, `lib/zip.js` | ~580 | Template archives: export, import, load from a folder. |
| `scripts/setup.js`, `bin/pd4ml-jodit.js` | ~300 | Setup check and command line. |
| `test/` | ~740 | API, template and browser tests. |

Dependencies: `express`, `jodit`, `pd4ml`. The ZIP reader and writer are written by hand on
Node's `zlib` (stored and deflated entries only), to keep the dependency list short.

## 3. Build order

Build and test in this order; each step works on its own.

1. Conversion function: HTML string in, PDF bytes out (section 4).
2. Worker thread and queue around it (section 5).
3. Express routes `convert` and `preview` (section 5).
4. A page with the editor and one "Convert to PDF" button (section 6).
5. PD4ML tags: insert them, draw them, edit their options (section 7).
6. Output options dialog and preview dialog (section 8).
7. Fonts (section 9).
8. Templates (section 10).
9. Setup script, command line, packaging (section 11).

## 4. The conversion function

One function prepares a PD4ML object from `(html, options)`; each output format is then one call.

```js
const { PD4ML, PageSize, PageMargins, Units } = require('pd4ml');

function prepare(html, options, config, css) {
  const pd = new PD4ML(config.license ? { license: config.license } : {});
  // fonts: section 9
  let size = PageSize[options.pageSize];
  if (options.landscape) size = size.rotate();
  pd.setPageSize(size);
  const m = options.margins;
  pd.setPageMargins(new PageMargins(m.left, m.top, m.right, m.bottom, Units.MM));
  if (options.htmlWidth === 0) pd.adjustHtmlWidth(true); else pd.setHtmlWidth(options.htmlWidth);
  pd.generateBookmarksFromHeadings(options.bookmarks);
  if (options.title) pd.setDocumentTitle(options.title);
  if (options.headerHtml.trim()) pd.setPageHeader(style + options.headerHtml, options.headerHeight, '1+');
  if (options.footerHtml.trim()) pd.setPageFooter(style + options.footerHtml, options.footerHeight, '1+');
  for (const location of config.allowedLocations) pd.addAllowedResourceLocation(location);
  pd.readHtmlString(wrapDocument(html, options.title, css), config.baseUrl || null);
  return pd;
}
```

Then: `pd.writePDF()`, `pd.writeDOCX()`, `pd.writeRTF()`, `pd.writeMarkdown()`, `pd.renderPng()`
(an array of PNG buffers, one per page: this is the preview).

Rules that matter:

- **All settings go before `readHtmlString`.** PD4ML reads and lays out once, then writes any
  number of outputs from that layout.
- **Normalize every option on the server.** Never pass a browser value to PD4ML unchecked: clamp
  numbers to a range, take page sizes and PDF flavours only from a fixed list, cut strings to a
  maximum length. One `normalizeOptions(input)` function returns a complete, safe options object.
- **The editor gives a fragment, PD4ML wants a document.** `wrapDocument` adds doctype, `<head>`,
  charset, title and a `<style>` block.
- **Pass the editor's look along** (the `css` argument). An editor shows text in its own default
  font, with its own paragraph spacing and table borders. None of that is in the HTML. The plugin
  sends a small style sheet with those values, and the server puts it into the document. Without
  this the PDF does not look like what the user edited. Strip `</style` from that CSS.
- **Header and footer are documents of their own.** Give them the same style block, or they come
  out in another font than the body.
- A header or footer **height is a minimum** in PD4ML's current layout engine: taller content
  gets the room it needs. "Auto height" is therefore just a small value (`-1` in this app).
- Report `pd.isDemoMode()` to the browser, so the interface can say that the output is marked.

## 5. Worker thread, queue and routes

The `pd4ml` npm module is **synchronous**: a conversion blocks the thread that calls it. Called
directly in an Express handler, one long conversion would freeze the whole server.

- Run every PD4ML call in a `worker_threads` worker (`lib/worker.js`). It receives
  `{ id, kind, job }` and answers `{ id, result }` or `{ id, error }`.
- Put a queue in front of it (`lib/converter.js`): one job at a time, a maximum queue length
  (answer `503` beyond it), and a timeout per job.
- **On timeout, terminate the worker** and start a new one for the next job. Terminating the
  thread also ends its Java process. There is no other reliable way to stop a running conversion.
- Buffers cross the thread boundary as `Uint8Array`: convert back with `Buffer.from` before use.

Routes:

| Route | Body | Answer |
|---|---|---|
| `POST /api/convert` | `{ html, css, format, options }` | the file as an attachment; page count and evaluation flag in headers |
| `POST /api/preview` | `{ html, css, options }` | `{ total, evaluation, pages: [PNG data URL] }` |
| `GET /api/info` | | version, formats, page sizes, PDF flavours, default options |
| `GET /api/fonts` | | `{ fonts: [family names] }` |
| `POST /api/template/export`, `POST /api/template/import`, `GET /api/template/load?path=` | | section 10 |

Give errors a `status` property where they are thrown, and map it to the HTTP status in one error
handler. Limit the request body size (`express.json({ limit })`). Listen on `127.0.0.1` by default.

Export a `createApp()` function that returns the Express application without listening, so it can
be mounted in another application and used in tests.

## 6. The editor plugin

A Jodit plugin is registered with `Jodit.plugins.add(name, { init(editor) { ... } })`. Buttons are
entries in `Jodit.defaultOptions.controls`, referred to by name in the `buttons` option.

- Keep all behaviour in one object attached to the editor (`editor.pd4ml`): `convert(format)`,
  `preview()`, `html()`, `options()`, `openTemplate(path)`. Buttons only call it. This gives users
  a script API for free.
- Offer a helper that returns Jodit's button list with yours added (`withButtons()`), because
  Jodit has several button lists for different editor widths, and all of them need the entries.
- **Download:** `fetch` the route, read the answer as a blob, create an object URL, click a
  temporary `<a download>`. Take the file name from the document title.
- **Errors:** the routes answer JSON on failure. Show the message in the editor's own message
  area, and disable the buttons while a request runs.
- **Dialogs:** `editor.dlg()` gives a dialog in the editor's style. Set its size from the content;
  a dialog shorter than its form shows scrollbars.

## 7. PD4ML tags in the editor

This is the part with the most traps.

**Tag names.** PD4ML's tags are written `<pd4ml:page.break>`. A browser does not keep element
names with a colon intact. PD4ML accepts the hyphenated form as the same tag
(`<pd4ml-page-break>`), and a browser treats that as a custom element and leaves it alone. Use
the hyphenated names throughout, always with a closing tag.

**Drawing.** No script is needed to show a tag: style the element names in CSS (`display: block`,
border, background) and print the label with `::before { content: ... }`. Labels that depend on an
attribute use attribute selectors, for example a different label for a header with `height="-1"`.

**Editable or not.** Tags with content (header, footer, watermark, footnote) stay editable, so the
user types into the box. Tags without content (page break, table of contents, page number) get
`contenteditable="false"`, added when the document is loaded and **removed before it is sent**.

**Cleaning before sending.** Everything the editor adds for display must be removed from the HTML
that goes to the server: the `contenteditable` attributes, the option buttons, editor markers.
Do this on a copy of the DOM, in one function (`html()`), and use it for every request.

**Insertion.** A block tag inserted at the cursor would land inside a paragraph and split it.
Insert it after the block element the cursor is in. A footnote wraps the selected text.

**Option buttons.** Each tag shows a small "..." button that opens a dialog with its attributes.
The buttons are real elements inside the tag, so:

- add them after every change (listen for the editor's change event, debounce it), and skip tags
  that already have one;
- keep them out of the undo history and out of `html()`;
- describe the fields of all tags in one table (`TAG_OPTIONS`: name, label, type, range), and
  generate every dialog from it. A field left empty removes the attribute.

**Style attributes.** The watermark keeps its options in `style`. An editor rewrites a `style`
attribute in its own order and spelling when it serialises the document. Read and write single
declarations; never compare the whole attribute as a string.

## 8. Output options and preview

- Output options (page size, margins, title, PDF flavour, header and footer) belong to the
  document, not to a tag. Keep them in one object, store it in `localStorage`, and send it with
  every request. The server normalizes it anyway (section 4).
- Fill the lists of page sizes and PDF flavours from `GET /api/info`, so the browser never
  offers what the server does not accept.
- The preview dialog shows the PNG pages as images in a scrolling area. Limit the number of pages
  on the server (20 here): page images are large.

## 9. Fonts

A font chosen in the editor must exist **on the server**, and PD4ML must be told about it.

- PD4ML builds an index of a font directory once, then loads fonts by name from it.
- Newer builds: `pd.useTTF('', '')` indexes the system fonts into `fonts.properties` of the temp
  directory.
- **PD4ML 4.2.0 ignores that call silently.** For 4.2.0, create the index once with the command
  line (`java -jar pd4ml.jar -configure.fonts <system font dir> <output dir>`), then call
  `pd.useTTF(outputDir)`. Decide by the version number. Without this, a font chosen in the editor
  has no effect and nothing reports why.
- For the editor's font list, read the family names from the index file. Leave out technical
  entries (names starting with `font.`) and names that are not plain ASCII, and fold "Bold",
  "Italic" and "Regular" faces into their family.
- **Jodit's font button keeps a reference to its list object.** Assigning a new list has no
  effect on an editor that already exists: clear and refill the same object, and delete the
  button's cached list.
- To mark the font at the cursor when the list opens, read the computed `font-family` there. The
  "pressed" state sits on the inner button element of a list entry, not on its wrapper.
- A font shows in the editing area only if the browser's machine has it too. Say so in your
  documentation; it is not an error.

## 10. Templates

A template is the document saved as a ZIP archive:

| File | Contents |
|---|---|
| `index.html` | The complete document, with PD4ML tags. |
| `assets/` | Images and style sheets the document refers to. |
| `assets/editor.css` | The editor's look (section 4), so the template converts the same without the editor. |
| `pd4ml-options.json` | The output options. |

- **Export** downloads every resource the document refers to (within the allowed locations, with
  a size budget), stores it under `assets/`, and rewrites the links, in the HTML and inside CSS
  (`url(...)`). Report what could not be fetched as warnings; do not fail the export.
- **Import** does the reverse for the editor: resources become `data:` URLs, so the document
  shows without the server having to serve the archive's files.
- **Load from a folder** (`?template=invoice`): resolve the path inside one configured folder,
  resolve symbolic links, and check that the result is still inside. Refuse `..` and absolute
  paths.
- When reading a ZIP: limit the number of entries and the unpacked size, and refuse entry names
  that leave the archive root.

## 11. Setup, command line, packaging

- The setup script checks, in order: Node.js version, npm packages, Java, PD4ML (downloading it
  through the `pd4ml` module when missing or too old), the font index, the templates folder, and
  finally **converts a test page**. A real conversion at the end proves the whole chain; checking
  the parts alone does not.
- It prints one line per step (`ok` / `note` / `fail`) and never changes anything it does not
  need to. It can be run again at any time.
- Package: `main` exports `createApp`, `start`, `configuration`; `bin` gives the command;
  `exports` also names the two plugin files, so a bundler can take only those.

## 12. Security checklist

- Listen on the local address by default; there is no authentication in the application.
- `addAllowedResourceLocation`: web addresses only by default, so a document cannot read files
  of the server.
- JavaScript in documents is off (the PD4ML default).
- Request size limit, queue limit, conversion timeout.
- Normalized options; fixed lists for formats, page sizes and PDF flavours.
- Path checks for templates; limits when unpacking archives.

## 13. Testing

- **API tests** call the routes of `createApp()` directly: each format returns a valid file, bad
  input returns the right status.
- **Template tests** export, unpack, import again, and compare.
- **Browser tests** drive the real page in a headless browser: insert each tag, open each dialog,
  convert, preview. The traps of sections 7 and 9 are only caught here.
- Test against the oldest PD4ML you support as well as the newest: the font problem of section 9
  appeared only on 4.2.0.

## 14. Adapting it

**Another editor.** Sections 4, 5, 10 and 11 carry over unchanged. Section 7 carries over as a
list of requirements: tags must survive the editor's HTML cleaning (most editors need the custom
element names added to their allowed-content rules), must be drawn, and display-only additions
must be removed before sending. Sections 6 and 9 are specific to Jodit.

**Another server platform.** Only `lib/` changes. The routes, the options object and the template
format stay the same, so the plugin works against any server that implements section 5. In Java or
.NET, PD4ML runs in the same process, so the worker thread becomes an ordinary thread pool with a
timeout.
