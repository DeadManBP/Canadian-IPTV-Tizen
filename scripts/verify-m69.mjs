import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import esbuild from 'esbuild';

const distDir = path.join(process.cwd(), 'dist');
const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(distDir, 'assets', 'app.js'), 'utf8');
const appCss = fs.readFileSync(path.join(distDir, 'assets', 'app.css'), 'utf8');
const configXml = fs.readFileSync(path.join(distDir, 'config.xml'), 'utf8');

const failures = [];

if (/type\s*=\s*["']module["']/i.test(indexHtml)) {
  failures.push('index.html must not contain <script type="module"> (fails on Tizen file:// origin)');
}
if (!fs.existsSync(path.join(distDir, 'config.xml'))) {
  failures.push('dist/config.xml is missing');
}
if (!/^<\?xml version="1\.0"/.test(configXml)) {
  failures.push('dist/config.xml must start with <?xml version="1.0" ...?>');
}
if (!/<widget\b[^>]*\bversion="\d+\.\d+\.\d+"/.test(configXml)) {
  failures.push('dist/config.xml missing valid <widget version="X.Y.Z"> attribute');
}
try {
  execFileSync('python3', ['-c', 'import sys, xml.etree.ElementTree as ET; ET.parse(sys.argv[1])', path.join(distDir, 'config.xml')]);
} catch (xmlErr) {
  failures.push('dist/config.xml XML parse failed: ' + (xmlErr instanceof Error ? xmlErr.message : String(xmlErr)));
}
if (!fs.existsSync(path.join(distDir, 'icon.png'))) {
  failures.push('dist/icon.png is missing');
}
if (!/CanIPTVTzn\.CanadianIPTV/.test(configXml)) {
  failures.push('config.xml missing valid <tizen:application id>');
}
if (/\bglobalThis\b/.test(appJs)) {
  failures.push('Built JS contains globalThis (unsupported in Chromium 69)');
}
if (/\.(flat|flatMap|at)\(/.test(appJs)) {
  failures.push('Built JS contains post-M69 Array prototype helper (.flat/.flatMap/.at)');
}
if (/Object\.fromEntries|Promise\.allSettled/.test(appJs)) {
  failures.push('Built JS contains post-M69 Object.fromEntries or Promise.allSettled');
}
if (/display\s*:\s*flex[^}]*?\bgap\s*:/.test(appCss) || /([;{]\s*gap\s*:)/.test(appCss)) {
  failures.push('Built CSS contains flex gap property (unsupported in Chromium 69)');
}

// Re-parse built output strictly targeting chrome69 (esbuild throws if any syntax needs newer JS)
try {
  await esbuild.transform(appJs, { loader: 'js', target: 'chrome69' });
} catch (err) {
  failures.push('esbuild chrome69 syntax validation failed: ' + err.message);
}

if (failures.length > 0) {
  console.error('Chromium 69 compatibility verification FAILED:');
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}

console.log('Chromium 69 compatibility check PASSED (' + appJs.length + 'B JS, ' + appCss.length + 'B CSS).');
