/**
 * app.js — bootstrap, routing, initialization
 */

import { AuthModule }  from './auth.js';
import { initReceiptPage } from './receipts.js';
import { initAllReceiptsPage } from './allReceipts.js';
import { attachOwnersPageListeners, loadOwners } from './entities.js';
import { OfficesModule, attachOfficesPageListeners, initOfficesPage, loadOffices } from './offices.js';
import { initHomePage } from './home.js';
import { initSidebarLayout } from './sidebarLayout.js';
import { initDashboardPage } from './dashboard.js';
import { initLoadPricesPage, loadLoadPrices } from './loadPrices.js';
import { DateUtils } from './dateUtils.js';
import {
  createExclusiveOperationGuard,
  BackupRestoreError,
} from './services/backupService.js';

function _isElectronEnv() {
  try { return typeof window !== 'undefined' && (window.kartaElectron?.isElectron === true || typeof window.karta?.saveBuffer === 'function' || typeof window.karta?.openFileDialog === 'function'); } catch { return false; }
}

const LAST_PAGE_KEY = 'financial_last_page';
const LAST_PAGE_CTX_KEY = 'financial_last_page_ctx';
const PAGE_MAP = {
  homePage: 'homePage',
  dashboardPage: 'dashboardPage',
  receipt: 'receiptPage',
  allReceipts: 'allReceiptsPage',
  ownersPage: 'ownersPage',
  ownerDetailsPage: 'ownerDetailsPage',
  driverDetailsPage: 'driverDetailsPage',
  officesPage: 'officesPage',
  officeDetailsPage: 'officeDetailsPage',
  loadPrices: 'loadPricesPage',
};
const PAGE_KEY_NORMALIZE = {
  homePage: 'homePage',
  dashboardPage: 'dashboardPage',
  receipt: 'receipt',
  receiptPage: 'receipt',
  allReceipts: 'allReceipts',
  allReceiptsPage: 'allReceipts',
  ownersPage: 'ownersPage',
  ownerDetailsPage: 'ownerDetailsPage',
  driverDetailsPage: 'driverDetailsPage',
  officesPage: 'officesPage',
  officeDetailsPage: 'officeDetailsPage',
  loadPrices: 'loadPrices',
};

function _readLastPage() {
  return sessionStorage.getItem(LAST_PAGE_KEY);
}

function _writeLastPage(pageId) {
  if (!pageId) return;
  sessionStorage.setItem(LAST_PAGE_KEY, pageId);
}

function _readLastPageContext() {
  const raw = sessionStorage.getItem(LAST_PAGE_CTX_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function _resolvePageElement(pageName) {
  // allow passing direct section id (e.g. "ownersPage")
  const direct = document.getElementById(pageName);
  if (direct) return direct;
  return document.getElementById(PAGE_MAP[pageName]);
}

function _resolvePageKey(pageName, targetId) {
  if (PAGE_KEY_NORMALIZE[pageName]) return PAGE_KEY_NORMALIZE[pageName];
  if (PAGE_KEY_NORMALIZE[targetId]) return PAGE_KEY_NORMALIZE[targetId];
  if (PAGE_MAP[pageName]) return pageName;
  if (PAGE_MAP[targetId]) return targetId;
  return pageName || targetId || '';
}

async function showPage(pageName) {
  const pages = document.querySelectorAll('.page');
  pages.forEach(p => p.classList.add('hidden'));

  const target = _resolvePageElement(pageName);
  if (target) {
    target.classList.remove('hidden');
  }

  const targetId = target?.id || '';
  const pageKey = _resolvePageKey(pageName, targetId);
  _writeLastPage(pageKey);

  // ── Sidebar active state ──
  document.querySelectorAll('#sidebar .sidebar-link').forEach(link => {
    const lp = link.dataset.page;
    link.classList.toggle('active', lp === pageKey || lp === targetId);
  });

  if (pageName === 'ownersPage' || targetId === 'ownersPage') {
    await loadOwners();
  }
  if (pageName === 'officesPage' || targetId === 'officesPage') {
    await loadOffices();
  }
  if (pageName === 'allReceipts' || targetId === 'allReceiptsPage') {
    await initAllReceiptsPage();
  }
  if (pageName === 'loadPrices' || targetId === 'loadPricesPage') {
    await loadLoadPrices();
  }
  if (pageName === 'dashboardPage' || targetId === 'dashboardPage') {
    await initDashboardPage();
  }
  if (pageName === 'homePage' || targetId === 'homePage') {
    initHomePage();
  }
}

window.showPage = showPage;

function _bindLogout() {
  const btn = document.getElementById('logoutBtn');
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', () => {
    AuthModule.logout();
    window.location.href = 'login.html';
  });
}

function _isAuthFailure(err){
  if(!err) return false;
  const msg = String(err.message || err.code || '').toLowerCase();
  const text = String(err.message || '');
  if (text.includes('غير مصرح') || text.includes('انتهت صلاحية الجلسة') || text.includes('المصادقة مطلوبة')) return true;
  if (err.status === 401 || err.code === 'auth' || msg.includes('unauthorized') || msg.includes('401')) return true;
  if (msg.includes('يجب تسجيل الدخول') || msg.includes('session required')) return true;
  return false;
}

async function boot() {
  try {
    const serverStatus = await AuthModule.initialize();
    if (serverStatus && serverStatus.authenticated === false) {
      try { localStorage.removeItem('session'); } catch {}
    }
    const session = AuthModule.getSession();
    if (!session || !session.authenticated) {
      if (serverStatus && serverStatus.authenticated === true) {
        try { localStorage.setItem('session', JSON.stringify({authenticated:true, csrfToken: serverStatus.csrfToken||null})); } catch {}
      } else {
        window.location.href = 'login.html';
        return;
      }
    }

    initSidebarLayout();
    _bindLogout();
    initReceiptPage();
    await initAllReceiptsPage();
    initLoadPricesPage();
    initOfficesPage();
    attachOwnersPageListeners();
    attachOfficesPageListeners();
    const lastPage = _readLastPage();
    const ctx = _readLastPageContext();
    let restored = false;

    if (lastPage === 'officeDetailsPage' && ctx?.officeId && typeof window.showOfficeDetails === 'function') {
      // Page state can outlive a deleted record or a backup import. Validate the saved id before
      // invoking the strict Office Details entry point, which must still throw
      // for an explicit invalid navigation.
      const office = await OfficesModule.getOfficeDetails(ctx.officeId);
      if (office) {
        await window.showOfficeDetails(ctx.officeId);
        restored = true;
      } else {
        sessionStorage.removeItem(LAST_PAGE_CTX_KEY);
      }
    } else if (lastPage === 'ownerDetailsPage' && ctx?.ownerId && typeof window.showOwnerDetails === 'function') {
      await window.showOwnerDetails(ctx.ownerId, ctx.ownerType || 'owner');
      restored = true;
    } else if (lastPage === 'driverDetailsPage' && ctx?.driverId && typeof window.showDriverDetails === 'function') {
      await window.showDriverDetails(ctx.driverId);
      restored = true;
    }

    if (!restored) {
      let fallbackPage = lastPage;
      if (lastPage === 'officeDetailsPage') fallbackPage = 'officesPage';
      if (lastPage === 'ownerDetailsPage') fallbackPage = 'ownersPage';
      if (lastPage === 'driverDetailsPage') fallbackPage = 'ownersPage';
      // Unknown / removed pages fall through to home when element is missing
      if (!fallbackPage || !_resolvePageElement(fallbackPage)) fallbackPage = 'homePage';
      await showPage(fallbackPage);
    }

    // sidebar [data-page] navigation (unified — no more onclick)
    document.getElementById('sidebar')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-page]');
      if (!btn) return;
      const pageId = btn.dataset.page;
      if (pageId) showPage(pageId);
    });

  } catch (err) {
    if (_isAuthFailure(err)) {
      console.warn('[app] Auth expired during boot — redirecting to login', err.message);
      try { localStorage.removeItem('session'); } catch {}
      try { sessionStorage.clear(); } catch {}
      if (!String(window.location.href || '').includes('login.html')) {
        window.location.href = 'login.html';
      }
      return;
    }
    console.error('[app] Boot failed:', err);
    const app = document.getElementById('app');
    if (app) {
      app.innerHTML = `
        <div class="login-page">
          <div class="login-card shadow-lg">
            <div class="alert alert-error flex-col gap-4 text-center">
              <span class="text-2xl mb-2" aria-hidden="true">⚠️</span>
              <p class="font-bold text-lg mb-2">فشل تحميل التطبيق</p>
              <p class="text-muted text-sm mb-0">${err.message || 'خطأ غير معروف'}</p>
            </div>
          </div>
        </div>`;
    }
  }
}

boot();


// ─────────────────────────────────────────────────────────────────────────────
// BACKUP SYSTEM — SQLite export/import
const _backupOperationGuard = createExclusiveOperationGuard();

function _setBackupControlsDisabled(disabled) {
  const exportBtn = document.getElementById('exportBackupBtn');
  const importBtn = document.getElementById('importBackupBtn');
  if (exportBtn) exportBtn.disabled = disabled;
  if (importBtn) importBtn.disabled = disabled;
}
function _beginBackupOperation() {
  if (!_backupOperationGuard.tryAcquire()) return false;
  _setBackupControlsDisabled(true);
  return true;
}
function _endBackupOperation() {
  _backupOperationGuard.release();
  _setBackupControlsDisabled(false);
}
async function _downloadBackup(json, filenameHint) {
  const filename = filenameHint || (()=>{ const now=new Date(); const pad=(n)=>String(n).padStart(2,'0'); return `karta-backup-${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}.json`; })();
  if (_isElectronEnv() && window.karta?.saveBuffer) {
    try {
      const buf = new TextEncoder().encode(json);
      if (buf.length > 20 * 1024 * 1024) throw new Error('Backup too large (20MB)');
      const res = await window.karta.saveBuffer(buf, filename, [{ name: 'Backup', extensions: ['json'] }]);
      if (res && res.canceled) return null;
      if (res && res.filePath) {
        // Optional show in folder handled by main's saveBuffer success
        return res.filePath;
      }
      return filename;
    } catch (e) {
      console.warn('[Backup] Electron save failed, fallback to browser', e?.message);
    }
  }
  const blob = new Blob([json], { type: 'application/json' });
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => { URL.revokeObjectURL(anchor.href); anchor.remove(); }, 1000);
  return filename;
}
async function _getCsrfHeaders(){
  let csrf='';
  try{ const r=await fetch('/api/auth/status', {credentials:'include'}); const j=await r.json(); csrf=j.csrfToken||''; }catch{}
  const h={'Content-Type':'application/json','X-CSRF-Token': csrf};
  try{ if(typeof location!=='undefined' && location.origin) h['Origin']=location.origin; }catch{}
  return h;
}
async function _exportFullBackup() {
  if (!_beginBackupOperation()) return;
  try {
    const headers=await _getCsrfHeaders();
    // Export via SQLite server
    let res=await fetch('/api/backup/export', {method:'GET', credentials:'include', headers});
    if(!res.ok){
      // fallback POST
      res=await fetch('/api/backup/export', {method:'POST', credentials:'include', headers, body: JSON.stringify({})});
    }
    if(!res.ok){
      const t=await res.text().catch(()=>res.statusText);
      throw new Error(t||`HTTP ${res.status}`);
    }
    const backup=await res.json();
    const json=JSON.stringify(backup);
    const result = await _downloadBackup(json);
    if (result === null) { alert('⚠️ تم إلغاء حفظ النسخة الاحتياطية'); _endBackupOperation(); return; }
    alert(`✅ تم تجهيز النسخة الاحتياطية للتنزيل\n${result}\n\nتأكد من اكتمال التنزيل قبل المتابعة.`);
  } catch (err) {
    console.error('[Backup] Export failed:', err);
    alert(`❌ فشل تصدير النسخة الاحتياطية\n${err.message || 'خطأ غير معروف'}`);
  } finally {
    _endBackupOperation();
  }
}
function _restoreSummary(backup){
  const totalRecords = backup._meta ? Object.values(backup._meta.recordCounts||{}).reduce((s,c)=>s+c,0) : 0;
  const storeCount = backup._meta ? (backup._meta.storeNames||[]).length : 0;
  return {
    storeCount, totalRecords,
    exportDate: backup._meta?.exportedAt ? new Date(backup._meta.exportedAt).toLocaleString('ar-EG') : 'غير معروف',
  };
}
function _showRestoreFailure(err) {
  console.error('[Backup] Restore failed:', err);
  if (err instanceof BackupRestoreError && err.phase === 'verification') {
    alert('⚠️ اكتملت معاملة الاستعادة لكن فشل التحقق اللاحق.\n\nتوقف عن استخدام التطبيق، أعد تحميل الصفحة، واحفظ الحالة الحالية للتحقيق. لم يتم عرض نجاح للاستعادة.');
    return;
  }
  alert(`❌ فشلت أو أُلغيت معاملة الاستعادة\n${err?.message || 'خطأ غير معروف'}\n\nلم يتم عرض نجاح للاستعادة.`);
}
async function _importFullBackup() {
  if (!_beginBackupOperation()) return;
  if (_isElectronEnv() && window.karta?.openFileDialog) {
    try {
      const res = await window.karta.openFileDialog({ title: 'اختر ملف النسخة الاحتياطية' });
      if (res.canceled || !res.content) { _endBackupOperation(); return; }
      let backup, summary;
      try {
        backup = JSON.parse(res.content);
        if (!backup || !backup._meta) throw new Error('ملف النسخة غير صالح');
        summary = _restoreSummary(backup);
      } catch (err) {
        console.error('[Backup] Validation failed:', err);
        alert(`❌ لم يتم استيراد النسخة الاحتياطية\\n${err.message || 'ملف النسخة غير صالح'}\\nلم يتم تغيير أي بيانات.`);
        _endBackupOperation();
        return;
      }
      const message = `⚠️ النسخة الاحتياطية اجتازت التحقق الأولي\\n\\n`
        + `📅 تاريخ النسخة: ${summary.exportDate}\\n`
        + `📦 عدد الجداول: ${summary.storeCount}\\n`
        + `📊 عدد السجلات: ${summary.totalRecords}\\n\\n`
        + `⚠️ سيتم استبدال جميع الجداول النشطة في عملية واحدة.\\n`
        + `⚠️ أغلق أي تبويبات أخرى لنظام Karta قبل المتابعة.\\n\\n`
        + `هل تريد المتابعة؟`;
      if (!confirm(message)) { _endBackupOperation(); return; }
      if (!confirm('⚠️ تأكيد نهائي: سيتم استبدال جميع البيانات الحالية بالنسخة التي تم التحقق منها. هل أنت متأكد؟')) { _endBackupOperation(); return; }
      try {
        const headers = await _getCsrfHeaders();
        const restoreRes = await fetch('/api/backup/restore', { method: 'POST', credentials: 'include', headers, body: JSON.stringify({ backup }) });
        if (!restoreRes.ok) {
          const j = await restoreRes.json().catch(() => ({}));
          const err = new Error(j.message || `HTTP ${restoreRes.status}`);
          err.phase = 'transaction';
          throw err;
        }
      } catch (err) {
        _showRestoreFailure(err);
        _endBackupOperation();
        return;
      }
      alert('✅ تم استيراد النسخة الاحتياطية والتحقق منها بنجاح!\\nسيتم إعادة تحميل الصفحة...');
      _endBackupOperation();
      window.location.reload();
      return;
    } catch (e) {
      console.warn('[Backup] Electron open failed, fallback to browser', e?.message);
    }
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.style.display = 'none';
  document.body.appendChild(input);
  let changeStarted = false;
  const releaseCancelledPicker = () => {
    setTimeout(() => {
      if (changeStarted) return;
      input.remove();
      _endBackupOperation();
    }, 250);
  };
  window.addEventListener('focus', releaseCancelledPicker, { once: true });
  input.addEventListener('change', async () => {
    changeStarted = true;
    const file = input.files?.[0];
    input.remove();
    if (!file) { _endBackupOperation(); return; }
    let backup;
    let summary;
    try {
      const text = await file.text();
      backup = JSON.parse(text);
      if(!backup || !backup._meta) throw new Error('ملف النسخة غير صالح');
      summary = _restoreSummary(backup);
    } catch (err) {
      console.error('[Backup] Validation failed:', err);
      alert(`❌ لم يتم استيراد النسخة الاحتياطية\n${err.message || 'ملف النسخة غير صالح'}\nلم يتم تغيير أي بيانات.`);
      _endBackupOperation();
      return;
    }
    const message = `⚠️ النسخة الاحتياطية اجتازت التحقق الأولي\n\n`
      + `📅 تاريخ النسخة: ${summary.exportDate}\n`
      + `📦 عدد الجداول: ${summary.storeCount}\n`
      + `📊 عدد السجلات: ${summary.totalRecords}\n\n`
      + `⚠️ سيتم استبدال جميع الجداول النشطة في عملية واحدة.\n`
      + `⚠️ أغلق أي تبويبات أخرى لنظام Karta قبل المتابعة.\n\n`
      + `هل تريد المتابعة؟`;
    if (!confirm(message)) { _endBackupOperation(); return; }
    if (!confirm('⚠️ تأكيد نهائي: سيتم استبدال جميع البيانات الحالية بالنسخة التي تم التحقق منها. هل أنت متأكد؟')) { _endBackupOperation(); return; }
    try {
      const headers=await _getCsrfHeaders();
      const res=await fetch('/api/backup/restore', {method:'POST', credentials:'include', headers, body: JSON.stringify({backup})});
      if(!res.ok){
        const j=await res.json().catch(()=>({}));
        const err=new Error(j.message||`HTTP ${res.status}`);
        err.phase='transaction';
        throw err;
      }
    } catch (err) {
      _showRestoreFailure(err);
      _endBackupOperation();
      return;
    }
    alert('✅ تم استيراد النسخة الاحتياطية والتحقق منها بنجاح!\nسيتم إعادة تحميل الصفحة...');
    _endBackupOperation();
    window.location.reload();
  });
  try { input.click(); } catch (err) { input.remove(); _endBackupOperation(); throw err; }
}
function _initBackupSystem() {
  const exportBtn = document.getElementById('exportBackupBtn');
  const importBtn = document.getElementById('importBackupBtn');
  if (exportBtn && !exportBtn.dataset.bound) { exportBtn.dataset.bound = '1'; exportBtn.addEventListener('click', _exportFullBackup); }
  if (importBtn && !importBtn.dataset.bound) { importBtn.dataset.bound = '1'; importBtn.addEventListener('click', _importFullBackup); }
}
if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', () => setTimeout(_initBackupSystem, 500)); } else { setTimeout(_initBackupSystem, 500); }
