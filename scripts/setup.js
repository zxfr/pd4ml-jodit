'use strict';
// Setup: checks what the app needs and gets what is missing.
//   Node.js 18+, the npm packages, Java, PD4ML 4.2+ (downloaded when missing or older),
//   the font index, the templates folder - and one conversion, to see that it all works.
// Run it with `npm run setup`, `pd4ml-jodit setup`, or setup.cmd / setup.sh (which also
// install the npm packages first).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ok = text => console.log('  ok    ' + text);
const note = text => console.log('  note  ' + text);
const bad = text => console.log('  FAIL  ' + text);

function javaCommand() {
  if (process.env.PD4ML_JAVA) {
    return process.env.PD4ML_JAVA;
  }
  if (process.env.JAVA_HOME) {
    return path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  }
  return 'java';
}

/** The Java version, as `java -version` prints it; null when there is no Java to run. */
function javaVersion() {
  const r = spawnSync(javaCommand(), ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.error || r.status !== 0) {
    return null;
  }
  const m = /version "([^"]+)"/.exec((r.stderr || '') + (r.stdout || ''));
  return m ? m[1] : 'unknown version';
}

function tooOld(version) {
  return /^([123]|4\.[01])\./.test(version);
}

/**
 * @param {{ download?: boolean, fonts?: boolean }} [options]
 * @returns {Promise<number>} the exit code: 0 when the app can run
 */
async function run(options) {
  const o = Object.assign({ download: true, fonts: true }, options);
  let failed = false;
  console.log('PD4ML + Jodit: setup\n');

  // 1. Node.js
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 18) {
    ok('Node.js ' + process.versions.node);
  } else {
    bad('Node.js ' + process.versions.node + ': version 18 or newer is needed');
    return 1;
  }

  // 2. the npm packages
  const missing = ['express', 'jodit', 'pd4ml'].filter(name => {
    try {
      require.resolve(name + '/package.json', { paths: [ROOT] });
      return false;
    } catch (e) {
      return true;
    }
  });
  if (missing.length) {
    bad('npm packages are missing (' + missing.join(', ') + "): run 'npm install' in " + ROOT);
    return 1;
  }
  ok('npm packages: express, jodit ' + require('jodit/package.json').version + ', pd4ml ' + require('pd4ml/package.json').version);

  // 3. Java
  const java = javaVersion();
  if (!java) {
    bad("Java was not found ('" + javaCommand() + "'). Install Java 8 or newer - for example from https://adoptium.net - "
      + 'and have it on the PATH, or set JAVA_HOME or PD4ML_JAVA.');
    return 1;
  }
  ok('Java ' + java);

  // 4. PD4ML: 4.2 or newer
  const pd4ml = require('pd4ml');
  const { Converter } = require('../lib/converter');
  const { configuration } = require('../lib/server');
  const config = configuration();
  const own = !!(process.env.PD4ML_CLASSPATH || process.env.PD4ML_CLASSPATH_FILE);   // a build of the user's choice
  let converter = new Converter(config);
  const versionNow = async () => {
    try {
      return (await converter.run('version', null)).version;
    } catch (e) {
      return null;
    }
  };
  let version = own ? await versionNow() : pd4ml.installedVersion();
  if (!own && (!version || tooOld(version))) {
    if (!o.download) {
      bad((version ? 'PD4ML ' + version + ' is installed' : 'PD4ML is not installed') + ": 4.2 or newer is needed. Run the setup without --no-download, or 'npx pd4ml install'.");
      failed = true;
    } else {
      console.log('        ' + (version ? 'PD4ML ' + version + ' is too old' : 'PD4ML is not installed') + ': downloading the current build from pd4ml.com ...');
      try {
        await converter.close();
        pd4ml.install('latest', { quiet: true });
        converter = new Converter(config);
      } catch (e) {
        bad('PD4ML could not be downloaded: ' + e.message);
        failed = true;
      }
    }
  }
  if (!failed) {
    version = await versionNow();
    if (!version) {
      bad('PD4ML does not start' + (own ? ' with the classpath that is set (PD4ML_CLASSPATH / PD4ML_CLASSPATH_FILE)' : ''));
      failed = true;
    } else if (tooOld(version)) {
      bad('PD4ML ' + version + ': 4.2 or newer is needed');
      failed = true;
    } else {
      ok('PD4ML ' + version + (own ? ' (the classpath that is set)' : ''));
    }
  }

  if (!failed) {
    // 5. the fonts of the machine
    if (config.systemFonts === false) {
      note('system fonts are switched off (PD4ML_SYSTEM_FONTS): only the built-in fonts');
    } else if (o.fonts) {
      try {
        const { fonts } = await converter.run('fonts', null);
        if (fonts.length) {
          ok(fonts.length + ' font families of this machine are indexed');
        } else {
          note('no fonts of this machine were indexed: PD4ML uses its built-in fonts');
        }
      } catch (e) {
        note('the fonts could not be indexed (' + e.message + '): PD4ML uses its built-in fonts');
      }
    } else {
      note('fonts: indexed with the first conversion');
    }

    // 6. the templates folder
    try {
      fs.mkdirSync(config.templateDir, { recursive: true });
      const count = fs.readdirSync(config.templateDir).length;
      ok('templates folder: ' + config.templateDir + ' (' + count + ' entr' + (count === 1 ? 'y' : 'ies') + ')');
    } catch (e) {
      note('templates folder ' + config.templateDir + ': ' + e.message);
    }

    // 7. a conversion
    try {
      const r = await converter.run('convert', { html: '<h1>Setup</h1><p>PD4ML converts this page.</p>', css: '', format: 'pdf', options: {} });
      const data = Buffer.from(r.data);
      if (data.slice(0, 5).toString('latin1') !== '%PDF-') {
        throw new Error('the result is not a PDF');
      }
      ok('test conversion: a PDF of ' + data.length + ' bytes, ' + (r.pages || 1) + ' page');
      if (r.evaluation) {
        note('PD4ML runs in evaluation mode and marks its output: set PD4ML_LICENSE (or --license) to a serial number or license file URL');
      } else {
        ok('PD4ML license: accepted');
      }
    } catch (e) {
      bad('test conversion: ' + e.message);
      failed = true;
    }
  }
  await converter.close();

  console.log('');
  if (failed) {
    console.log('The setup did not finish: see FAIL above.');
    return 1;
  }
  console.log("Ready. Start the editor with 'npm start' (or 'pd4ml-jodit --open'): http://" + config.host + ':' + config.port + '/');
  return 0;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  run({ download: !args.includes('--no-download'), fonts: !args.includes('--no-fonts') })
    .then(code => process.exit(code), e => { console.error(e.message); process.exit(1); });
}

module.exports = { run };
