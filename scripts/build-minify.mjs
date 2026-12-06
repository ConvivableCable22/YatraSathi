/**
 * YatraSathi — Production JS/CSS Minifier (Zero Source Maps)
 * Minifies frontend JS & CSS into dist-assets/ using esbuild without altering dev files.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import esbuild from 'esbuild';

const OUT_DIR = 'dist-assets';
const TARGETS = [
  'css/styles.css',
  'css/landing.css',
  'css/app.css',
  'css/download-button.css',
  'css/share-button.css',
  'css/otp-verify.css',
  'shared/ui/search-bar.css',
  'admin/admin.css',
  'agent/agent.css',
  'js/app.js',
  'js/planner.js',
  'js/personal-notes.js',
  'js/download-button.js',
  'js/share-button.js',
  'js/otp-verify.js',
  'shared/ui/search-bar.js',
  'admin/admin.js',
  'agent/agent.js',
  'booking/booking.js',
];

fs.rmSync(OUT_DIR, { recursive: true, force: true });
let totalRaw = 0;
let totalMin = 0;
let totalGz = 0;

for (const rel of TARGETS) {
  if (!fs.existsSync(rel)) continue;
  const loader = rel.endsWith('.css') ? 'css' : 'js';
  const raw = fs.readFileSync(rel);
  const res = await esbuild.transform(raw.toString('utf8'), {
    loader,
    minify: true,
    sourcemap: false,
    legalComments: 'none',
  });
  const outPath = path.join(OUT_DIR, rel);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, res.code);
  const gz = zlib.gzipSync(res.code).length;
  totalRaw += raw.length;
  totalMin += Buffer.byteLength(res.code);
  totalGz += gz;
}

console.log(`Built ${TARGETS.length} minified assets into ${OUT_DIR}/ (no sourcemaps):`);
console.log(`Raw: ${(totalRaw / 1024).toFixed(1)} KB -> Minified: ${(totalMin / 1024).toFixed(1)} KB -> Gzipped: ${(totalGz / 1024).toFixed(1)} KB`);
