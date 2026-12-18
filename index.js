'use strict';
// The package: the server to start or to mount in an Express app, and where the plugin files are.
const path = require('path');
const { createApp, configuration, start } = require('./lib/server');

module.exports = {
  /** createApp(overrides) -> an Express app: the page, the plugin files and the /api endpoints */
  createApp,
  /** the settings createApp() takes, read from the environment */
  configuration,
  /** start(overrides) -> Promise<{ app, server, url }> */
  start,
  /** the folder of pd4ml-jodit-plugin.js and pd4ml-jodit-plugin.css, to serve or to copy */
  pluginDir: path.join(__dirname, 'plugin'),
};
