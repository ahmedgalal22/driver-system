/**
 * receiptDeleteService.js — SQLite server two-step deletion client
 * Preserves exact server snapshot, handles 409 warnings, prevents duplicates
 */

import { apiDeleteReceipt, clearCsrfCache } from './apiClient.js';
import { Money } from '../money.js';

const _inProgress = new Set();

function isDeleteInProgress(id) {
  return _inProgress.has(String(id));
}

function setDeleteInProgress(id, active) {
  const key = String(id);
  if (active) _inProgress.add(key);
  else _inProgress.delete(key);
}

function findDeleteButton(id) {
  try {
    return document.querySelector(`[data-action="delete-receipt"][data-id="${CSS.escape(String(id))}"]`);
  } catch {
    return document.querySelector(`[data-action="delete-receipt"][data-id="${String(id)}"]`);
  }
}

function setButtonDisabled(id, disabled) {
  const btn = findDeleteButton(id);
  if (btn) {
    btn.disabled = !!disabled;
    btn.setAttribute('aria-busy', disabled ? 'true' : 'false');
    btn.style.opacity = disabled ? '0.6' : '';
    btn.style.pointerEvents = disabled ? 'none' : '';
  }
}

// ---------- UI: settlement warning dialog ----------
function formatAmountCents(cents) {
  try {
    const n = Number(cents);
    if (!Number.isFinite(n)) return String(cents);
    // server amount is cents (integer), convert to decimal for display
    return Money.fmt(n / 100);
  } catch { return String(cents); }
}

function buildAffectedHtml(affected) {
  if (!Array.isArray(affected) || affected.length === 0) return '<p>لا توجد تفاصيل متاحة.</p>';
  const rows = affected.map((item, idx) => {
    const rowId = String(item.row_id || '');
    const groupId = String(item.settlement_group_id || '');
    const vehicleId = String(item.vehicle_id || '');
    const legIds = Array.isArray(item.legIds) ? item.legIds.join(', ') : String(item.legIds || '');
    const amount = formatAmountCents(item.amount);
    const driverId = String(item.driver_id || '');
    return `
      <tr>
        <td style="border:1px solid #e5e7eb;padding:6px;text-align:center;">${idx + 1}</td>
        <td style="border:1px solid #e5e7eb;padding:6px;word-break:break-all;">${escapeHtml(rowId)}</td>
        <td style="border:1px solid #e5e7eb;padding:6px;word-break:break-all;">${escapeHtml(driverId)}</td>
        <td style="border:1px solid #e5e7eb;padding:6px;word-break:break-all;">${escapeHtml(vehicleId)}</td>
        <td style="border:1px solid #e5e7eb;padding:6px;text-align:center;">${escapeHtml(amount)}</td>
        <td style="border:1px solid #e5e7eb;padding:6px;word-break:break-all;">${escapeHtml(groupId)}</td>
        <td style="border:1px solid #e5e7eb;padding:6px;word-break:break-all;">${escapeHtml(legIds)}</td>
      </tr>
    `;
  }).join('');
  return `
    <div style="max-height:40vh;overflow:auto;border:1px solid #e5e7eb;border-radius:8px;margin:12px 0;">
      <table style="width:100%;border-collapse:collapse;font-size:11px;">
        <thead>
          <tr style="background:#f8fafc;">
            <th style="border:1px solid #e5e7eb;padding:6px;">#</th>
            <th style="border:1px solid #e5e7eb;padding:6px;">رقم الصف</th>
            <th style="border:1px solid #e5e7eb;padding:6px;">السائق</th>
            <th style="border:1px solid #e5e7eb;padding:6px;">المركبة</th>
            <th style="border:1px solid #e5e7eb;padding:6px;">المبلغ</th>
            <th style="border:1px solid #e5e7eb;padding:6px;">مجموعة التسوية</th>
            <th style="border:1px solid #e5e7eb;padding:6px;">أرقام الحركات</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let _warningImpl = null;
export function setSettlementWarningImpl(fn) { _warningImpl = fn; }
function _invokeWarning(opts) { return (_warningImpl || showSettlementWarning)(opts); }
function showSettlementWarning({ affected, receiptId, isFresh = false, code = 'settlement_active' }) {
  return new Promise((resolve) => {
    const title = code === 'settlement_state_changed'
      ? '⚠️ تغيرت حالة التسوية'
      : '⚠️ تحذير: ستُعكس حركات التسوية';
    const intro = code === 'settlement_state_changed'
      ? 'تغيرت حالة التسوية منذ التحذير الأخير. يرجى مراجعة التفاصيل الجديدة وتأكيد الحذف مرة أخرى. لن تتم إعادة المحاولة تلقائياً.'
      : 'حذف هذا النموذج سيؤدي إلى عكس حركات التسوية النشطة التالية. يجب تأكيد الحذف بشكل منفصل.';
    const receiptInfo = receiptId ? `<p style="margin:8px 0;font-size:12px;color:#475569;">رقم النموذج: <code>${escapeHtml(receiptId)}</code></p>` : '';
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px;';
    overlay.innerHTML = `
      <div class="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-2xl" role="dialog" aria-modal="true" style="background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,0.3);padding:24px;width:100%;max-width:640px;max-height:90vh;overflow:auto;">
        <h3 style="font-size:16px;font-weight:700;margin:0 0 8px;">${title}</h3>
        <p style="font-size:13px;color:#334155;margin:0 0 8px;line-height:1.6;">${intro}</p>
        ${receiptInfo}
        ${buildAffectedHtml(affected)}
        <p style="font-size:12px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px;margin:8px 0;">سيتم عكس الحركات المذكورة فقط، ولن يتم حذف أي حركات أخرى.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;">
          <button type="button" data-action="confirm-settlement-delete" style="background:#dc2626;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-weight:700;cursor:pointer;">تأكيد الحذف مع عكس التسوية</button>
          <button type="button" data-action="cancel-settlement-delete" style="background:#f3f4f6;color:#374151;border:1px solid #d1d5db;border-radius:8px;padding:8px 16px;cursor:pointer;">إلغاء</button>
        </div>
      </div>
    `;
    const confirmBtn = overlay.querySelector('[data-action="confirm-settlement-delete"]');
    const cancelBtn = overlay.querySelector('[data-action="cancel-settlement-delete"]');
    const done = (val) => { overlay.remove(); resolve(val); };
    confirmBtn.addEventListener('click', () => done('confirm'));
    cancelBtn.addEventListener('click', () => done('cancel'));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done('cancel'); });
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done('cancel'); }
      if (e.key === 'Enter') { e.preventDefault(); done('confirm'); }
    });
    document.body.appendChild(overlay);
    confirmBtn.focus();
  });
}

function showError(message) {
  try { if (typeof alert !== 'undefined') alert(message); else if (typeof window !== 'undefined' && window.alert) window.alert(message); } catch {}
  try { if (typeof window !== 'undefined') window._lastAlert = message; } catch {}
}

// ---------- Core delete flow ----------
export async function deleteReceiptViaServer(id, { forceSqliteMode = null } = {}) {

  const key = String(id);
  if (isDeleteInProgress(key)) {
    return { status: 'duplicate_ignored' };
  }
  setDeleteInProgress(key, true);
  setButtonDisabled(key, true);

  try {
    // Initial request without confirmation
    let res;
    try {
      res = await apiDeleteReceipt(key, {});
    } catch (err) {
      showError(`❌ خطأ في الاتصال بالخادم: ${err.message || 'تعذر الاتصال'}`);
      return { status: 'error', code: 'network' };
    }

    if (res.ok && res.body && res.body.deleted === true) {
      // Ordinary deletion (no active settlement) — success
      return { status: 'deleted', body: res.body };
    }

    if (res.status === 409 && res.body && res.body.code === 'settlement_active') {
      const affected = res.body.affected;
      if (!Array.isArray(affected) || affected.length === 0) {
        showError('❌ استجابة غير متوقعة من الخادم: تفاصيل التسوية مفقودة.');
        return { status: 'error', code: 'unexpected' };
      }
      // Preserve exact snapshot — do not rebuild
      const snapshotToSend = affected; // exact reference, will be sent as-is
      const choice = await _invokeWarning({ affected, receiptId: key, code: 'settlement_active' });
      if (choice !== 'confirm') {
        return { status: 'cancelled' };
      }
      // Confirmation request with exact snapshot
      let confirmRes;
      try {
        confirmRes = await apiDeleteReceipt(key, { confirmSettlementReversal: true, confirmed_snapshot: snapshotToSend });
      } catch (err) {
        showError(`❌ خطأ في الاتصال بالخادم: ${err.message || 'تعذر الاتصال'}`);
        return { status: 'error', code: 'network' };
      }
      if (confirmRes.ok && confirmRes.body && confirmRes.body.deleted === true) {
        return { status: 'deleted', body: confirmRes.body };
      }
      if (confirmRes.status === 409 && confirmRes.body && confirmRes.body.code === 'settlement_state_changed') {
        const fresh = confirmRes.body.current_affected;
        showError('⚠️ تغيرت حالة التسوية منذ التحذير. سيتم عرض الحالة الجديدة.');
        // Display fresh warning, require explicit review before another confirmation
        const freshChoice = await _invokeWarning({ affected: fresh, receiptId: key, isFresh: true, code: 'settlement_state_changed' });
        if (freshChoice !== 'confirm') {
          return { status: 'cancelled_after_state_changed', code: 'settlement_state_changed' };
        }
        // Do NOT auto-retry with old snapshot; user must confirm fresh state, then we retry with fresh snapshot
        let retryRes;
        try {
          retryRes = await apiDeleteReceipt(key, { confirmSettlementReversal: true, confirmed_snapshot: fresh });
        } catch (err) {
          showError(`❌ خطأ في الاتصال بالخادم: ${err.message || 'تعذر الاتصال'}`);
          return { status: 'error', code: 'network' };
        }
        if (retryRes.ok && retryRes.body && retryRes.body.deleted === true) {
          return { status: 'deleted', body: retryRes.body };
        }
        // If retry still fails, show error
        handleErrorResponse(retryRes);
        return { status: 'error', code: retryRes.body?.code || 'retry_failed' };
      }
      handleErrorResponse(confirmRes);
      return { status: 'error', code: confirmRes.body?.code || 'confirm_failed' };
    }

    // Handle other error cases
    handleErrorResponse(res);
    return { status: 'error', code: res.body?.code || 'unknown', body: res.body };
  } finally {
    setDeleteInProgress(key, false);
    setButtonDisabled(key, false);
  }
}

function handleErrorResponse(res) {
  const code = res && res.body && res.body.code;
  const status = res && res.status;
  if (code === 'payment_active') {
    showError('❌ لا يمكن حذف النموذج: الصف مرتبط بدفعة شركة نشطة. يجب تغيير حالة الصف إلى غير مدفوع أولاً.');
    return;
  }
  if (code === 'settlement_pair_inconsistent') {
    showError('❌ تعذر الحذف: بيانات التسوية غير متسقة. يرجى مراجعة الحركات أو التواصل مع الدعم.');
    return;
  }
  if (code === 'settlement_state_changed') {
    // Already handled in caller fresh warning, but fallback
    showError('⚠️ تغيرت حالة التسوية. يرجى مراجعة التحذير الجديد وتأكيد الحذف مرة أخرى.');
    return;
  }
  if (code === 'not_found' || status === 404) {
    showError('❌ النموذج غير موجود أو تم حذفه مسبقاً.');
    return;
  }
  if (status === 401 || code === 'auth') {
    showError('❌ انتهت الجلسة أو غير مصرح. يرجى تسجيل الدخول مرة أخرى.');
    try { clearCsrfCache(); } catch {}
    return;
  }
  if (status === 403 || code === 'csrf' || code === 'origin') {
    showError('❌ فشل التحقق الأمني (CSRF/Origin). يرجى تحديث الصفحة وتسجيل الدخول مرة أخرى.');
    try { clearCsrfCache(); } catch {}
    return;
  }
  if (!res || !res.ok) {
    const msg = (res && res.body && (res.body.message || res.body.code)) || `HTTP ${status || 'unknown'}`;
    showError(`❌ فشل حذف النموذج: ${msg}`);
    return;
  }
  showError(`❌ استجابة غير متوقعة من الخادم: ${JSON.stringify(res.body || {}).slice(0,300)}`);
}

// For testing
export const _testOnly = {
  isDeleteInProgress,
  setDeleteInProgress,
  buildAffectedHtml,
  showSettlementWarning,
  setSettlementWarningImpl,
  handleErrorResponse,
  _inProgress,
};
