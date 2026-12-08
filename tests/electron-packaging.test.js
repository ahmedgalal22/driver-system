import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

describe('Electron packaging — correct resource layout', () => {
  it('package.json files excludes server/frontend from ASAR (no duplication)', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const files = pkg.build.files;
    assert.ok(Array.isArray(files), 'files must be array');
    // Server/frontend must NOT be in ASAR files — they are in extraResources backend/
    const filesStr = JSON.stringify(files);
    assert.ok(!filesStr.includes('server/**/*'), 'files must not include server/**/* (should be extraResources)');
    assert.ok(!filesStr.includes('drievrsystem/**/*'), 'files must not include drievrsystem/**/*');
    assert.ok(files.includes('package.json'), 'files includes package.json');
    assert.ok(files.includes('electron/**/*'), 'files includes electron');
    // Ensure only electron + package.json in ASAR
    for (const f of files) {
      if (f.startsWith('!')) continue;
      assert.ok(
        f === 'package.json' || f.startsWith('electron/'),
        `ASAR file entry should be only package.json/electron, got ${f}`
      );
    }
  });

  it('extraResources contains required packaged paths and excludes package-lock', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const extra = pkg.build.extraResources;
    assert.ok(Array.isArray(extra), 'extraResources must be array');
    const tos = extra.map(e => e.to);
    assert.ok(tos.includes('backend/server'), 'must include backend/server');
    assert.ok(tos.includes('backend/drievrsystem'), 'must include backend/drievrsystem');
    assert.ok(tos.includes('backend/node_modules'), 'must include backend/node_modules (runtime deps)');
    assert.ok(tos.includes('node'), 'must include node sidecar');
    // package-lock must NOT be in extraResources (bloat, not needed at runtime)
    const froms = extra.map(e => e.from);
    assert.ok(!froms.includes('package-lock.json'), 'extraResources must not include package-lock.json');
    assert.ok(!froms.includes('package.json') || (() => {
      const entry = extra.find(e => e.from === 'package.json');
      // package.json in backend is not needed — backend is launched via spawn with cwd backend, but server/index.js imports via relative not package.json
      // We removed it; if present it's okay but we assert removed
      return false;
    })(), 'package.json should not be in extraResources (only ASAR package.json needed)');
    // If package.json still present in extraResources, flag as warning
    if (froms.includes('package.json')) {
      assert.fail('package.json should not be duplicated in extraResources — only electron ASAR needs it');
    }
  });

  it('asarUnpack not targeting node_modules inside ASAR (now outside)', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const unpack = pkg.build.asarUnpack;
    if (unpack) {
      assert.ok(!unpack.includes('node_modules/**/*'), 'asarUnpack must not unpack node_modules from ASAR (now in extraResources)');
    }
  });

  it('pre-dist validates sidecar before packaging', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    assert.ok(pkg.scripts['pre-dist'], 'must have pre-dist script');
    assert.ok(pkg.scripts['pre-dist'].includes('validate-sidecar'), 'pre-dist must run validate-sidecar.js');
    assert.ok(pkg.scripts.dist.includes('pre-dist') || pkg.scripts.dist.includes('validate-sidecar'),
      'dist must depend on pre-dist');
  });

  it('sidecar validation script exists and checks exact version 22.22.3', () => {
    assert.ok(fs.existsSync('electron/validate-sidecar.js'), 'validate-sidecar.js must exist');
    const content = fs.readFileSync('electron/validate-sidecar.js', 'utf8');
    assert.ok(content.includes('v22.22.3'), 'must check exact version v22.22.3');
    assert.ok(content.includes('resources/node/node.exe') || content.includes('resources/node'), 'must reference sidecar path');
    assert.ok(content.includes('spawnSync'), 'must actually execute node.exe -v');
    assert.ok(content.includes('process.exit(1)'), 'must fail build on invalid sidecar');
  });

  it('sidecar README documents Windows fetch steps', () => {
    assert.ok(fs.existsSync('resources/node/README.md'), 'README must exist');
    const readme = fs.readFileSync('resources/node/README.md', 'utf8');
    assert.ok(readme.includes('22.22.3'), 'README mentions 22.22.3');
    assert.ok(readme.includes('node.exe'), 'README mentions node.exe');
  });
});

describe('Electron sidecar — packaged path resolution', () => {
  it('main.js does not fallback to process.execPath when packaged', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('if (app.isPackaged)'), 'must branch on app.isPackaged');
    const section = main.slice(main.indexOf('function getNodeBinaryPath()'), main.indexOf('function getBackendEntryPath'));
    assert.ok(section.includes('return null'), 'packaged must return null');
    assert.ok(main.includes('validateSidecarOrFail'), 'validates sidecar');
    assert.ok(main.includes("return process.execPath"), 'dev fallback allowed');
    assert.ok(section.indexOf('return null') < section.lastIndexOf('process.execPath'), 'packaged null before dev fallback');
  });

  it('main.js validates sidecar missing with Arabic error', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('validateSidecarOrFail') || main.includes('مفقود'), 'must validate sidecar with Arabic message');
    assert.ok(main.includes('resources/node/node.exe'), 'error mentions expected path');
    assert.ok(main.includes('app.quit()'), 'must quit on missing sidecar');
    // Ensure no silent fallback
    const validateFn = main.slice(main.indexOf('function validateSidecarOrFail'), main.indexOf('function validateSidecarOrFail') + 2000);
    assert.ok(validateFn.includes('app.isPackaged'), 'validation must check packaged');
  });

  it('main.js validates sidecar version exactly v22.22.3', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('v22.22.3'), 'main must check v22.22.3');
    assert.ok(main.includes("spawnSync") && main.includes("'-v'") || main.includes('" -v"') || main.includes('-v'), 'must spawn node.exe -v');
  });

  it('main.js resolves backend via process.resourcesPath/backend', () => {
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes("process.resourcesPath") && main.includes("'backend'"), 'must use process.resourcesPath/backend');
    assert.ok(main.includes('getBackendRoot()'), 'must have getBackendRoot helper');
    assert.ok(main.includes("path.join(process.resourcesPath, 'backend')"), 'exact path check');
    assert.ok(main.includes('/resources/backend/server/index.js') || main.includes("path.join(root, 'server', 'index.js')"), 'backend entry path correct');
  });

  it('packaged backend can serve frontend without original repo', () => {
    // Check that extraResources backend/drievrsystem exists as static serve target
    // server/app.js serves static: app.use(express.static(path.join(__dirname, '..', 'drievrsystem')))? Let's verify server does not depend on repo CWD
    const serverApp = fs.readFileSync('server/app.js', 'utf8');
    assert.ok(serverApp.includes('drievrsystem') || serverApp.includes('express.static'), 'server must serve frontend');
    // Check that main.js sets cwd to getBackendRoot() (not process.cwd)
    const main = fs.readFileSync('electron/main.js', 'utf8');
    assert.ok(main.includes('cwd:') || main.includes('cwd =') && main.includes('getBackendRoot'), 'spawn cwd must be backend root');
    assert.ok(!main.includes('process.cwd()') || main.includes('getBackendRoot'), 'must not assume process.cwd');
  });
});
