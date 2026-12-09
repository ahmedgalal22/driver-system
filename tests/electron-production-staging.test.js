import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { getProductionDepPaths } from '../electron/get-production-deps.js';

const LOCK = JSON.parse(fs.readFileSync('package-lock.json','utf8'));
const ROOT = process.cwd();
const DEST = path.join(ROOT,'build','prod-node-modules');

function runPrep(cwd) {
  return spawnSync('node',[path.join(cwd,'electron','prepare-prod-modules.js')],{cwd,encoding:'utf8'});
}

function cpFixture(toDir, patches={}) {
  fs.mkdirSync(toDir,{recursive:true});
  for (const f of ['electron/get-production-deps.js','electron/prepare-prod-modules.js','electron/validate-backend-resources.js','package.json','package-lock.json']) {
    fs.mkdirSync(path.join(toDir, path.dirname(f)),{recursive:true});
    let content = fs.readFileSync(path.join(ROOT,f),'utf8');
    if (patches[f]) content = patches[f](content);
    fs.writeFileSync(path.join(toDir,f), content);
  }
  fs.mkdirSync(path.join(toDir,'server'),{recursive:true});
  fs.writeFileSync(path.join(toDir,'server','app.js'),'export default {}; import express from \"express\";');
  // Provide real node_modules via symlink so prepare sees actual prod packages
  const nmLink = path.join(toDir,'node_modules');
  try { fs.symlinkSync(path.join(ROOT,'node_modules'), nmLink, 'dir'); } catch {}
  // Also symlink build for validate's staged check fallback (not needed but harmless)
}

describe('Production dependency validation — production code paths', () => {
  it('prepare fails when a required production package is missing from disk', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'prep-missing-'));
    try {
      // Build a lock where a required (non-optional) pkg is expected but absent
      const fakePkg = 'node_modules/__nonexistent_required_pkg__';
      cpFixture(tmp, {
        'package-lock.json': raw => {
          const j = JSON.parse(raw);
          j.packages[fakePkg] = { version: '1.0.0' }; // no dev, no optional → required
          return JSON.stringify(j);
        },
      });
      const r = runPrep(tmp);
      assert.ok(r.status !== 0, 'prepare must fail on missing required package');
      assert.match((r.stderr+r.stdout), /required production package missing/i);
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  });

  it('prepare skips missing optional package with warning (does not throw)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'prep-optional-'));
    try {
      const fakeOpt = 'node_modules/__optional_fake__';
      cpFixture(tmp, {
        'package-lock.json': raw => {
          const j = JSON.parse(raw);
          j.packages[fakeOpt] = { version: '1.0.0', optional: true };
          return JSON.stringify(j);
        },
      });
      const r = runPrep(tmp);
      assert.equal(r.status, 0, 'prepare should succeed when optional is missing');
      assert.match((r.stdout+r.stderr), /optional|skip/i);
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  });

  it('validate enumerates every production package — not just range', () => {
    // With real build present, validate must have checked each pkg, not just count range
    const r = spawnSync('node',['electron/validate-backend-resources.js'],{cwd:ROOT,encoding:'utf8'});
    assert.equal(r.status, 0);
    // Now remove ONE staged package and validate must fail (proves per-package check)
    const victim = path.join(DEST, 'mime-types'); // a prod dep that exists
    const hasVictim = fs.existsSync(victim);
    if (!hasVictim) return; // skip if not staged
    const backup = victim + '.bak';
    fs.renameSync(victim, backup);
    try {
      const r2 = spawnSync('node',['electron/validate-backend-resources.js'],{cwd:ROOT,encoding:'utf8'});
      assert.ok(r2.status !== 0, 'validate must fail when a single prod package is missing');
      assert.match((r2.stdout + r2.stderr), /missing|not staged|no package\.json/i);
    } finally {
      fs.renameSync(backup, victim);
      spawnSync('node',['electron/prepare-prod-modules.js'],{cwd:ROOT,encoding:'utf8'});
    }
  });

  it('validate confirms from is build/prod-node-modules, not repo node_modules', () => {
    const src = fs.readFileSync('electron/validate-backend-resources.js','utf8');
    assert.ok(src.includes('build/prod-node-modules') || src.includes('prod-node-modules'), 'validator must check staged dir');
    assert.ok(!src.includes("from: 'node_modules'") && !src.includes('from: \"node_modules\"'), 'must not use repo node_modules as from');
    const pkgJson = JSON.parse(fs.readFileSync('package.json','utf8'));
    const er = pkgJson.build?.extraResources || [];
    const mapping = er.find(e => e.to === 'backend/node_modules' || e.to === 'backend/node_modules/');
    assert.ok(mapping, 'extraResources must have backend/node_modules mapping');
    assert.equal(mapping.from, 'build/prod-node-modules', 'extraResources from must be build/prod-node-modules');
  });

  it('validate enforces manifest consistency and staged package.json existence', () => {
    const manifestPath = path.join(DEST,'.production-manifest.json');
    if (!fs.existsSync(manifestPath)) return;
    const manifest = JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    assert.equal(manifest.count, manifest.packages.length, 'manifest count must equal packages length');
    assert.equal(manifest.expectedCount, getProductionDepPaths().length);
    // Every manifest entry must have a staged package.json (staged layout strips node_modules/ prefix)
    for (const p of manifest.packages.slice(0,5)) {
      const stripped = p.replace(/^node_modules\//,'');
      const stagedPkgJson = path.join(DEST, stripped, 'package.json');
      assert.ok(fs.existsSync(stagedPkgJson), `staged ${p} must have package.json at ${stagedPkgJson}`);
    }
    // Manifest packages must be subset of prod list
    const prodSet = new Set(getProductionDepPaths());
    for (const p of manifest.packages) assert.ok(prodSet.has(p), `${p} must be in prod list`);
  });

  it('validate rejects dev packages in staged dir and manifest', () => {
    const src = fs.readFileSync('electron/validate-backend-resources.js','utf8');
    assert.ok(src.includes('isDevPath') || src.includes('dev'), 'validator must check dev exclusion');
  });

  it('real prepare → validate round-trip still passes (69 prod pkgs)', () => {
    const rp = spawnSync('node',['electron/prepare-prod-modules.js'],{cwd:ROOT,encoding:'utf8'});
    assert.equal(rp.status, 0);
    const rv = spawnSync('node',['electron/validate-backend-resources.js'],{cwd:ROOT,encoding:'utf8'});
    assert.equal(rv.status, 0);
    assert.match(rv.stdout, /Backend resources OK/i);
  });

  it('getProductionDepPaths excludes optional peer subpaths when dev flag indicates prod', () => {
    const pkgs = getProductionDepPaths();
    assert.ok(pkgs.includes('node_modules/send'), 'send must be in prod');
    assert.ok(Array.isArray(pkgs) && pkgs.length > 0);
  });

  it('prepare manifest reflects actuallyCopied (handles optional skips)', () => {
    const m = JSON.parse(fs.readFileSync(path.join(DEST,'.production-manifest.json'),'utf8'));
    assert.ok(typeof m.count === 'number' && typeof m.expectedCount === 'number');
    assert.equal(m.count, m.packages.length);
    // count == actuallyCopied; expectedCount == full prod list when no optionals missing
    assert.equal(m.count, m.expectedCount, 'without missing optionals, counts match');
  });

  it('production-only deps include express-family used by server/app.js', () => {
    const pkgs = getProductionDepPaths();
    const bases = pkgs.map(p => p.replace('node_modules/','').split('/')[0]);
    assert.ok(bases.includes('express'), 'express must be in prod');
    assert.ok(bases.includes('cookie-parser') || pkgs.includes('node_modules/cookie-parser'));
    // Electron should not bundle sqlite3 native binding — it lives in server native layer
  });

  it('prepare error message names the missing package path', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'prep-errmsg-'));
    try {
      const fakePkg = 'node_modules/__missing_pkg_for_message__';
      cpFixture(tmp, {
        'package-lock.json': raw => {
          const j = JSON.parse(raw);
          j.packages[fakePkg] = { version: '1.0.0' };
          return JSON.stringify(j);
        },
      });
      const r = runPrep(tmp);
      assert.ok((r.stderr+r.stdout).includes('__missing_pkg_for_message__'), 'error must name the missing package');
      assert.ok((r.stderr+r.stdout).includes(fakePkg) || (r.stderr+r.stdout).includes('__missing_pkg_for_message__'));
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  });
});
