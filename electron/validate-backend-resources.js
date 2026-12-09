/**
 * validate-backend-resources.js — packaging guard
 * Verifies:
 *  - build/prod-node-modules contains only production deps (no electron/electron-builder)
 *  - Required runtime deps (express, cookie-parser + transitive) present
 *  - Dev deps excluded
 * Run: node electron/validate-backend-resources.js
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getProductionDepPaths, getDevDepPaths } from './get-production-deps.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

export function validateBackendResources() {
  const errors = [];

  // Check package.json build.extraResources does not point to raw node_modules with dev
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const extra = pkg.build?.extraResources || [];
  const nodeRes = extra.find(e => e.to === 'backend/node_modules' || e.to === 'backend/node_modules/');
  if (!nodeRes) {
    errors.push('package.json build.extraResources must contain backend/node_modules mapping');
    return { ok: false, errors };
  }
  // Must not copy raw node_modules directly (bloat) — must use staged prod or filtered prod
  if (nodeRes.from === 'node_modules' && (!nodeRes.filter || nodeRes.filter.length === 1 && nodeRes.filter[0] === '**/*')) {
    errors.push('build.extraResources backend/node_modules must not copy raw node_modules with filter **/* (includes dev deps electron/electron-builder)');
  }
  // Must point to staged prod directory
  if (nodeRes.from === 'build/prod-node-modules' || nodeRes.from === 'build/prod-node-modules/') {
    // Good — deterministic staging
  } else if (nodeRes.from !== 'node_modules') {
    // Allow other deterministic source but warn if arbitrary
  }

  // Verify staged prod modules if present (after prepare step)
  const staged = path.join(root, 'build', 'prod-node-modules');
  const prodPaths = getProductionDepPaths();
  const devPaths = getDevDepPaths();

  if (fs.existsSync(staged)) {
    // Check staged contains required runtime deps
    const required = ['express', 'cookie-parser'];
    for (const req of required) {
      if (!fs.existsSync(path.join(staged, req))) {
        errors.push(`Staged prod-node-modules missing required ${req}`);
      }
      // Check transitive for express
      if (req === 'express') {
        for (const t of ['finalhandler', 'send', 'body-parser', 'qs']) {
          if (!fs.existsSync(path.join(staged, t))) {
            errors.push(`Staged missing transitive ${t} for express`);
            break;
          }
        }
      }
    }
    // Must not contain electron
    for (const dev of ['electron', 'electron-builder', '@electron/asar', 'app-builder-lib', 'builder-util']) {
      if (fs.existsSync(path.join(staged, dev))) {
        errors.push(`Staged prod-node-modules must not contain dev ${dev}`);
      }
    }
    // Count check
    const stagedCount = fs.readdirSync(staged).filter(f => !f.startsWith('.')).length;
    if (stagedCount > 120) {
      errors.push(`Staged prod-node-modules suspiciously large (${stagedCount} top-level) — likely includes dev`);
    }
    if (stagedCount < 2) {
      errors.push(`Staged prod-node-modules too small (${stagedCount}) — missing deps`);
    }
  } else {
    // Not yet staged — skip staged checks but require config not raw
    if (nodeRes.from === 'node_modules') {
      // We already flagged raw copy as error
    }
  }

  // Verify prod manifest matches actual
  const prodSet = new Set(prodPaths.map(p => p.replace(/^node_modules\//, '').split('/')[0]));
  if (!prodSet.has('express') || !prodSet.has('cookie-parser')) {
    errors.push('package-lock.json production list missing express or cookie-parser — lock may be corrupted');
  }
  if (prodSet.has('electron') || prodSet.has('electron-builder')) {
    errors.push('Production list must not include electron/electron-builder (should be dev)');
  }

  return { ok: errors.length === 0, errors, prodCount: prodPaths.length, devCount: devPaths.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = validateBackendResources();
  if (res.ok) {
    console.log(`✓ Backend resources OK (prod ${res.prodCount}, dev ${res.devCount} excluded)`);
    process.exit(0);
  } else {
    console.error('✗ Backend resources validation failed:');
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
}
