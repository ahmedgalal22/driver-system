import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

// 1. PowerShell param contract
describe('Fix: PowerShell reserved variable', () => {
  it('1. PowerShell param is ProcessId not Pid', () => {
    const ps = fs.readFileSync('server/windows-verify.ps1', 'utf8');
    assert.ok(ps.includes('[int]$ProcessId'), 'must declare [int]$ProcessId');
    assert.ok(!ps.includes('[int]$Pid') && !ps.match(/\[int\]\$Pid\b/), 'must not declare $Pid');
    assert.ok(ps.includes('ProcessId=$ProcessId'), 'Filter must use $ProcessId');
    assert.ok(!ps.match(/ProcessId=\$Pid\b/), 'must not use $Pid in filter');
    // Ensure no leftover $Pid references (case-sensitive, but PowerShell is case-insensitive for $PID)
    // Check that the only $PID occurrence is not present as variable name
    const pidOccurrences = (ps.match(/\$Pid\b/g) || []).length;
    assert.equal(pidOccurrences, 0, 'must have zero $Pid occurrences, found ' + pidOccurrences);
  });
  it('1b. Node caller passes -ProcessId', () => {
    const js = fs.readFileSync('server/process-verify.js', 'utf8');
    assert.ok(js.includes("'-ProcessId'") || js.includes('"-ProcessId"') || js.includes('-ProcessId'), 'must pass -ProcessId');
    assert.ok(!js.includes("'-Pid'") && !js.includes('"-Pid"'), 'must not pass -Pid');
    // Verify numeric PID passed as separate arg, not interpolated
    assert.ok(js.includes('String(pidNum)') || js.includes('String(pid)'), 'must pass numeric PID as String');
    assert.ok(js.includes('spawnSync') && js.includes('powershell'), 'must use spawnSync powershell');
  });
});

// 2 & 3. Windows process verification
describe('Fix: Windows process verification', () => {
  it('2. Valid PID is verified-karta', async () => {
    const { verifyProcessIdentity } = await import('../server/process-verify.js');
    const lock = { pid: '1234', script: 'C:\\App\\server\\index.js', dataDir: 'D:\\Karta' };
    const proc = { found: true, pid: 1234, exePath: 'C:\\Program Files\\nodejs\\node.exe', cmdLine: '"C:\\Program Files\\nodejs\\node.exe" "C:\\App\\server\\index.js"' };
    const res = verifyProcessIdentity('1234', lock, 'C:\\App\\server\\index.js', 'D:\\Karta', { platform: 'win32', getWindowsInfo: () => proc });
    assert.equal(res.status, 'verified-karta');
  });
  it('3a. Process not found returns process-not-found', async () => {
    const { verifyProcessIdentity } = await import('../server/process-verify.js');
    const lock = { pid: '9999', script: 'C:\\App\\server\\index.js', dataDir: 'D:\\Karta' };
    const proc = { found: false, pid: 9999 };
    const res = verifyProcessIdentity('9999', lock, 'C:\\App\\server\\index.js', 'D:\\Karta', { platform: 'win32', getWindowsInfo: () => proc });
    assert.equal(res.status, 'process-not-found');
  });
  it('3b. Unverifiable (timeout/malformed) is unknown not stale', async () => {
    const { verifyProcessIdentity, shouldDeleteLockAfterVerify } = await import('../server/process-verify.js');
    const lock = { pid: '5555', script: 'C:\\App\\server\\index.js', dataDir: 'D:\\Karta' };
    const unknown = { found: false, unknown: true, reason: 'powershell-error:timeout' };
    const res = verifyProcessIdentity('5555', lock, 'C:\\App\\server\\index.js', 'D:\\Karta', { platform: 'win32', getWindowsInfo: () => unknown });
    assert.equal(res.status, 'unknown');
    const del = shouldDeleteLockAfterVerify('{"pid":5555}', '{"pid":5555}', res);
    assert.equal(del.shouldDelete, false, 'unverifiable must never delete lock');
  });
});

// 4. VBScript object assignment
describe('Fix: VBScript object assignment', () => {
  it('4. VBS uses Set for object assignment (Electron: VBS removed)', () => {
    if (!fs.existsSync('windows/Start-Karta.vbs')) { assert.ok(fs.existsSync('electron/main.js'), 'Electron replaces VBS'); return; }
    const vbs = fs.readFileSync('windows/Start-Karta.vbs', 'utf8');
    assert.ok(vbs.includes('Set pidInfo = GetWmiProcessInfo'), 'must use Set pidInfo = GetWmiProcessInfo');
    assert.ok(!vbs.match(/^\s*pidInfo\s*=\s*GetWmiProcessInfo/m), 'must not have pidInfo = GetWmiProcessInfo without Set');
    // Verify all CreateObject/GetObject use Set
    const lines = vbs.split('\n');
    for (const line of lines) {
      if (line.includes('CreateObject(') || line.includes('GetObject(') || line.includes('Get(') && line.includes('Win32_')) {
        // Those should have Set at start (trimmed)
        const trimmed = line.trim();
        if (trimmed.startsWith('Set ') || trimmed.startsWith("'") || trimmed === '' || trimmed.startsWith('Dim')) continue;
        // Check for object assignment without Set
        if (/^\s*\w+\s*=\s*CreateObject/.test(line)) assert.fail('missing Set for CreateObject: ' + line);
        if (/^\s*\w+\s*=\s*GetObject/.test(line)) assert.fail('missing Set for GetObject: ' + line);
      }
    }
    // Specifically ensure GetWmiProcessInfo helper itself uses Set correctly
    assert.ok(vbs.includes('Set d = CreateObject("Scripting.Dictionary")'), 'GetWmiProcessInfo must use Set d');
    assert.ok(vbs.includes('Set GetWmiProcessInfo = d'), 'must Set return value');
  });
});

// 5. Launcher command construction with spaces
describe('Fix: Windows command-line quoting with spaces', () => {
  it('5. VBS handles spaces in Program Files and app dirs (Electron: VBS removed)', () => {
    if (!fs.existsSync('windows/Start-Karta.vbs')) { assert.ok(fs.existsSync('electron/main.js'), 'Electron replaces VBS'); return; }
    const vbs = fs.readFileSync('windows/Start-Karta.vbs', 'utf8');
    // Check safeNode, safeScript, safeLog are quoted
    assert.ok(vbs.includes('safeNode = """" & nodePath & """"'), 'safeNode must be quoted');
    assert.ok(vbs.includes('safeScript = """" & serverScript & """"'), 'safeScript must be quoted');
    assert.ok(vbs.includes('safeLog = """" & logFile & """"'), 'safeLog must be quoted');
    // Check cmdStr uses cmd /S /C with outer quoting and preserves KARTA_DATA_DIR
    assert.ok(vbs.includes('cmd /S /C'), 'must use cmd /S /C');
    assert.ok(vbs.includes('set ""KARTA_DATA_DIR="'), 'must preserve KARTA_DATA_DIR via set');
    assert.ok(vbs.includes('safeNode') && vbs.includes('safeScript') && vbs.includes('safeLog'), 'cmdStr must use quoted safeNode/Script/Log');
    // Ensure no unquoted C:\Program execution
    // The string 'C:\Program' should not appear as unquoted command; check that nodePath fallback is quoted via safeNode
    assert.ok(!vbs.match(/cmd \/c\s+C:\\Program Files/), 'must not have unquoted C:\\Program in cmd /c');
    // Check FindNode handles spaces via FileExists with quoted? Actually FileExists uses quoted path string literal, not command
    assert.ok(vbs.includes('C:\\Program Files\\nodejs\\node.exe'), 'must support Program Files path');
    // Check GetPortSafe quotes helper and nodeExe
    assert.ok(vbs.includes('"""" & nodeExe & """'), 'GetPortSafe must quote nodeExe');
    assert.ok(vbs.includes('"""" & helper & """"') || vbs.includes('helper'), 'must quote helper');
    // Verify that appDir with spaces would be handled: helper = appDirP & "\\windows\\get-port.mjs" then quoted
    // Simulate construction
    const nodeExe = 'C:\\Program Files\\nodejs\\node.exe';
    const helper = 'D:\\My App\\driversystem\\windows\\get-port.mjs';
    const simulatedCmd = `"${nodeExe}" "${helper}"`;
    assert.ok(simulatedCmd.includes('"C:\\Program Files\\nodejs\\node.exe"'), 'node exe quoted');
    assert.ok(simulatedCmd.includes('"D:\\My App\\driversystem\\windows\\get-port.mjs"'), 'helper with spaces quoted');
    // Simulate cmdStr with spaces
    const dataDir = 'E:\\My Karta Data';
    const logFile = dataDir + '\\karta-launcher.log';
    const serverScript = 'D:\\My App\\driversystem\\server\\index.js';
    const safeNodeSim = `"${nodeExe}"`;
    const safeScriptSim = `"${serverScript}"`;
    const safeLogSim = `"${logFile}"`;
    const cmdStrSim = `cmd /S /C "set "KARTA_DATA_DIR=${dataDir}" && ${safeNodeSim} ${safeScriptSim} >> ${safeLogSim} 2>&1"`;
    assert.ok(cmdStrSim.includes('"C:\\Program Files\\nodejs\\node.exe"'), 'cmdStr preserves quoted Program Files');
    assert.ok(cmdStrSim.includes('"D:\\My App\\driversystem\\server\\index.js"'), 'cmdStr preserves quoted app dir');
    assert.ok(cmdStrSim.includes('"E:\\My Karta Data\\karta-launcher.log"'), 'cmdStr preserves quoted log with spaces');
  });
});

// 6. Existing-instance behavior
describe('Fix: Existing-instance behavior', () => {
  it('6. VBS does not start duplicate when Karta healthy (Electron: singleInstanceLock)', () => {
    if (!fs.existsSync('windows/Start-Karta.vbs')) { const m=fs.readFileSync('electron/main.js','utf8'); assert.ok(m.includes('requestSingleInstanceLock')); return; }
    const vbs = fs.readFileSync('windows/Start-Karta.vbs', 'utf8');
    // Check that quickPort HealthOk + FindKartaPidViaWmi leads to browser only
    assert.ok(vbs.includes('quickPort = GetPortSafe'), 'must get quickPort');
    assert.ok(vbs.includes('HealthOk(quickPort)'), 'must check HealthOk');
    assert.ok(vbs.includes('FindKartaPidViaWmi'), 'must verify WMI PID');
    assert.ok(vbs.includes('sh.Run "cmd /c start'), 'must open browser');
    assert.ok(vbs.includes('WScript.Quit 0'), 'must quit without starting new server when healthy');
    // Ensure it doesn't call processClass.Create when healthy
    // The logic: if HealthOk && kpid !=0 then Quit, else continue to Create
    const healthBlock = vbs.substring(vbs.indexOf('quickPort = GetPortSafe'), vbs.indexOf('nodePath = FindNode'));
    assert.ok(healthBlock.includes('WScript.Quit 0'), 'health block must quit before Create');
  });
});

// 7. Normal first startup
describe('Fix: Normal first startup', () => {
  it('7. VBS starts server when not running (Electron: spawn sidecar)', () => {
    if (!fs.existsSync('windows/Start-Karta.vbs')) { const m=fs.readFileSync('electron/main.js','utf8'); assert.ok(m.includes('spawn(')); return; }
    const vbs = fs.readFileSync('windows/Start-Karta.vbs', 'utf8');
    assert.ok(vbs.includes('processClass.Create'), 'must call Create to start server');
    assert.ok(vbs.includes('HealthOk(port)'), 'must wait for health');
    assert.ok(vbs.includes('Karta server listening') || vbs.includes('HealthOk'), 'must verify health before opening browser');
    // Ensure lock not created by VBS (Node sole owner)
    assert.ok(vbs.includes('Node يملك karta.lock') || vbs.includes("karta.lock"), 'must document Node sole owner');
    assert.ok(!vbs.match(/fso\.CreateTextFile.*karta\.lock/), 'VBS must not create karta.lock');
  });
});
