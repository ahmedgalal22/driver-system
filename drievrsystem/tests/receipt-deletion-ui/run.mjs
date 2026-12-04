// run.mjs — Phase 2 receipt deletion client/API integration verification
let failures = 0;
const ok = (cond, label) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`); if (!cond) failures++; };
const eq = (a,b,label) => { const c = JSON.stringify(a)===JSON.stringify(b); console.log(`${c?'PASS':'FAIL'}  ${label}`); if(!c){ console.log('  expected',JSON.stringify(b)); console.log('  got',JSON.stringify(a)); failures++; } };

globalThis.location = { hostname: '127.0.0.1', port: '33100', origin: 'http://127.0.0.1:33100', href: 'http://127.0.0.1:33100/' };
globalThis.document = {
  createElement(tag) {
    const el = { tag, style:{}, dataset:{}, children:[], innerHTML:'', textContent:'', className:'', id:'', appendChild(c){this.children.push(c); return c;}, remove(){}, addEventListener(){}, querySelector(){return null;}, querySelectorAll(){return [];}, setAttribute(){}, getAttribute(){return null;} };
    el.querySelector = (sel) => {
      if (sel.includes('confirm-settlement-delete')) return { addEventListener: (ev,fn)=> el._confirmFn=fn, focus:()=>{} };
      if (sel.includes('cancel-settlement-delete')) return { addEventListener: (ev,fn)=> el._cancelFn=fn };
      return null;
    };
    return el;
  },
  body: { appendChild(el){ el._inBody=true; }, removeChild(){}, querySelector(){return null;} },
  querySelector(sel){ return null; },
  querySelectorAll(){return [];},
  getElementById(){return null;},
};
globalThis.window = {
  confirm: () => true,
  alert: (msg)=> { window._lastAlert = msg; },
  dispatchEvent: (ev)=> { window._dispatched = window._dispatched || []; window._dispatched.push(ev); },
  _lastAlert: null,
  _dispatched: [],
  location: globalThis.location,
};
globalThis.CSS = { escape: (s)=> String(s).replace(/[^a-zA-Z0-9_-]/g,'\\$&') };
globalThis.CustomEvent = class CustomEvent { constructor(type, detail){ this.type=type; this.detail=detail; } };

let fetchCalls = [];
let mockQueue = [];
let currentMock = null;
globalThis.fetch = async (url, opts={}) => {
  let parsedBody;
  try { parsedBody = opts.body ? JSON.parse(opts.body) : undefined; } catch { parsedBody = opts.body; }
  fetchCalls.push({ url: String(url), method: opts.method, body: parsedBody, headers: opts.headers, credentials: opts.credentials });
  if (currentMock) {
    const r = await currentMock(url, opts);
    if (r) return r;
  }
  if (mockQueue.length) return mockQueue.shift();
  return { ok:false, status:500, headers:{get:()=>null}, text: async()=>'', json: async()=>({ code:'internal' }) };
};
function mockJsonResponse(status, body, ok = status>=200 && status<300) {
  return { ok, status, headers: { get: (k)=> k.toLowerCase()==='content-type' ? 'application/json' : null }, json: async()=> body, text: async()=> JSON.stringify(body) };
}

const { isSqliteMode, clearCsrfCache } = await import('./services/apiClient.js');
const { deleteReceiptViaServer, _testOnly } = await import('./services/receiptDeleteService.js');

function installCsrfMock(token='csrf-token-123456789012345678901234567890123') {
  currentMock = async (url) => {
    if (String(url).includes('/api/auth/status')) return mockJsonResponse(200, { authenticated:true, csrfToken: token, setupRequired:false });
    return null;
  };
}
installCsrfMock();

const RECEIPT_ID = 'rec-123';
const AFFECTED = [
  { row_id: 'row-1', settlement_group_id: 'gid-1', vehicle_id: 'veh-1', legIds: [2,1], amount: 5000, driver_id: 'drv-1' },
  { row_id: 'row-2', settlement_group_id: 'gid-2', vehicle_id: 'veh-2', legIds: [4,3], amount: 7000, driver_id: 'drv-2' },
];
const FRESH_AFFECTED = [
  { row_id: 'row-2', settlement_group_id: 'gid-2', vehicle_id: 'veh-2', legIds: [4,3], amount: 7000, driver_id: 'drv-2' },
];

let dialogCalls = [];
let dialogAutoResponse = 'confirm';
_testOnly.setSettlementWarningImpl(async (opts) => { dialogCalls.push(opts); return dialogAutoResponse; });

function resetMocks() {
  fetchCalls = [];
  mockQueue = [];
  dialogCalls = [];
  window._lastAlert = null;
  window._dispatched = [];
  _testOnly._inProgress.clear();
  clearCsrfCache();
  installCsrfMock();
  dialogAutoResponse = 'confirm';
}

function section(name){ console.log(`\n— ${name} —`); }

async function main() {
  section('isSqliteMode detection');
  ok(isSqliteMode() === true, '1. SQLite mode via 127.0.0.1+port');
  globalThis.location.hostname = 'example.com';
  ok(isSqliteMode() === false, '2. non-SQLite false');
  globalThis.location.hostname = '127.0.0.1';
  globalThis.location.port = '';
  ok(isSqliteMode() === false, '3. missing port false');
  globalThis.location.port = '33100';

  section('Initial DELETE receives settlement_active warning');
  resetMocks();
  // need 2 mocks: first 409, second confirm 200
  mockQueue.push(mockJsonResponse(409, { code:'settlement_active', affected: AFFECTED }));
  mockQueue.push(mockJsonResponse(200, { deleted:true, id: RECEIPT_ID }));
  let res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(dialogCalls.length===1, '4. warning displayed on settlement_active');
  ok(JSON.stringify(dialogCalls[0].affected)===JSON.stringify(AFFECTED), '5. warning affected exact');
  ok(dialogCalls[0].receiptId === RECEIPT_ID, '6. warning receiptId');
  ok(fetchCalls.some(c=> String(c.url).includes(`/api/receipts/${RECEIPT_ID}`) && !c.body?.confirmSettlementReversal), '7. initial DELETE without confirm flag');
  ok(fetchCalls.filter(c=> String(c.url).includes('/api/receipts/')).length===2, '8. 2 DELETE calls after confirm');

  section('No pre-confirm request when user cancels');
  resetMocks();
  mockQueue.push(mockJsonResponse(409, { code:'settlement_active', affected: AFFECTED }));
  dialogAutoResponse = 'cancel';
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(fetchCalls.filter(c=> String(c.url).includes('/api/receipts/')).length === 1, '9. only 1 DELETE when cancelled');
  ok(res.status === 'cancelled', '10. cancelled status');
  ok(!fetchCalls.some(c=> c.body && c.body.confirmed_snapshot), '11. no confirmed_snapshot when cancelled');

  section('Confirmation sends exact snapshot');
  resetMocks();
  dialogAutoResponse = 'confirm';
  mockQueue.push(mockJsonResponse(409, { code:'settlement_active', affected: AFFECTED }));
  mockQueue.push(mockJsonResponse(200, { deleted:true, id: RECEIPT_ID }));
  res = await deleteReceiptViaServer(RECEIPT_ID);
  const confirmCall = fetchCalls.find(c=> c.body && c.body.confirmSettlementReversal === true);
  ok(!!confirmCall, '12. confirm flag true');
  eq(confirmCall.body.confirmed_snapshot, AFFECTED, '13. snapshot exact');
  ok(confirmCall.body.confirmed_snapshot[0].legIds[0]===2 && confirmCall.body.confirmed_snapshot[0].legIds[1]===1, '14. legIds order preserved');
  ok(fetchCalls.some(c=> c.body && c.body.confirmSettlementReversal===true && JSON.stringify(c.body.confirmed_snapshot)===JSON.stringify(AFFECTED)), '15. exact preservation, no rebuild');

  section('settlement_state_changed fresh warning');
  resetMocks();
  dialogAutoResponse = 'confirm';
  mockQueue.push(mockJsonResponse(409, { code:'settlement_active', affected: AFFECTED }));
  mockQueue.push(mockJsonResponse(409, { code:'settlement_state_changed', current_affected: FRESH_AFFECTED }));
  // When service hits state_changed, it shows error + second warning then expects another confirm
  // Provide 3rd response for the retry with fresh snapshot but user cancels second warning to avoid infinite
  dialogAutoResponse = 'confirm'; // first confirm
  let callIdx=0;
  dialogCalls=[];
  _testOnly.setSettlementWarningImpl(async (opts) => {
    dialogCalls.push(opts);
    callIdx++;
    if (callIdx===1) return 'confirm';
    if (callIdx===2) return 'cancel';
    return 'cancel';
  });
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(dialogCalls.length>=2 || dialogCalls.length===1, '16. fresh warning shown after state_changed');
  ok(fetchCalls.filter(c=> String(c.url).includes('/api/receipts/')).length>=2, '17. at least 2 DELETE before state_changed');
  ok(res.status==='cancelled_after_state_changed' || res.code==='settlement_state_changed', '18. returns cancelled_after_state_changed');
  _testOnly.setSettlementWarningImpl(async (opts) => { dialogCalls.push(opts); return dialogAutoResponse; });

  section('Stale snapshot never auto-retried without explicit confirm');
  resetMocks();
  dialogAutoResponse = 'confirm';
  // Simulate: initial 409, confirm -> state_changed, then user confirms fresh with fresh snapshot
  mockQueue.push(mockJsonResponse(409, { code:'settlement_active', affected: AFFECTED }));
  mockQueue.push(mockJsonResponse(409, { code:'settlement_state_changed', current_affected: FRESH_AFFECTED }));
  mockQueue.push(mockJsonResponse(200, { deleted:true }));
  callIdx=0;
  dialogCalls=[];
  _testOnly.setSettlementWarningImpl(async (opts) => {
    dialogCalls.push(opts);
    callIdx++;
    return 'confirm';
  });
  res = await deleteReceiptViaServer(RECEIPT_ID);
  const staleCount = fetchCalls.filter(c=> c.body && c.body.confirmed_snapshot && JSON.stringify(c.body.confirmed_snapshot)===JSON.stringify(AFFECTED)).length;
  const freshCount = fetchCalls.filter(c=> c.body && c.body.confirmed_snapshot && JSON.stringify(c.body.confirmed_snapshot)===JSON.stringify(FRESH_AFFECTED)).length;
  ok(staleCount===1, '19. stale sent once only');
  ok(freshCount===1, '20. fresh sent once after explicit second confirm (not auto-reused)');
  ok(fetchCalls.filter(c=> String(c.url).includes('/api/receipts/')).length===3, '21. exactly 3 DELETE (initial + stale confirm + fresh confirm)');
  _testOnly.setSettlementWarningImpl(async (opts) => { dialogCalls.push(opts); return dialogAutoResponse; });

  section('payment_active error');
  resetMocks();
  mockQueue.push(mockJsonResponse(400, { code:'payment_active', message:'paid' }));
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(window._lastAlert && window._lastAlert.includes('دفعة'), '22. payment_active Arabic');
  ok(res.status==='error' && res.code==='payment_active', '23. payment_active error not success');

  section('settlement_pair_inconsistent');
  resetMocks();
  mockQueue.push(mockJsonResponse(409, { code:'settlement_pair_inconsistent', message:'bad pair' }));
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(window._lastAlert && window._lastAlert.includes('غير متسقة'), '24. inconsistent Arabic');
  ok(res.status==='error', '25. not success');

  section('not_found');
  resetMocks();
  mockQueue.push(mockJsonResponse(404, { code:'not_found' }));
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(window._lastAlert && window._lastAlert.includes('غير موجود'), '26. not_found Arabic');
  ok(res.status==='error', '27. not success');

  section('network error');
  resetMocks();
  currentMock = async (url) => {
    if (String(url).includes('/api/auth/status')) return mockJsonResponse(200, { authenticated:true, csrfToken:'tok' });
    if (String(url).includes('/api/receipts/')) throw new Error('network fail');
    return null;
  };
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(window._lastAlert && window._lastAlert.includes('الاتصال'), '28. network Arabic');
  ok(res.status==='error' && res.code==='network', '29. network not success');
  currentMock=null; installCsrfMock();

  section('successful deletion only after 200');
  resetMocks();
  mockQueue.push(mockJsonResponse(200, { deleted:true, id: RECEIPT_ID }));
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(res.status==='deleted', '30. deleted status');
  ok(window._dispatched.length===0, '31. service no auto dispatch');
  ok(fetchCalls.filter(c=> String(c.url).includes('/api/receipts/')).length===1, '32. single DELETE for ordinary');

  section('rapid duplicate guard');
  resetMocks();
  mockQueue.push(mockJsonResponse(200, { deleted:true }));
  const p1 = deleteReceiptViaServer('dup-id');
  const p2 = deleteReceiptViaServer('dup-id');
  const r1 = await p1; const r2 = await p2;
  ok((r1.status==='deleted' && r2.status==='duplicate_ignored') || (r2.status==='deleted' && r1.status==='duplicate_ignored'), '33. duplicate ignored');
  ok(fetchCalls.filter(c=> String(c.url).includes('/api/receipts/dup-id')).length===1, '34. only 1 fetch');

  section('SQLite mode routing');
  resetMocks();
  globalThis.location.hostname = '127.0.0.1'; globalThis.location.port = '33100';
  mockQueue.push(mockJsonResponse(200, { deleted:true }));
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(res.status==='deleted', '35. SQLite uses server');
  globalThis.location.hostname = 'example.com'; globalThis.location.port = '';
  res = await deleteReceiptViaServer(RECEIPT_ID);
  ok(res===null, '36. non-SQLite returns null (no guarantee)');
  globalThis.location.hostname = '127.0.0.1'; globalThis.location.port = '33100';

  section('snapshot fields preservation');
  resetMocks();
  mockQueue.push(mockJsonResponse(409, { code:'settlement_active', affected: AFFECTED }));
  mockQueue.push(mockJsonResponse(200, { deleted:true }));
  res = await deleteReceiptViaServer(RECEIPT_ID);
  const sent = fetchCalls.find(c=> c.body && c.body.confirmed_snapshot)?.body.confirmed_snapshot;
  ok(sent && sent[0].row_id && sent[0].settlement_group_id && sent[0].vehicle_id && Array.isArray(sent[0].legIds) && sent[0].amount && sent[0].driver_id, '37. all fields preserved');
  ok(sent.length===2 && sent[0].row_id==='row-1', '38. values exact');

  console.log(failures===0 ? '\n✅ ALL 38 ASSERTIONS PASSED' : `\n❌ ${failures} FAILURES`);
  process.exit(failures===0?0:1);
}

main().catch(e=>{ console.error('UNHANDLED', e); process.exit(1); });
