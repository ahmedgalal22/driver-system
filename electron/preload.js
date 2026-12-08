import { contextBridge, ipcRenderer } from 'electron';

/**
 * Minimal preload API for Karta Electron
 * - contextIsolation: true, nodeIntegration: false, sandbox: true
 * - Exposes only validated IPC channels
 * - No filesystem access
 * - Maintains allowlist parity with electron/main.js handlers
 */

const ALLOWED_INVOKE = new Set([
  'karta:getInfo',
  'karta:print',
  'karta:saveDialog',
  'karta:saveBuffer',
  'karta:showInFolder',
  'karta:openFileDialog',
]);

function validateInvoke(channel) {
  if (!ALLOWED_INVOKE.has(channel)) {
    throw new Error(`Blocked IPC channel: ${channel}`);
  }
}

const api = {
  getInfo: () => {
    validateInvoke('karta:getInfo');
    return ipcRenderer.invoke('karta:getInfo');
  },
  print: (html) => {
    validateInvoke('karta:print');
    if (typeof html !== 'string') throw new Error('print: html must be string');
    if (html.length > 5 * 1024 * 1024) throw new Error('print: content too large');
    return ipcRenderer.invoke('karta:print', html);
  },
  saveDialog: (opts) => {
    validateInvoke('karta:saveDialog');
    if (opts != null && typeof opts !== 'object') throw new Error('saveDialog: invalid opts');
    const safe = {};
    if (opts && typeof opts.defaultPath === 'string') safe.defaultPath = opts.defaultPath.slice(0, 260);
    if (opts && Array.isArray(opts.filters)) safe.filters = opts.filters.slice(0, 5);
    if (opts && typeof opts.title === 'string') safe.title = opts.title.slice(0, 100);
    return ipcRenderer.invoke('karta:saveDialog', safe);
  },
  // Secure buffer save: validates size, filename, ext in main, never exposes fs to renderer
  saveBuffer: (buffer, defaultName, filters) => {
    validateInvoke('karta:saveBuffer');
    // Normalize buffer to Uint8Array if renderer passed ArrayBuffer view
    let payload = buffer;
    if (buffer instanceof ArrayBuffer) payload = new Uint8Array(buffer);
    if (!payload || (payload instanceof Uint8Array && payload.length === 0)) {
      throw new Error('saveBuffer: empty buffer');
    }
    if (payload instanceof Uint8Array && payload.length > 50 * 1024 * 1024) {
      throw new Error('saveBuffer: buffer too large (50MB)');
    }
    // defaultName/filters sanitized in main, clamp here too
    const safeName = typeof defaultName === 'string' ? defaultName.slice(0, 120) : undefined;
    const safeFilters = Array.isArray(filters) ? filters.slice(0, 5) : undefined;
    return ipcRenderer.invoke('karta:saveBuffer', payload, safeName, safeFilters);
  },
  showInFolder: (filePath) => {
    validateInvoke('karta:showInFolder');
    if (typeof filePath !== 'string') throw new Error('showInFolder: invalid path');
    return ipcRenderer.invoke('karta:showInFolder', filePath);
  },
  openFileDialog: (opts) => {
    validateInvoke('karta:openFileDialog');
    const safe = {};
    if (opts && typeof opts.title === 'string') safe.title = opts.title.slice(0, 100);
    return ipcRenderer.invoke('karta:openFileDialog', safe);
  },
};

try {
  contextBridge.exposeInMainWorld('karta', api);
} catch (e) {
  console.error('[preload] contextBridge failed', e.message);
}

try {
  contextBridge.exposeInMainWorld('kartaElectron', {
    isElectron: true,
    version: '1.0.0',
  });
} catch {}

