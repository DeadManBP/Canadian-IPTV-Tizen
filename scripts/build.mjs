import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const assetsDir = path.join(distDir, 'assets');
const args = process.argv.slice(2);
const makeWgt = args.indexOf('--wgt') !== -1;

let appVersion = '0.1.0';
const versionIdx = args.indexOf('--version');
if (versionIdx !== -1 && args[versionIdx + 1]) {
  appVersion = args[versionIdx + 1].replace(/^v/i, '');
} else if (process.env.GITHUB_RUN_NUMBER) {
  appVersion = '0.1.' + process.env.GITHUB_RUN_NUMBER;
}

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(assetsDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'main.ts')],
  outfile: path.join(assetsDir, 'app.js'),
  bundle: true,
  format: 'iife',
  target: ['chrome69'],
  platform: 'browser',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __GITHUB_REPO__: JSON.stringify('DeadManBP/Canadian-IPTV-Tizen')
  }
});

// Bundle CSS (also M69 clean)
const cssInput = fs.readFileSync(path.join(rootDir, 'src', 'styles', 'app.css'), 'utf8');
const cssResult = await esbuild.transform(cssInput, {
  loader: 'css',
  minify: true
});
fs.writeFileSync(path.join(assetsDir, 'app.css'), cssResult.code, 'utf8');

// Copy static Tizen files & inject version cleanly into config.xml (keeping 3-part X.Y.Z for Tizen)
const tizenDir = path.join(rootDir, 'tizen');
fs.copyFileSync(path.join(tizenDir, 'index.html'), path.join(distDir, 'index.html'));
fs.copyFileSync(path.join(tizenDir, 'icon.png'), path.join(distDir, 'icon.png'));
if (fs.existsSync(path.join(tizenDir, 'banner.png'))) {
  fs.copyFileSync(path.join(tizenDir, 'banner.png'), path.join(distDir, 'banner.png'));
}

let configXml = fs.readFileSync(path.join(tizenDir, 'config.xml'), 'utf8');
const parts = appVersion.split('.').map((n) => parseInt(n, 10) || 0);
const tizenVer = [parts[0] || 0, parts[1] || 0, parts[2] || 0].join('.');
configXml = configXml.replace(/(<widget\b[^>]*\bversion=")[^"]+(")/, '$1' + tizenVer + '$2');
fs.writeFileSync(path.join(distDir, 'config.xml'), configXml, 'utf8');

console.log('Built dist/ (version ' + tizenVer + ') cleanly for Tizen 5.0+ / Chromium 69.');

if (makeWgt) {
  const wgtName = 'Canadian-IPTV-tizen.wgt';
  const wgtPath = path.join(rootDir, wgtName);
  fs.rmSync(wgtPath, { force: true });
  execFileSync('zip', ['-rq', wgtPath, '.'], { cwd: distDir });
  console.log('Packaged ' + wgtName + ' (' + fs.statSync(wgtPath).size + ' bytes)');
}
