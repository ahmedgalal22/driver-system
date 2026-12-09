/**
 * get-production-deps.js — deterministic production dependency resolver
 * Uses package-lock.json (authoritative) to distinguish prod vs dev.
 * Production = packages where `dev !== true` (including optional peer).
 * Returns array of package paths like "node_modules/express" and "node_modules/body-parser"
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

export function getProductionDepPaths() {
  const lockPath = path.join(root, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const pkgs = lock.packages || {};
  const prod = [];
  for (const [pkgPath, meta] of Object.entries(pkgs)) {
    if (pkgPath === '') continue; // root
    if (meta.dev) continue; // dev dependency — exclude
    prod.push(pkgPath); // e.g., node_modules/express
  }
  prod.sort();
  return prod;
}

export function getDevDepPaths() {
  const lockPath = path.join(root, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const pkgs = lock.packages || {};
  const dev = [];
  for (const [pkgPath, meta] of Object.entries(pkgs)) {
    if (pkgPath === '') continue;
    if (meta.dev) dev.push(pkgPath);
  }
  dev.sort();
  return dev;
}

// CLI: node electron/get-production-deps.js [--json|--dev]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = process.argv[2];
  if (flag === '--dev') {
    console.log(getDevDepPaths().join('\n'));
  } else if (flag === '--json') {
    console.log(JSON.stringify(getProductionDepPaths(), null, 2));
  } else {
    console.log(`Production packages: ${getProductionDepPaths().length}`);
    console.log(getProductionDepPaths().join('\n'));
    console.log(`\nDev packages: ${getDevDepPaths().length}`);
  }
}
