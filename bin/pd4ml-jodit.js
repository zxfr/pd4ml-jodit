#!/usr/bin/env node
'use strict';
// The command line of the app: start the server, or set the machine up for it.
const path = require('path');

const HELP = `PD4ML + Jodit: an HTML editor that converts its document with PD4ML.

  pd4ml-jodit [start] [options]    start the server
  pd4ml-jodit setup [options]      check Java, install PD4ML, index the fonts, try a conversion

Options of start:
  --port <number>       the port to listen on (PORT, 3000)
  --host <address>      the address to listen on (HOST, 127.0.0.1)
  --templates <folder>  the folder of ?template=<path> (PD4ML_TEMPLATES; ./templates when there
                        is one, else the examples of the app)
  --license <value>     a PD4ML serial number or license file URL (PD4ML_LICENSE)
  --open                open the page in the browser

Options of setup:
  --no-download         do not download PD4ML: only say what is missing
  --no-fonts            do not index the fonts of the machine now

  --help, --version

The other settings are environment variables: see the README.`;

function parse(argv) {
  const out = { command: 'start', flags: {} };
  const valued = { port: true, host: true, templates: true, license: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-')) {
      out.command = arg;
      continue;
    }
    const eq = arg.indexOf('=');
    const name = arg.replace(/^--?/, '').replace(/=.*$/, '');
    if (valued[name]) {
      const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined) {
        throw new Error('--' + name + ' needs a value');
      }
      out.flags[name] = value;
    } else if (['open', 'no-download', 'no-fonts', 'help', 'h', 'version', 'v'].includes(name)) {
      out.flags[name] = true;
    } else {
      throw new Error('Unknown option: ' + arg);
    }
  }
  return out;
}

function open(url) {
  const { spawn } = require('child_process');
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
  } catch (e) {
    // (no browser to open: the address is printed)
  }
}

async function main() {
  let cli;
  try {
    cli = parse(process.argv.slice(2));
  } catch (e) {
    console.error(e.message + '\n\n' + HELP);
    return 2;
  }
  const f = cli.flags;
  if (f.help || f.h || cli.command === 'help') {
    console.log(HELP);
    return 0;
  }
  if (f.version || f.v) {
    console.log(require('../package.json').version);
    return 0;
  }
  if (cli.command === 'setup') {
    return require('../scripts/setup').run({ download: !f['no-download'], fonts: !f['no-fonts'] });
  }
  if (cli.command !== 'start') {
    console.error('Unknown command: ' + cli.command + '\n\n' + HELP);
    return 2;
  }
  const overrides = {};
  if (f.port !== undefined) {
    const port = Number(f.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error('--port: a number from 0 to 65535 is expected');
      return 2;
    }
    overrides.port = port;
  }
  if (f.host) { overrides.host = f.host; }
  if (f.templates) { overrides.templateDir = path.resolve(f.templates); }
  if (f.license) { overrides.license = f.license; }
  const { url } = await require('../lib/server').start(overrides);
  if (f.open) {
    open(url);
  }
  return null;                       // (the server keeps the process running)
}

main().then(code => { if (code !== null) { process.exit(code); } }, e => {
  console.error(e.code === 'EADDRINUSE' ? 'The port is in use: choose another one with --port' : e.message);
  process.exit(1);
});
