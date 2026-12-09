/**
 * prepare-prod-modules.js — deterministic staging of production node_modules
 * Copies only production dependencies (dev !== true) from node_modules to build/prod-node-modules
 * for packaging as backend/node_modules. Keeps backend self-contained, offline, no dev bloat.
 *
 * Run: node electron/prepare-prod-modules.js
 * Called by: npm run pre-dist (before electron-builder)
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getProductionDepPaths } from './get-production-deps.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const srcRoot = path.join(root, 'node_modules');
const destRoot = path.join(root, 'build', 'prod-node-modules');

function rimraf(p) {
  if (!fs.existsSync(p)) return;
  fs.rmSync(p, { recursive: true, force: true });
}

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      // Skip hidden/cache
      if (entry === '.cache' || entry === '.bin') continue;
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

export function prepareProdModules() {
  const prodPaths = getProductionDepPaths();
  if (prodPaths.length === 0) {
    throw new Error('No production deps found — package-lock.json may be missing or all dev');
  }

  // Load lock for optional metadata
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const pkgsMeta = lock.packages || {};

  console.log(`[prepare-prod-modules] Production packages: ${prodPaths.length}`);
  rimraf(destRoot);
  fs.mkdirSync(destRoot, { recursive: true });

  let copied = 0;
  const actuallyCopied = [];
  for (const pkgPath of prodPaths) {
    const src = path.join(root, pkgPath);
    const meta = pkgsMeta[pkgPath] || {};
    const isOptional = meta.optional === true;
    if (!fs.existsSync(src)) {
      if (isOptional) {
        console.warn(`[prepare-prod-modules] optional ${pkgPath} missing — skipping (platform ${process.platform})`);
        continue;
      }
      throw new Error(`[prepare-prod-modules] required production package missing: ${pkgPath} → ${src} (not optional, lock expects it)`);
    }
    const dest = path.join(destRoot, pkgPath.replace(/^node_modules\//, ''));
    copyRecursive(src, dest);
    copied++;
    actuallyCopied.push(pkgPath);
  }

  // Manifest must represent actual staged set, not merely expected count
  const manifestPath = path.join(destRoot, '.production-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ generated: new Date().toISOString(), count: actuallyCopied.length, expectedCount: prodPaths.length, packages: actuallyCopied.slice().sort(), expectedPackages: prodPaths.slice().sort() }, null, 2));
  console.log(`[prepare-prod-modules] Copied ${copied}/${prodPaths.length} packages → ${path.relative(root, destRoot)}`);
  return { copied, total: prodPaths.length, actuallyCopied, destRoot };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const res = prepareProdModules();
    console.log(`✓ Prepared ${res.copied} production modules`);
  } catch (e) {
    console.error(`✗ prepare-prod-modules failed: ${e.message}`);
    process.exit(1);
  }
}
