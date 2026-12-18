# PD4ML + Jodit

An HTML editor ([Jodit](https://xdsoft.net/jodit/)) whose toolbar converts the document with
[PD4ML](https://pd4ml.com): PDF, PDF/A, PDF/UA, DOCX, RTF, Markdown and page images. The PD4ML part
is a Jodit plugin plus a small Node.js server that runs the conversions.

It is also a place to prepare PD4ML HTML templates for later automated conversions: lay a document
out with its page breaks, headers, footers and table of contents, check it in the preview, and save
it as an HTML template (a ZIP with the page, its images and styles, and the output options) that a
server-side job can fill in and convert with PD4ML.

How the application is built, and how to build the same integration for another editor or another
server platform, is described in [BUILDING.md](BUILDING.md).

## Setup

Node.js 18 or newer and Java 8 or newer are needed.

From npm, in a folder of yours:

```
npm install pd4ml-jodit
npx pd4ml-jodit setup      # checks Java, downloads PD4ML, indexes the fonts, converts a test page
npx pd4ml-jodit --open     # http://127.0.0.1:3000/
```

Or from a copy of the repository, in the app's folder:

| | |
|---|---|
| Windows | `setup.cmd` |
| Linux, macOS | `sh setup.sh` |
| with npm | `npm install`, then `npm run setup` |

The setup installs the npm packages, checks Java, downloads PD4ML when it is missing or older than
4.2, indexes the fonts of the machine, and converts a test page. It says what is missing, and can be
run again at any time. `--no-download` only reports; `--no-fonts` leaves the font index to the first
conversion.

```
npm start                          # http://127.0.0.1:3000/
npm start -- --port 8080 --open    # another port; opens the browser
```

`pd4ml-jodit --help` lists the options of the command line: `--port`, `--host`, `--templates`,
`--license`, `--open`, and the `setup` command.

### As a package

`npm pack` makes `pd4ml-jodit-<version>.tgz`: the server, the plugin, the demo page, the setup and
the example templates - no tests. Installed in another project (`npm install ./pd4ml-jodit-0.1.1.tgz`)
it gives:

```js
// the command: npx pd4ml-jodit setup, npx pd4ml-jodit --port 8080
const { createApp, start, pluginDir } = require('pd4ml-jodit');
start({ port: 8080 });                        // the whole app
otherExpressApp.use('/editor', createApp());  // or mounted in an app of yours
// the plugin files alone: pluginDir, or require.resolve('pd4ml-jodit/plugin.js') and '/plugin.css'
```

### Layout

| | |
|---|---|
| `plugin/` | the Jodit plugin: `pd4ml-jodit-plugin.js`, `pd4ml-jodit-plugin.css` - all a page of yours needs |
| `lib/` | the server: `server.js` (Express), `convert.js` (the PD4ML calls), `template.js`, `zip.js` |
| `public/` | the demo page |
| `templates/` | example templates for `?template=` |
| `bin/`, `scripts/`, `setup.cmd`, `setup.sh` | the command line and the setup |
| `index.js` | the package entry |
| `test/` | the tests |
| `BUILDING.md` | how it is built: architecture, build order, pitfalls |

Without a license PD4ML runs in evaluation mode and marks its output; set `PD4ML_LICENSE`.

## The plugin

`plugin/pd4ml-jodit-plugin.js` and `plugin/pd4ml-jodit-plugin.css` are all a page needs besides
Jodit itself:

```html
<link rel="stylesheet" href="jodit.min.css">
<link rel="stylesheet" href="pd4ml-jodit-plugin.css">
<script src="jodit.min.js"></script>
<script src="pd4ml-jodit-plugin.js"></script>
<script>
  const editor = Jodit.make('#editor', {
    buttons: Pd4mlJodit.withButtons(),     // Jodit's buttons, the PD4ML ones after "print"
    pd4ml: { endpoint: '/api', options: { pageSize: 'A4', title: 'My document' } }
  });
</script>
```

### Toolbar entries

| Entry | What it does |
|---|---|
| `pd4mlTags` | Inserts a PD4ML tag: page break, table of contents, page header, page footer, watermark, footnote, page number, and the placeholders `$[page]`, `$[total]`, `$[title]`. |
| `pd4mlOptions` | The output options: page size, orientation, margins, HTML width, title, author, PDF flavour, bookmarks, Markdown page markers, header and footer of every page. They are kept in the browser's `localStorage`. |
| `pd4mlOpen` | Opens a saved HTML template (the ZIP archive, or an `.html` file) in the editor. |
| `pd4mlConvert` | A click converts to PDF and downloads it. Its list has all the formats: PDF, DOCX, RTF, Markdown, PNG (first page), and **HTML template**: the document with its images and style sheets as a ZIP archive. |
| `pd4mlPreview` | Shows the pages as PD4ML lays them out (PNG images, the first 20 pages). |

`Ctrl+Enter` inserts a page break.

`Pd4mlJodit.withButtons(buttons)` returns a button list with the PD4ML entries after `print` (at the end if
there is none); `Pd4mlJodit.BUTTONS` is the list of their names, to place them yourself.
For a toolbar with a button for each format instead of the list, use the names in `Pd4mlJodit.FORMAT_BUTTONS`
(`pd4mlPdf`, `pd4mlDocx`, `pd4mlRtf`, `pd4mlMd`, `pd4mlPng`).

### Templates on the server

The page address can name a template to start with:

    http://127.0.0.1:3000/?template=invoice
    http://127.0.0.1:3000/?template=letter.html

The path is relative to the server's templates folder - `templates` of the folder the server is
started in, else the app's own examples; or the folder `--templates` / `PD4ML_TEMPLATES` names - and is a `.zip` archive saved with "HTML template", an `.html` file, or a
folder with an `index.html`. An HTML file is read with the images and style sheets beside and below
it. Nothing outside the folder can be named (no `..`, no absolute paths, links are followed and
checked). `editor.pd4ml.openTemplate(path)` does the same from a script; the server side is
`GET /api/template/load?path=...`. Two examples come with the app: `letter.html` and `invoice`.

### Tag options

Every PD4ML tag in the editing area shows a small "⋯" button (top right of a block tag, at the end of an
inline one). It opens a dialog with the options of that tag; a double click on a page break, table of
contents or page number does the same. "Apply" writes them into the tag as attributes, an empty field
removes the attribute (PD4ML's default applies), "Remove the tag" deletes it.

| Tag | Options |
|---|---|
| Page break | page format from here (rotate, reset, A4, Letter ...), continue on the next / odd / even page, restart page numbers, HTML width from here, break only if less space is left |
| Table of contents | no page numbers, page number correction, digits kept for a page number |
| Page header, page footer | height, or "auto" (as high as the content; written as `height="-1"`), pages (`1+`, `2+`, `even`, `skiplast` ...) |
| Watermark | pages, opacity, angle, scale, left, top, screen / print |
| Footnote | number or mark, no reference mark |
| Page number | the id of the element whose page number is shown |

`editor.pd4ml.openTagOptions(element)`, `getTagOptions(element)` and `setTagOptions(element, values)` do the same
from a script; `Pd4mlJodit.TAG_OPTIONS` is the list of fields of each tag.

### HTML templates

"HTML template" in the format list saves the document for later: a ZIP archive with

- `index.html`: the document, with its links pointing into `assets/`;
- `assets/`: the images and style sheets the document refers to, and what those style sheets refer to
  (images, fonts); `assets/editor.css` is the editor's default look (font, spacing, tables);
- `pd4ml-options.json`: the output options.

Unpacked, it is an HTML document PD4ML converts as it is. The open button reads an archive back:
images come back into the document as `data:` addresses and style sheets as `<style>` elements, the
saved output options become the current ones, and the editor's undo restores the document that was
replaced. An archive from elsewhere (an HTML file with its folders) and a single `.html` file are opened too.

The server collects the files: `data:` images are unpacked, web addresses are downloaded if
`PD4ML_ALLOWED_LOCATIONS` allows them (redirects are checked the same way). What cannot be read stays a
link, and the editor says so. Limits: 200 files, 15 MB a file, 60 MB in all.

### PD4ML tags in the editor

The tags are written in their hyphenated form, which PD4ML accepts as the same tag
(`<pd4ml-page-break>` = `<pd4ml:page.break>`). A browser keeps such elements unchanged, which it
does not do for names with a colon. In the editing area they are drawn as labelled boxes; the
block-level ones are inserted after the paragraph the cursor is in.

| Tag | Inserted as |
|---|---|
| Page break | `<pd4ml-page-break></pd4ml-page-break>` |
| Table of contents | `<pd4ml-toc></pd4ml-toc>` (built from the headings on conversion) |
| Page header / footer | `<pd4ml-page-header height="30">$[title]</pd4ml-page-header>`, `<pd4ml-page-footer height="30">Page $[page] of $[total]</pd4ml-page-footer>`: valid from the page they stand on |
| Watermark | `<pd4ml-watermark style="opacity: 30%; ..." scope="1+"><b>DRAFT</b></pd4ml-watermark>` |
| Footnote | `<pd4ml-footnote>...</pd4ml-footnote>`; a selected text becomes the footnote |
| Page number | `<pd4ml-page-number></pd4ml-page-number>` |

### Plugin options and API

```js
pd4ml: {
  endpoint: '/api',            // the server: POST <endpoint>/convert and <endpoint>/preview
  options: {},                 // initial output options
  storageKey: 'pd4ml-jodit',   // localStorage key of the options; '' keeps them for the page only
  fetchOptions: {},            // added to each fetch() call: credentials, headers (a CSRF token)
  matchEditorFont: true,       // the converted document gets the default font of the editing area
  matchEditorStyles: true,     // and its paragraph, heading and list spacing and its table look
  fonts: true                  // the editor's font list gets the fonts PD4ML has
}
```

- `editor.pd4ml.convert('pdf' | 'docx' | 'rtf' | 'md' | 'png')`: a promise of `{ format, blob, fileName, pages, evaluation }`.
- `editor.pd4ml.preview()`, `editor.pd4ml.openOptions()`, `editor.pd4ml.insertTag('page-break')`.
- `editor.pd4ml.exportTemplate()`, `editor.pd4ml.loadTemplate(file)` (a `File` or `Blob`; without one a file dialog
  opens), `editor.pd4ml.setHtml(html)`.
- `editor.pd4ml.css()`: the default styles of the editing area as style rules: its font (family, size, line height,
  colour), the spacing of paragraphs, headings and lists, and the look of tables (borders, cell padding, width). They
  are read from the browser's computed styles and sent with the document, so the output reads as the editor shows it.
  Styles of the document itself win; the table of contents PD4ML generates keeps its own look.
- `editor.pd4ml.html()`: the document as it is sent to PD4ML. `getOptions()`, `setOptions({...})`.
- Events: `pd4mlConverted` (the result, also of a template export; return `false` to handle the document yourself
  instead of the download), `pd4mlTemplate` (a template that was read; return `false` to put it into the editor
  yourself) and `pd4mlError`.

## The server

`lib/server.js` (Express) serves the page and two endpoints; `lib/convert.js` holds the PD4ML calls.

| Endpoint | Body | Answer |
|---|---|---|
| `POST /api/convert` | `{ html, css, format, options }` | the document, as an attachment; headers `X-PD4ML-Pages`, `X-PD4ML-Evaluation` |
| `POST /api/preview` | `{ html, css, options }` | `{ total, evaluation, pages: [PNG data URL, ...] }` |
| `POST /api/template/export` | `{ html, css, options }` | the template archive, as an attachment; headers `X-PD4ML-Files`, `X-PD4ML-Warnings` |
| `POST /api/template/import` | the archive or HTML file itself | `{ html, options, title, warnings }` |
| `GET /api/info` | | PD4ML version, formats, page sizes, PDF flavours, default options |
| `GET /api/template/load?path=` | | a template of the templates folder: `{ html, options, title, warnings, name }` |
| `GET /api/fonts` | | `{ fonts: [...] }`: the font families PD4ML has for a conversion |

Conversions run in a worker thread, one at a time, so the web server stays responsive; one that
exceeds the time limit is stopped together with its Java process.

| Environment variable | Default | Meaning |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `3000` | where the server listens |
| `PD4ML_LICENSE` | | a serial number or a license file URL |
| `PD4ML_SYSTEM_FONTS` | `true` | use the fonts installed on the server and embed those a document uses; `false` for PD4ML's three built-in families only |
| `PD4ML_ALLOWED_LOCATIONS` | `http://,https://` | what a document may load (comma-separated URL prefixes or folders) |
| `PD4ML_BASE_URL` | | relative URLs of the document are resolved against it |
| `PD4ML_TIMEOUT` | `120` | seconds a conversion may take |
| `PD4ML_PREVIEW_PAGES` | `20` | pages a preview shows |
| `PD4ML_MAX_HTML` | `20971520` | largest request body, bytes |
| `PD4ML_CLASSPATH_FILE`, `PD4ML_JAVA`, ... | | settings of the [`pd4ml`](https://www.npmjs.com/package/pd4ml) module |

### Fonts

The server's installed fonts are the font set of a conversion, and the ones a document uses are
embedded in the PDF (as subsets) - the way PD4ML works with its Chrome renderer. PD4ML indexes the
system font directories once, into `fonts.properties` of the temp directory; the first conversion
after that takes a few seconds longer. Delete the file after fonts were installed or removed. With
`PD4ML_SYSTEM_FONTS=false` only the built-in Helvetica/Arial, Times and Courier are there, not embedded.

PD4ML 4.2 has no such call of its own: with it the server makes the index once with PD4ML's command
line (`-configure.fonts`), into the folder `pd4ml-jodit-fonts` of the temp directory. Delete that
folder after fonts were installed or removed.

The editor's font list (the "A" button) shows these fonts too, in alphabetical order with Jodit's own:
the plugin asks the server for them (`GET /api/fonts`) when the editor starts. The list follows the
cursor: when it opens, the font of the text there is the marked entry and is in view - also for text
in the editor's default font, and for a font that is shown by fallback. A font shows in the
editing area when the browser's machine has it as well; `fonts: false` in the plugin options, or
`PD4ML_SYSTEM_FONTS=false`, leaves Jodit's list as it is.

### Before exposing it to others

The server has no authentication: it listens on the loopback interface unless `HOST` says
otherwise. The HTML it converts comes from a browser, so it is treated as untrusted:

- documents can load web resources only, not the server's files (`PD4ML_ALLOWED_LOCATIONS`);
  narrow it to your own hosts if the server can reach internal services;
- the output options are reduced to known keys and ranges (`normalizeOptions`);
- add your own authentication and rate limiting in front of `/api`.

## Tests

```
npm test
```

API tests over HTTP (formats, page setup, resource restriction, time limit) and a browser test of
the plugin (toolbar, tags, options, convert, preview). The browser test needs Chrome or Edge
(`CHROME_PATH`) and is skipped without one. Markdown needs PD4ML 4.2 or newer.

## License

The code of this repository is under the [MIT license](LICENSE). PD4ML itself is a commercial
product with its own license (https://pd4ml.com); without one it runs in evaluation mode. Jodit is
MIT-licensed.
