import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REQUIRED_VERSION = 'v22.22.3';
const EXPECTED_MAJOR = 22;
const EXPECTED_MINOR = 22;
const EXPECTED_PATCH = 3;

function getSidecarPath() {
  // From project root: resources/node/node.exe
  // This script lives in electron/ -> project root is ..
  const projectRoot = path.resolve(__dirname, '..');
  return path.join(projectRoot, 'resources', 'node', 'node.exe');
}

function getSidecarPathPackagedCheck() {
  // Not used at runtime — for documentation only
  return getSidecarPath();
}

export function validateSidecar(sidecarPath = getSidecarPath()) {
  const errors = [];

  if (!fs.existsSync(sidecarPath)) {
    errors.push(`Sidecar missing: ${sidecarPath}`);
    errors.push(`Fetch it: https://nodejs.org/dist/v22.22.3/node-v22.22.3-win-x64.zip`);
    errors.push(`See resources/node/README.md`);
    return { ok: false, errors, path: sidecarPath, version: null };
  }

  try {
    const stat = fs.statSync(sidecarPath);
    if (stat.size < 10 * 1024 * 1024) {
      errors.push(`Sidecar file suspiciously small (${stat.size} bytes): ${sidecarPath}`);
      return { ok: false, errors, path: sidecarPath, version: null };
    }
  } catch (e) {
    errors.push(`Cannot stat sidecar: ${e.message}`);
    return { ok: false, errors, path: sidecarPath, version: null };
  }

  // Verify version is exactly 22.22.3
  const result = spawnSync(sidecarPath, ['-v'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  if (result.error) {
    errors.push(`Failed to execute sidecar to check version: ${result.error.message}`);
    return { ok: false, errors, path: sidecarPath, version: null };
  }
  if (result.status !== 0) {
    errors.push(`Sidecar exited with ${result.status} when checking version`);
    if (result.stderr) errors.push(result.stderr.trim().slice(0, 500));
    return { ok: false, errors, path: sidecarPath, version: null };
  }

  const version = String(result.stdout || '').trim();
  if (version !== REQUIRED_VERSION) {
    errors.push(`Sidecar version mismatch: expected ${REQUIRED_VERSION}, got "${version}"`);
    errors.push(`Download correct version: https://nodejs.org/dist/v22.22.3/`);
    return { ok: false, errors, path: sidecarPath, version };
  }

  return { ok: true, errors: [], path: sidecarPath, version };
}

// CLI: node electron/validate-sidecar.js
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const res = validateSidecar();
  if (res.ok) {
    console.log(`✓ Sidecar OK: ${res.path} ${res.version}`);
    process.exit(0);
  } else {
    console.error(`✗ Sidecar validation failed:`);
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
}

export const REQUIRED_SIDECAR_VERSION = REQUIRED_VERSION;
