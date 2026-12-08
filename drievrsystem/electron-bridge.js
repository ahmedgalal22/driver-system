/**
 * Electron bridge for Karta — minimal integration, preserves browser fallback
 *
 * This file provides helpers for Electron but does NOT change business logic.
 * Actual printing, Excel, backup integration is now handled inside:
 *  - printEngine.js (isElectronEnv() check)
 *  - excelService.js (_isElectron() + saveBuffer)
 *  - app.js (_isElectronEnv() + saveBuffer/openFileDialog)
 *
 * This bridge only provides:
 *  - window.kartaSaveAs helper for ad-hoc Blob saves
 *  - Dynamic patch polling for legacy window.printHTML (if any)
 *  - Feature flag exposure
 */

function isElectronEnv() {
  try {
    return typeof window !== 'undefined' && (
      window.kartaElectron?.isElectron === true ||
      typeof window.karta?.print === 'function' ||
      typeof window.karta?.saveBuffer === 'function'
    );
  } catch { return false; }
}

function patchPrintingPoll() {
  // Legacy shim: if any page exposed window.printHTML (non-module global), patch it
  // Modern printEngine.js already handles Electron internally, so this is best-effort
  const tryPatch = () => {
    if (!isElectronEnv() || !window.karta?.print) return false;
    const orig = window.printHTML;
    if (typeof orig !== 'function') return false;
    // Avoid double-patch
    if (orig.__kartaElectronPatched) return true;
    window.printHTML = function electronPrintHTML(html, options = {}) {
      if (typeof html === 'string' && html.length > 0 && html.length < 5 * 1024 * 1024) {
        const p = window.karta.print(html);
        if (p && typeof p.catch === 'function') {
          return p.catch((err) => {
            console.warn('[electron-bridge] print via IPC failed, fallback to iframe', err?.message);
            return orig.call(this, html, options);
          });
        }
        return p;
      }
      return orig.call(this, html, options);
    };
    window.printHTML.__kartaElectronPatched = true;
    return true;
  };

  // Immediate try
  if (tryPatch()) return;
  // Poll for up to 5s for late-loaded window.printHTML (dynamic imports)
  let attempts = 0;
  const iv = setInterval(() => {
    attempts++;
    if (tryPatch() || attempts > 20) clearInterval(iv);
  }, 250);
}

function patchDownloads() {
  if (!isElectronEnv() || !window.karta?.saveBuffer) return;

  // Helper for ad-hoc Blob saves (backup export fallback, custom pages)
  window.kartaSaveAs = async function saveAs(blob, defaultName, filters) {
    if (!(blob instanceof Blob)) {
      throw new Error('kartaSaveAs: expected Blob');
    }
    // In Electron, convert Blob to Uint8Array and use saveBuffer
    try {
      const buffer = new Uint8Array(await blob.arrayBuffer());
      if (buffer.length === 0) throw new Error('empty buffer');
      if (buffer.length > 50 * 1024 * 1024) throw new Error('File too large (50MB)');
      const res = await window.karta.saveBuffer(buffer, defaultName, filters);
      if (res && res.canceled) return { canceled: true };
      return res;
    } catch (e) {
      console.warn('[electron-bridge] saveAs via saveBuffer failed, fallback to anchor', e?.message);
      // Browser fallback
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultName || 'download';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
      return { fallback: true, error: e.message };
    }
  };
}

// Init — check isElectronEnv at call time, not cached
if (typeof window !== 'undefined') {
  const init = () => {
    patchPrintingPoll();
    patchDownloads();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  // Also re-check on load for modules loaded async
  window.addEventListener('load', () => {
    patchPrintingPoll();
  });
  // Expose helper for testing
  window.__kartaBridgeInit = init;
}

// Export for testing — isElectron as function to avoid stale cache
export const __electronBridge = {
  get isElectron() { return isElectronEnv(); },
  isElectronFn: isElectronEnv,
  patchPrinting: patchPrintingPoll,
  patchDownloads,
};
