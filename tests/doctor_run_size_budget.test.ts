import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const budget = resolve('tools/check_size_budget.mjs');
const prefix = 'doctor-run/course/assets/bgm/';
const tracks = ['alpha', 'beta', 'gamma'].map((name) => `${prefix}guai-dao-${name}.mp3`);

function withFixture(run: (root: string, put: (path: string, value: string | Buffer) => void, check: () => { status: number | null; output: string }) => void) {
  const root = mkdtempSync(join(tmpdir(), 'beatgarden-size-'));
  function put(path: string, value: string | Buffer) {
    const dest = join(root, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, value);
  }
  const check = () => {
    const r = spawnSync(process.execPath, [budget], { cwd: root, encoding: 'utf8', timeout: 15000 });
    if (r.error) throw r.error;
    return { status: r.status, output: r.stdout + r.stderr };
  };
  try {
    put('dist/index.html', '<script src="/assets/entry.js"></script>');
    put('dist/assets/entry.js', 'const entry = 1;');
    put('dist/assets/lazy.js', 'const lazy = 2;');
    for (const name of ['manifest.webmanifest', 'icons/beatgarden.svg', 'icons/beatgarden-192.png', 'icons/beatgarden-512.png']) put(`dist/${name}`, 'fixture');
    put('public/sw.js', `// modulepreload
      if (requestUrl.pathname.startsWith(scopePath + 'doctor-run/')) return;`);
    put('dist/sw.js', readFileSync(join(root, 'public/sw.js')));
    put('dist/doctor-run/course/index.html', `<script>const M4=${JSON.stringify(tracks.map((name) => name.replace('doctor-run/course/', '')))};let B={};B.preload="none";</script>`);
    run(root, put, check);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
function addTracks(put: (path: string, value: string | Buffer) => void, bytes = [4_193_110, 4_441_940, 4_441_942]) {
  tracks.forEach((name, i) => put(`dist/${name}`, Buffer.alloc(bytes[i], 7 + i)));
}

test('legacy no-BGM preview and normal three-track optional budget pass', () => withFixture((_root, put, check) => {
  assert.equal(check().status, 0);
  addTracks(put);
  const r = check();
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /tracks=3.*raw=13077\.0 kB/);
  assert.match(r.output, /PASS initialJsGzip/);
}));

test('non-BGM raw limit is unchanged even with approved optional music', () => withFixture((_root, put, check) => {
  addTracks(put, [1, 1, 1]);
  put('dist/doctor-run/oversize.bin', Buffer.alloc(7_000_001));
  const r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run optional non-BGM preview size or isolation/);
}));

test('non-BGM gzip limit is unchanged even with approved optional music', () => withFixture((_root, put, check) => {
  addTracks(put, [1, 1, 1]);
  put('dist/doctor-run/oversize.bin', randomBytes(2_701_000));
  const r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run optional non-BGM preview size or isolation/);
}));

test('reject one oversized approved BGM asset and reject total above cap', () => withFixture((_root, put, check) => {
  addTracks(put, [4_500_001, 1, 1]);
  let r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run BGM whitelist or streaming size budget/);
  addTracks(put, [4_400_000, 4_400_000, 4_400_001]);
  r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run BGM whitelist or streaming size budget/);
}));

test('reject unknown BGM asset or missing approved track', () => withFixture((root, put, check) => {
  addTracks(put, [1, 1, 1]);
  put(`dist/${prefix}unknown.mp3`, 'unauthorized');
  let r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run BGM whitelist or streaming size budget/);
  rmSync(join(root, 'dist', prefix, 'unknown.mp3'));
  rmSync(join(root, 'dist', tracks[2]));
  r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run BGM whitelist or streaming size budget/);
}));

test('core entry cannot import preview BGM; static preload or SW cache reference fails', () => withFixture((_root, put, check) => {
  addTracks(put, [1, 1, 1]);
  put('dist/index.html', `<script src="/assets/entry.js"></script><link rel="modulepreload" href="/${tracks[0]}">`);
  let r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run optional non-BGM preview size or isolation/);
  put('dist/index.html', '<script src="/assets/entry.js"></script>');
  put('dist/doctor-run/course/index.html', `<link rel="preload" href="assets/bgm/guai-dao-alpha.mp3"><script>const M4=${JSON.stringify(tracks.map((name) => name.replace('doctor-run/course/', '')))};B.preload="none";</script>`);
  r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run BGM startup\/PWA isolation/);
  put('dist/doctor-run/course/index.html', `<script>const M4=${JSON.stringify(tracks.map((name) => name.replace('doctor-run/course/', '')))};B.preload="none";</script>`);
  put('dist/sw.js', `const bad = '/${tracks[0]}';`);
  r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL Doctor Run BGM startup\/PWA isolation/);
}));

test('old core initial JavaScript and dist raw hard gates still fail independently', () => withFixture((_root, put, check) => {
  addTracks(put, [1, 1, 1]);
  put('dist/assets/entry.js', randomBytes(116_000));
  let r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL initialJsGzip/);
  put('dist/assets/entry.js', 'const entry = 1;');
  put('dist/assets/core-too-large.bin', Buffer.alloc(16_000_001));
  r = check();
  assert.equal(r.status, 1);
  assert.match(r.output, /FAIL distRaw/);
}));
