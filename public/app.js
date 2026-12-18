// The demo page: a Jodit editor with the PD4ML toolbar entries.
(function () {
  'use strict';

  var editor = Jodit.make('#editor', {
    // all the height the page has left (see the layout in index.html)
    height: '100%',
    allowResizeY: false,
    toolbarAdaptive: false,
    // Jodit's own buttons, with the PD4ML entries after "print"
    buttons: Pd4mlJodit.withButtons(),
    pd4ml: {
      endpoint: '/api',
      options: { title: 'Quarterly report' }
    }
  });
  window.editor = editor;

  // ?template=<path inside the server's templates folder>: the document to start with
  var template = new URLSearchParams(location.search).get('template');
  if (template) {
    editor.pd4ml.openTemplate(template);
  }
})();
