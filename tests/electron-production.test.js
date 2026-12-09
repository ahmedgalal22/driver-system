import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

describe('Electron production packaging — backend deps deterministic', () => {
  it('package.json extraResources does not copy raw node_modules with dev bloat', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json','utf8'));
    const extra = pkg.build.extraResources;
    const nodeRes = extra.find(e => e.to === 'backend/node_modules');
    assert.ok(nodeRes, 'must have backend/node_modules mapping');
    assert.ok(nodeRes.from !== 'node_modules' || (nodeRes.filter && nodeRes.filter.length>1), 'must not copy raw node_modules with **/* only');
    assert.equal(nodeRes.from, 'build/prod-node-modules', 'must use staged prod-node-modules (deterministic)');
  });

  it('production deps correctly identified via package-lock', async () => {
    const { getProductionDepPaths, getDevDepPaths } = await import('../electron/get-production-deps.js');
    const prod = getProductionDepPaths();
    const dev = getDevDepPaths();
    assert.ok(prod.includes('node_modules/express'), 'prod must include express');
    assert.ok(prod.includes('node_modules/cookie-parser'), 'prod must include cookie-parser');
    assert.ok(prod.includes('node_modules/body-parser'), 'prod must include transitive body-parser');
    assert.ok(prod.includes('node_modules/debug'), 'prod must include transitive debug');
    assert.ok(!prod.includes('node_modules/electron'), 'prod must not include electron');
    assert.ok(!prod.includes('node_modules/electron-builder'), 'prod must not include electron-builder');
    assert.ok(dev.includes('node_modules/electron'), 'dev must include electron');
    assert.ok(dev.includes('node_modules/electron-builder'), 'dev must include electron-builder');
    assert.equal(prod.length, 69, 'prod count must be 69 (express+cookie-parser transitive)');
    assert.ok(dev.length >= 300, 'dev count substantial');
  });

  it('staged build/prod-node-modules contains only production deps', () => {
    const staged = 'build/prod-node-modules';
    assert.ok(fs.existsSync(staged), 'staged prod-node-modules must exist (run prepare-prod-modules)');
    const entries = fs.readdirSync(staged).filter(f=>!f.startsWith('.'));
    assert.ok(entries.includes('express'), 'must include express');
    assert.ok(entries.includes('cookie-parser'), 'must include cookie-parser');
    assert.ok(entries.includes('body-parser'), 'must include body-parser transitive');
    assert.ok(!entries.includes('electron'), 'must not include electron');
    assert.ok(!entries.includes('electron-builder'), 'must not include electron-builder');
    assert.ok(!entries.includes('@electron'), 'must not include @electron');
    assert.ok(entries.length >= 60 && entries.length <= 80, `staged top-level count ${entries.length} in expected 60-80`);
  });

  it('electron and electron-builder excluded from backend runtime', () => {
    // Verify via staged manifest
    const manifest = JSON.parse(fs.readFileSync('build/prod-node-modules/.production-manifest.json','utf8'));
    const pkgs = manifest.packages;
    assert.ok(!pkgs.some(p=>p.includes('electron')), 'manifest must not contain electron');
    assert.ok(pkgs.includes('node_modules/express'), 'manifest includes express');
  });

  it('required backend dependencies remain included and offline-capable', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json','utf8'));
    assert.ok(pkg.dependencies['express'], 'express remains dependency');
    assert.ok(pkg.dependencies['cookie-parser'], 'cookie-parser remains');
    // No runtime npm install script
    assert.ok(!pkg.scripts['postinstall']?.includes('npm install'), 'must not introduce runtime npm install');
    // Verify staged has send, serve-static, etc. needed for server/app.js static
    for (const dep of ['send','serve-static','express','cookie-parser','cookie','etag']) {
      assert.ok(fs.existsSync(path.join('build/prod-node-modules', dep)), `staged must have ${dep}`);
    }
  });

  it('validate-backend-resources script passes', async () => {
    const { validateBackendResources } = await import('../electron/validate-backend-resources.js');
    const res = validateBackendResources();
    assert.equal(res.ok, true, `validate must pass: ${res.errors?.join('; ')}`);
  });
});

describe('Electron icon — genuine multi-resolution ICO', () => {
  it('build/icon.ico is genuine ICO not PNG renamed', () => {
    const buf = fs.readFileSync('build/icon.ico');
    // ICO magic: 00 00 01 00 + count
    assert.equal(buf[0], 0x00, 'ICO header byte 0');
    assert.equal(buf[1], 0x00, 'ICO header byte 1');
    assert.equal(buf[2], 0x01, 'ICO type 1');
    assert.equal(buf[3], 0x00, 'ICO header byte 3');
    const count = buf[4] + (buf[5]<<8);
    assert.ok(count >= 3, `ICO must have >=3 images, got ${count}`);
    // PNG renamed would start 89 50 4E 47
    assert.ok(!(buf[0]===0x89 && buf[1]===0x50), 'must not be PNG (89 50 4E 47)');
  });

  it('ICO contains 16,32,48,256 dimensions', () => {
    // Use identify if available, else parse ICO directory
    const buf = fs.readFileSync('build/icon.ico');
    const count = buf[4] + (buf[5]<<8);
    const sizes = [];
    for (let i=0;i<count;i++) {
      const off = 6 + i*16;
      let w = buf[off];
      let h = buf[off+1];
      if (w===0) w=256;
      if (h===0) h=256;
      sizes.push(`${w}x${h}`);
    }
    assert.ok(sizes.includes('16x16'), `must include 16x16, got ${sizes}`);
    assert.ok(sizes.includes('32x32'), `must include 32x32, got ${sizes}`);
    assert.ok(sizes.includes('48x48'), `must include 48x48, got ${sizes}`);
    assert.ok(sizes.includes('256x256'), `must include 256x256, got ${sizes}`);
    assert.equal(count, 4, 'must have exactly 4 resolutions');
  });

  it('icon.ico size reasonable (not 75K placeholder)', () => {
    const stat = fs.statSync('build/icon.ico');
    // Real multi-res ICO from 1200x250 source centered is ~20-40K, not 75K PNG
    assert.ok(stat.size < 60000, `ICO size ${stat.size} should be <60K (placeholder was 75K)`);
    assert.ok(stat.size > 10000, `ICO size ${stat.size} should be >10K`);
  });

  it('icon source still uses project identity', () => {
    assert.ok(fs.existsSync('build/icon.png'), 'build/icon.png source exists');
    assert.ok(fs.existsSync('build/icon.ico.placeholder'), 'placeholder doc exists');
    const ph = fs.readFileSync('build/icon.ico.placeholder','utf8');
    assert.ok(ph.includes('multi-resolution'), 'placeholder documents multi-res');
    assert.ok(ph.includes('16'), 'documents 16');
  });
});
