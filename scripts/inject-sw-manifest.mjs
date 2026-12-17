#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_CLIENT = path.resolve(__dirname, '..', 'dist', 'client');

async function walkFiles(dir, baseDir = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      // Skip large on-demand neural weights & WASM from initial shell precache
      if (rel === 'models' || rel === 'wasm') continue;
      results.push(...(await walkFiles(full, baseDir)));
    } else if (entry.isFile()) {
      if (rel === 'sw.js' || rel.endsWith('.map') || rel.endsWith('.wasm')) continue;
      results.push('/' + rel);
    }
  }
  return results;
}

async function main() {
  const swPath = path.join(DIST_CLIENT, 'sw.js');
  const swSource = await fs.readFile(swPath, 'utf8');

  const files = await walkFiles(DIST_CLIENT);
  const precacheList = Array.from(new Set(['/', ...files])).sort();

  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(precacheList))
    .digest('hex')
    .slice(0, 10);

  const buildTag = `v1-${hash}`;
  const updated = swSource
    .replace(/\/\*__CACHE_VERSION__\*\/\s*'[^']*'/, `'${buildTag}'`)
    .replace(
      /\/\*__PRECACHE_MANIFEST__\*\/\s*\[[\s\S]*?\]/,
      JSON.stringify(precacheList, null, 2)
    );

  await fs.writeFile(swPath, updated, 'utf8');

  // Stamp exact deterministic buildId into dist/client/version.json so Server + SW + Client share one build fingerprint
  const distVersionPath = path.join(DIST_CLIENT, 'version.json');
  try {
    const rawVer = JSON.parse(await fs.readFile(distVersionPath, 'utf8'));
    rawVer.buildId = buildTag;
    await fs.writeFile(distVersionPath, JSON.stringify(rawVer, null, 2) + '\n', 'utf8');
  } catch {
    // Optional if version.json absent
  }

  console.log(
    `[inject-sw-manifest] Embedded ${precacheList.length} shell URLs into dist/client/sw.js (cache=offgridpwa-shell-${buildTag})`
  );
}

main().catch((err) => {
  console.error('[inject-sw-manifest] FAILED:', err);
  process.exit(1);
});
