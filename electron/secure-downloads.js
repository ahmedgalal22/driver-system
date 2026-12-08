import { ipcMain, dialog, BrowserWindow } from 'electron';
import fs from 'fs';
import path from 'path';

let handlersRegistered = false;

export function setupDownloadHandlers() {
  if (handlersRegistered) return;
  handlersRegistered = true;

  ipcMain.handle('karta:saveBuffer', async (event, buffer, defaultName, filters) => {
    // Validate buffer strictly — renderer cannot pass arbitrary fs paths
    if (!buffer || (typeof buffer !== 'object' && !Buffer.isBuffer(buffer))) {
      throw new Error('Invalid buffer');
    }
    const isUint8 = buffer instanceof Uint8Array;
    const isBuf = Buffer.isBuffer(buffer);
    if (!isBuf && !isUint8) {
      // Electron may deserialize Uint8Array as plain object with type:'Buffer'
      if (buffer.type === 'Buffer' && Array.isArray(buffer.data)) {
        buffer = Buffer.from(buffer.data);
      } else {
        throw new Error('Invalid buffer type');
      }
    }
    if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
    if (buffer.length === 0) throw new Error('Buffer empty');
    if (buffer.length > 50 * 1024 * 1024) throw new Error('File too large (50MB limit)');

    if (typeof defaultName !== 'string' || defaultName.length === 0 || defaultName.length > 120) {
      defaultName = 'karta-export.xlsx';
    }
    defaultName = defaultName.replace(/[<>:\"/\\|?*\x00-\x1F]/g, '_').slice(0, 120);
    // Ensure extension preserved
    if (!/\.(xlsx|xls|json|csv|pdf)$/i.test(defaultName)) {
      // defaultName may be user-chosen via filters; will be validated via filePath ext after dialog
    }

    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('No window');

    const safeFilters = Array.isArray(filters) && filters.length > 0 ? filters : [
      { name: 'Excel', extensions: ['xlsx'] },
      { name: 'JSON', extensions: ['json'] },
    ];

    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'حفظ الملف',
      defaultPath: defaultName,
      filters: safeFilters,
    });
    if (canceled || !filePath) return { canceled: true };
    if (filePath.length > 1024) throw new Error('Path too long');

    const ext = path.extname(filePath).toLowerCase();
    const allowed = ['.xlsx', '.xls', '.json', '.csv', '.pdf'];
    if (!allowed.includes(ext)) throw new Error('File type not allowed: ' + ext);

    // Atomic write: write to temp then rename to avoid partial files on cancellation/crash
    const tmpPath = filePath + '.karta-tmp';
    try {
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, filePath);
      return { canceled: false, filePath };
    } catch (e) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      throw new Error(`Write failed: ${e.message}`);
    }
  });
}

export function attachWillDownloadListener(win) {
  // Avoid duplicate listeners on same session
  if (!win || !win.webContents || !win.webContents.session) return;
  const session = win.webContents.session;
  // Use a marker to prevent duplicate attachment if called twice
  if (session.__kartaWillDownloadAttached) return;
  session.__kartaWillDownloadAttached = true;

  session.on('will-download', (event, item) => {
    const fileName = item.getFilename();
    if (!fileName || fileName.length > 260) {
      event.preventDefault();
      return;
    }
    // Only allow known extensions
    const ext = path.extname(fileName).toLowerCase();
    if (!['.xlsx', '.xls', '.json', '.csv', '.pdf'].includes(ext)) {
      event.preventDefault();
      return;
    }

    item.on('updated', (e, state) => {
      if (state === 'interrupted') console.error('[download] interrupted', item.getFilename());
    });
    item.once('done', (e, state) => {
      if (state === 'completed') {
        console.log('[download] completed', item.getSavePath());
      } else {
        console.log('[download] failed', state);
      }
    });
  });
}

export function __resetForTests() {
  handlersRegistered = false;
}
