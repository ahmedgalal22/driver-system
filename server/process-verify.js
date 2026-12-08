import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { isValidPidString, normalizeScriptPathForMatch, isExpectedScriptInCmdline } from './config.js';

// PowerShell script path (static, never interpolated with user data)
// This script takes only a numeric PID argument and outputs JSON
const __filenameVerify = fileURLToPath(import.meta.url);
const __dirnameVerify = path.dirname(__filenameVerify);
const PS_SCRIPT_PATH = path.join(__dirnameVerify, 'windows-verify.ps1');

/**
 * Classify Windows verification result into required outcomes:
 * - verified-karta: positively identified as this exact Karta instance
 * - process-not-found: PID no longer exists
 * - different-process: PID exists but belongs to another process/app
 * - unknown: verification failed, timed out, incomplete
 */

export function classifyProcess(lockPid, procInfo, expectedScript, expectedDataDir){
  // procInfo: { found:boolean, pid:number, exePath:string|null, cmdLine:string|null, error?:string, unknown?:boolean }
  if(!procInfo){
    return { status:'unknown', reason:'no-proc-info' };
  }
  if(procInfo.unknown){
    return { status:'unknown', reason: procInfo.reason || 'unknown' };
  }
  if(!procInfo.found){
    return { status:'process-not-found', reason:'pid-not-found' };
  }
  // PID must match lock record
  if(String(procInfo.pid) !== String(lockPid)){
    return { status:'different-process', reason:'pid-mismatch' };
  }
  // Command line must contain exact expected absolute server/index.js path (not substring) — check before exe to allow detection even if exe unreadable
  const cmd = procInfo.cmdLine || '';
  if(!cmd){
    return { status:'unknown', reason:'missing-cmdline' };
  }
  if(!isExpectedScriptInCmdline(cmd, expectedScript)){
    return { status:'different-process', reason:'cmdline-mismatch', cmdLine: cmd, expectedScript };
  }
  // Executable must be node.exe (case-insensitive, handle quoted paths, spaces)
  // If exe missing but cmdline already proves not Karta, we already returned different-process; if cmdline matches but exe missing, treat as unknown (cannot verify)
  const exe = (procInfo.exePath || '').trim();
  if(!exe){
    return { status:'unknown', reason:'missing-exe-path' };
  }
  const exeLower = exe.toLowerCase();
  if(!exeLower.endsWith('\\node.exe') && !exeLower.endsWith('/node.exe') && exeLower !== 'node.exe' && !exeLower.endsWith('node')){
    return { status:'different-process', reason:'exe-not-node', exe };
  }
  // Lock data directory must match current resolved DATA_DIR (case-insensitive, normalized)
  // expectedDataDir is current DATA_DIR; lock's dataDir should equal it if same installation
  if(expectedDataDir){
    const lockDataDir = procInfo.lockDataDir; // not actually from proc, but we can check separately
    // This check is done in caller with lockData, but also verify if proc's cmdline contains dataDir? Not reliably.
    // We'll handle dataDir mismatch in caller.
  }
  return { status:'verified-karta', reason:'verified' };
}

// Windows native verification via PowerShell CIM
export function getWindowsProcessInfoSync(pid, opts = {}){
  const pidNum = Number(pid);
  if(!isValidPidString(String(pid)) || isNaN(pidNum)){
    return { found:false, pid: pidNum, error:'invalid-pid', unknown:true, reason:'invalid-pid' };
  }

  // Allow injection for tests
  if(opts.getWindowsInfo){
    try{
      const injected = opts.getWindowsInfo(pidNum);
      // Injected can return {found, pid, exePath, cmdLine} or {unknown:true}
      if(injected && injected.unknown) return { ...injected, unknown:true };
      return injected;
    }catch(e){
      return { found:false, unknown:true, reason:'injected-error:'+e.message };
    }
  }

  // Real Windows: use PowerShell with static script
  // Verify PowerShell availability
  const psScript = opts.psScriptPath || PS_SCRIPT_PATH;
  if(!fs.existsSync(psScript)){
    return { found:false, unknown:true, reason:'ps-script-not-found' };
  }

  try{
    // Use execFile with numeric PID as separate arg — never interpolate paths into command text
    const args = ['-NoProfile','-ExecutionPolicy','Bypass','-File', psScript, '-ProcessId', String(pidNum)];
    const result = spawnSync('powershell', args, { encoding:'utf8', timeout: 5000, windowsHide:true });
    if(result.error){
      return { found:false, unknown:true, reason:'powershell-spawn-error:'+result.error.message };
    }
    if(result.status !== 0){
      const stderr = (result.stderr || '').trim();
      // If PowerShell not found or CIM unavailable, treat as unknown, not dead
      if(stderr.includes('not recognized') || stderr.includes('not found') || result.status === 1){
        // Check stdout for JSON indicating not found vs error
      }
      if(result.stdout && result.stdout.trim().startsWith('{')){
        // Try parse even on non-zero exit
      } else {
        return { found:false, unknown:true, reason:'powershell-error:'+(stderr||'exit-'+result.status) };
      }
    }
    const stdout = (result.stdout || '').trim();
    if(!stdout){
      return { found:false, unknown:true, reason:'empty-powershell-output' };
    }
    // Expect JSON: {"found":true,"pid":1234,"exe":"C:\\...\\node.exe","cmd":"..."}
    // PowerShell may output multiple lines; take last JSON line
    let jsonStr = stdout;
    // Find last line that looks like JSON
    const lines = stdout.split(/\r?\n/).filter(l=>l.trim().startsWith('{'));
    if(lines.length>0) jsonStr = lines[lines.length-1];
    let parsed;
    try{
      parsed = JSON.parse(jsonStr);
    }catch(e){
      return { found:false, unknown:true, reason:'malformed-cim-response:'+jsonStr.slice(0,200) };
    }
    if(!parsed || typeof parsed.found !== 'boolean'){
      return { found:false, unknown:true, reason:'malformed-cim-structure' };
    }
    if(!parsed.found){
      return { found:false, pid: pidNum, reason:'process-not-found' };
    }
    // Found
    return {
      found:true,
      pid: parsed.pid || pidNum,
      exePath: parsed.exe || parsed.ExecutablePath || '',
      cmdLine: parsed.cmd || parsed.CommandLine || '',
      raw: parsed
    };
  }catch(e){
    return { found:false, unknown:true, reason:'powershell-exception:'+e.message };
  }
}

// Main verification entry point — handles both Linux and Windows
export function verifyProcessIdentity(lockPid, lockData, expectedScript, expectedDataDir, opts = {}){
  const platform = opts.platform || process.platform;
  const pidStr = String(lockPid).trim();
  if(!isValidPidString(pidStr)){
    return { status:'unknown', reason:'invalid-pid-format' };
  }

  // Check dataDir mismatch early — if lock's dataDir does not match expected, it's different installation
  if(lockData && lockData.dataDir && expectedDataDir){
    const lockNorm = lockData.dataDir.trim().toLowerCase().replace(/\//g,'\\');
    const expNorm = expectedDataDir.trim().toLowerCase().replace(/\//g,'\\');
    if(lockNorm !== expNorm){
      return { status:'different-process', reason:'lock-dataDir-mismatch', lockDataDir: lockData.dataDir, expectedDataDir };
    }
  }

  let procInfo;
  if(platform === 'win32'){
    procInfo = getWindowsProcessInfoSync(pidStr, opts);
    if(procInfo.unknown){
      return { status:'unknown', reason: procInfo.reason || 'windows-unknown' };
    }
  } else {
    // Linux /proc path (existing logic, extracted)
    procInfo = getLinuxProcessInfoSync(pidStr, opts);
    if(procInfo.unknown){
      return { status:'unknown', reason: procInfo.reason };
    }
  }

  if(!procInfo.found){
    return { status:'process-not-found', reason:'pid-not-found' };
  }

  // Classify using exact checks
  const classification = classifyProcess(pidStr, procInfo, expectedScript, expectedDataDir);
  // For different-process, ensure we don't misclassify substring
  // Additional check: wrong server script path already handled in classify
  // If classify returns verified-karta, double-check dataDir if not already checked
  if(classification.status === 'verified-karta'){
    // Final dataDir check if not done
    if(lockData && lockData.dataDir && expectedDataDir){
      const lockNorm = lockData.dataDir.trim().toLowerCase().replace(/\//g,'\\');
      const expNorm = expectedDataDir.trim().toLowerCase().replace(/\//g,'\\');
      if(lockNorm !== expNorm){
        return { status:'different-process', reason:'lock-dataDir-mismatch-post-verify' };
      }
    }
  }
  return classification;
}

function getLinuxProcessInfoSync(pidStr, opts = {}){
  if(opts.getLinuxInfo){
    try{ return opts.getLinuxInfo(pidStr); }catch(e){ return { found:false, unknown:true, reason:'injected-linux-error:'+e.message }; }
  }
  const pidNum = Number(pidStr);
  const cmdPath = `/proc/${pidNum}/cmdline`;
  const exePath = `/proc/${pidNum}/exe`;
  let cmdline = '';
  try{
    cmdline = fs.readFileSync(cmdPath, 'utf8').replace(/\0/g, ' ');
  }catch(e){
    if(e.code === 'ENOENT'){
      return { found:false, pid: pidNum };
    }
    return { found:false, unknown:true, reason:'no-proc-cmdline:'+e.message };
  }
  let exeLink = '';
  try{
    exeLink = fs.readlinkSync(exePath);
  }catch(e){
    // exe read failure is not fatal, but we need at least cmdline
    exeLink = '';
  }
  return {
    found:true,
    pid: pidNum,
    exePath: exeLink,
    cmdLine: cmdline
  };
}

// Helper for safe deletion with revalidation
export function shouldDeleteLockAfterVerify(latestRaw, originalRaw, verifyResult){
  // Only delete if verify says process-not-found or different-process AND lock hasn't changed
  if(verifyResult.status !== 'process-not-found' && verifyResult.status !== 'different-process'){
    return { shouldDelete:false, reason:'verify-not-deletable:'+verifyResult.status };
  }
  if(latestRaw !== originalRaw){
    return { shouldDelete:false, reason:'lock-changed-between-inspection-and-deletion' };
  }
  return { shouldDelete:true, reason: verifyResult.reason };
}
