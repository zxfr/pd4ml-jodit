'use strict';
// The conversion thread. PD4ML calls are synchronous: here they hold up this thread, not the
// web server's event loop. The thread has its own PD4ML bridge (a Java process), started with
// the first job - or at once, when asked to warm up.
const { parentPort, workerData } = require('worker_threads');
const { convert, preview, fonts, version } = require('./convert');

parentPort.on('message', message => {
  const { id, kind, job } = message;
  try {
    if (kind === 'version') {
      parentPort.postMessage({ id, result: { version: version() } });
    } else if (kind === 'fonts') {
      parentPort.postMessage({ id, result: fonts(workerData.config) });
    } else if (kind === 'preview') {
      const r = preview(job, workerData.config);
      parentPort.postMessage({ id, result: r });
    } else {
      const r = convert(job, workerData.config);
      parentPort.postMessage({ id, result: r });
    }
  } catch (e) {
    parentPort.postMessage({
      id,
      error: { message: String(e && e.message || e), status: e && e.status || 500, java: e && e.javaClassName || null },
    });
  }
});
