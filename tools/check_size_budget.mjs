import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

const DIST = 'dist';
const WARN = {
  initialJsGzip: 100_000,
  initialPayloadGzip: 102_000,
  pwaPrecacheGzip: 135_000,
  largestLazyJsGzip: 360_000,
  runtimeAssetsGzip: 535_000,
  distRaw: 14_000_000,
};
const HARD = {
  initialJsGzip: 115_000,
  initialPayloadGzip: 118_000,
  pwaPrecacheGzip: 155_000,
  largestLazyJsGzip: 410_000,
  runtimeAssetsGzip: 610_000,
  distRaw: 16_000_000,
};

const files = walk(DIST).map((file) => {
  const bytes = readFileSync(file);
  return { path: file, relative: relative(DIST, file), raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
});
const doctorRun = files.filter((file) => file.relative.startsWith('doctor-run/'));
const coreFiles = files.filter((file) => !file.relative.startsWith('doctor-run/'));
const byUrl = new Map(files.map((file) => [`/${file.relative}`, file]));
const index = readFileSync(join(DIST, 'index.html'), 'utf8');
const initialUrls = extractEntryAssets(index);
const initialFiles = initialUrls.map(resolveDistAsset);
const initialJs = initialFiles.filter((file) => file.relative.endsWith('.js'));
const runtime = coreFiles.filter((file) => !file.relative.endsWith('.map'));
const lazyJs = runtime.filter((file) => file.relative.endsWith('.js') && !initialFiles.includes(file));
const shell = ['./', './index.html', './manifest.webmanifest', './icons/beatgarden.svg', './icons/beatgarden-192.png', './icons/beatgarden-512.png'];
const precacheFiles = [...shell.map(resolveShellAsset), ...initialFiles];
const metrics = {
  initialJsGzip: sum(initialJs, 'gzip'),
  initialPayloadGzip: sum([resolveDistAsset('/index.html'), ...initialFiles], 'gzip'),
  pwaPrecacheGzip: sum(precacheFiles, 'gzip'),
  largestLazyJsGzip: Math.max(0, ...lazyJs.map((file) => file.gzip)),
  runtimeAssetsGzip: sum(runtime, 'gzip'),
  distRaw: sum(coreFiles, 'raw'),
};

const serviceWorker = readFileSync('public/sw.js', 'utf8');
if (!serviceWorker.includes('modulepreload')) throw new Error('Service worker must explicitly precache modulepreload dependencies.');
if (files.some((file) => file.relative.endsWith('.map') && serviceWorker.includes(file.relative))) throw new Error('Source maps must not be explicitly precached.');

let failed = false;
// Full-length music is an optional, user-gesture-started streaming cost, not
// part of the visual preview or core/PWA startup. Keep the original preview
// and isolation gates; report size of the specifically approved additions.
const BGM_DIR = 'doctor-run/course/assets/bgm/';
const BGM_TRACKS = ['alpha', 'beta', 'gamma'].map((name) => `${BGM_DIR}guai-dao-${name}.mp3`);
const BGM_WARN_TRACK = 4_500_000;
const BGM_WARN_TOTAL = 13_200_000;
if (doctorRun.length) {
  const previewBgm = doctorRun.filter((file) => file.relative.startsWith(BGM_DIR));
  const previewOther = doctorRun.filter((file) => !file.relative.startsWith(BGM_DIR));
  const previewRaw = sum(previewOther, 'raw');
  const previewGzip = sum(previewOther, 'gzip');
  // All of Doctor Run, including BGM, remains forbidden in the core entry.
  const initialContainsPreview = initialFiles.some((file) => doctorRun.includes(file));
  if (previewRaw > 7_000_000 || previewGzip > 2_700_000 || initialContainsPreview) {
    console.error('FAIL Doctor Run optional non-BGM preview size or isolation');
    failed = true;
  }
  console.log(`INFO isolated Doctor Run non-BGM preview: raw=${format(previewRaw)} gzip=${format(previewGzip)}`);
  if (previewBgm.length) {
    const names = new Set(previewBgm.map((file) => file.relative));
    const exactlyApprovedTracks = names.size === BGM_TRACKS.length && BGM_TRACKS.every((name) => names.has(name));
    const bgmRaw = sum(previewBgm, 'raw');
    const bgmGzip = sum(previewBgm, 'gzip');
    if (!exactlyApprovedTracks) {
      console.error('FAIL Doctor Run BGM whitelist');
      failed = true;
    }
    for (const file of previewBgm) {
      const state = file.raw > BGM_WARN_TRACK || file.gzip > BGM_WARN_TRACK ? 'WARN' : 'INFO';
      console.log(`${state} optional Doctor Run BGM track: ${file.relative} raw=${file.raw} bytes gzip=${file.gzip} bytes advisory=${BGM_WARN_TRACK} bytes`);
    }
    if (bgmRaw > BGM_WARN_TOTAL || bgmGzip > BGM_WARN_TOTAL) {
      console.warn(`WARN optional Doctor Run BGM total exceeds advisory: raw=${bgmRaw} bytes gzip=${bgmGzip} bytes advisory=${BGM_WARN_TOTAL} bytes`);
    }
    const courseHtml = readFileSync(join(DIST, 'doctor-run/course/index.html'), 'utf8');
    const sourceTags = [...courseHtml.matchAll(/<(?:audio|source|link|script)\b[^>]*>/gi)];
    const staticBgm = sourceTags.some(([tag]) => /(?:assets\/bgm\/|guai-dao-(?:alpha|beta|gamma)\.mp3)/i.test(tag));
    const approvedLocalUrls = BGM_TRACKS.every((name) => courseHtml.includes(name.replace('doctor-run/course/', '')));
    const noPreload = /\bpreload\s*=\s*["']none["']/.test(courseHtml);
    const workerExcludesPreview = serviceWorker.includes("requestUrl.pathname.startsWith(scopePath + 'doctor-run/')");
    const coreTextFiles = coreFiles.filter((file) => /\.(?:html|js|mjs|json|webmanifest)$/.test(file.relative));
    const bgmReference = /guai-dao-(?:alpha|beta|gamma)\.mp3|doctor-run\/course\/assets\/bgm\//;
    const coreReferencesBgm = bgmReference.test(serviceWorker) || coreTextFiles.some((file) => bgmReference.test(readFileSync(file.path, 'utf8')));
    if (staticBgm || !approvedLocalUrls || !noPreload || !workerExcludesPreview || coreReferencesBgm) {
      console.error('FAIL Doctor Run BGM startup/PWA isolation');
      failed = true;
    }
    console.log(`INFO optional Doctor Run BGM: tracks=${previewBgm.length} raw=${format(bgmRaw)} gzip=${format(bgmGzip)} advisory=${format(BGM_WARN_TOTAL)}`);
  }
  console.log(`INFO Doctor Run total optional package: raw=${format(sum(doctorRun, 'raw'))} gzip=${format(sum(doctorRun, 'gzip'))}`);
}
for (const [name, value] of Object.entries(metrics)) {
  const state = value > HARD[name] ? 'FAIL' : value > WARN[name] ? 'WARN' : 'PASS';
  if (state === 'FAIL') failed = true;
  console.log(`${state.padEnd(4)} ${name.padEnd(24)} ${format(value)}  warn=${format(WARN[name])} hard=${format(HARD[name])}`);
}
console.log(`INFO initial assets: ${initialFiles.map((file) => file.relative).join(', ')}`);
console.log(`INFO largest lazy JS: ${lazyJs.sort((a, b) => b.gzip - a.gzip)[0]?.relative ?? 'none'}`);
if (failed) process.exitCode = 1;

function extractEntryAssets(html) {
  const values = [];
  for (const match of html.matchAll(/<(script|link)\b[^>]*>/gi)) {
    const tag = match[0];
    const attributes = Object.fromEntries([...tag.matchAll(/([^\s=]+)\s*=\s*["']([^"']*)["']/g)]
      .map((attribute) => [attribute[1].toLowerCase(), attribute[2]]));
    if (match[1].toLowerCase() === 'script' && attributes.src) values.push(attributes.src);
    if (match[1].toLowerCase() === 'link' && attributes.rel?.split(/\s+/).includes('modulepreload') && attributes.href) values.push(attributes.href);
  }
  return [...new Set(values)];
}

function resolveDistAsset(url) {
  const pathname = new URL(url, 'https://example.test/').pathname.replace(/^\/BeatGarden/, '');
  const file = byUrl.get(pathname);
  if (!file) throw new Error(`Production entry references missing asset: ${url}`);
  return file;
}

function resolveShellAsset(url) {
  if (url === './' || url === './index.html') return resolveDistAsset('/index.html');
  return resolveDistAsset(`/${url.replace(/^\.\//, '')}`);
}

function walk(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function sum(values, key) { return values.reduce((total, value) => total + value[key], 0); }
function format(value) { return `${(value / 1000).toFixed(1)} kB`; }
