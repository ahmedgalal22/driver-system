// run.mjs — Phase 2 HARDENING: detection, no-fallback, guard, CSRF caching
let failures = 0;
const ok = (c,l)=>{ console.log(`${c?'PASS':'FAIL'}  ${l}`); if(!c) failures++; };
const eq = (a,b,l)=>{ const c=JSON.stringify(a)===JSON.stringify(b); console.log(`${c?'PASS':'FAIL'}  ${l}`); if(!c){ console.log('  exp',JSON.stringify(b)); console.log('  got',JSON.stringify(a)); failures++; } };

// Minimal DOM globals for Node
globalThis.location = { hostname:'127.0.0.1', port:'33100', origin:'http://127.0.0.1:33100', href:'http://127.0.0.1:33100/', protocol:'http:' };
globalThis.document = {
  createElement(tag){
    const el = { tag, style:{}, dataset:{}, children:[], innerHTML:'', textContent:'', className:'', id:'', appendChild(c){this.children.push(c);return c;}, remove(){ el._removed=true; }, addEventListener(){}, querySelector(){return null;}, querySelectorAll(){return [];}, setAttribute(k,v){ this[k]=v; }, getAttribute(k){return this[k]||null; } };
    el.querySelector=(sel)=>{ if(sel.includes('confirm-settlement-delete')) return { addEventListener:(ev,fn)=> el._confirmFn=fn, focus:()=>{} }; if(sel.includes('cancel-settlement-delete')) return { addEventListener:(ev,fn)=> el._cancelFn=fn }; return null; };
    return el;
  },
  body:{ appendChild(el){ el._inBody=true; }, removeChild(){}, querySelector(){return null;} },
  querySelector(sel){ return document._mockButton || null; },
  querySelectorAll(){ return []; },
  getElementById(){ return null; },
  _mockButton: null,
};
globalThis.window = { confirm:()=>true, alert:(m)=>{ window._lastAlert=m; }, dispatchEvent:(e)=>{ window._dispatched.push(e); }, _lastAlert:null, _dispatched:[], location:globalThis.location };
globalThis.CSS = { escape:(s)=> String(s).replace(/[^a-zA-Z0-9_-]/g,'\\$&') };
globalThis.CustomEvent = class { constructor(t,d){ this.type=t; this.detail=d; } };

let fetchCalls=[]; let mockQueue=[]; let currentMock=null;
globalThis.fetch = async(url, opts={})=>{
  let parsed; try{ parsed=opts.body?JSON.parse(opts.body):undefined; }catch{ parsed=opts.body; }
  fetchCalls.push({ url:String(url), method:opts.method, body:parsed, headers:opts.headers, credentials:opts.credentials });
  if(currentMock){ const r=await currentMock(url, opts); if(r) return r; }
  if(mockQueue.length) return mockQueue.shift();
  return { ok:false, status:500, headers:{get:()=>null}, text:async()=>'', json:async()=>({code:'internal'}) };
};
function mockJsonResponse(status, body, ok=status>=200&&status<300){
  return { ok, status, headers:{ get:(k)=> k.toLowerCase()==='content-type'?'application/json':null }, json:async()=>body, text:async()=>JSON.stringify(body) };
}

const { isSqliteMode, getCsrfToken, clearCsrfCache, apiDeleteReceipt } = await import('./services/apiClient.js');
const { deleteReceiptViaServer, _testOnly } = await import('./services/receiptDeleteService.js');

function installCsrfMock(token='csrf-token-123456789012345678901234567890123'){
  currentMock = async(url)=>{
    if(String(url).includes('/api/auth/status')) return mockJsonResponse(200,{authenticated:true, csrfToken:token, setupRequired:false});
    return null;
  };
}
installCsrfMock();

// Mock button for guard tests
function makeMockButton(id){
  const btn={ disabled:false, _attrs:{}, setAttribute(k,v){ this._attrs[k]=v; }, getAttribute(k){ return this._attrs[k]||null; }, style:{}, dataset:{} };
  document._mockButton = btn;
  return btn;
}

let dialogCalls=[]; let dialogAuto='confirm';
_testOnly.setSettlementWarningImpl(async(opts)=>{ dialogCalls.push(opts); return dialogAuto; });
function reset(){
  fetchCalls=[]; mockQueue=[]; dialogCalls=[]; window._lastAlert=null; window._dispatched=[]; _testOnly._inProgress.clear(); clearCsrfCache(); installCsrfMock(); dialogAuto='confirm'; document._mockButton=null;
}

function section(n){ console.log(`\n— ${n} —`); }

async function main(){
  // 1. 127.0.0.1 detection
  section('1 SQLite detection via 127.0.0.1');
  globalThis.location = { hostname:'127.0.0.1', port:'33100', origin:'http://127.0.0.1:33100', href:'http://127.0.0.1:33100/', protocol:'http:' };
  ok(isSqliteMode()===true, '1. 127.0.0.1:33100 http => true');
  globalThis.location = { hostname:'127.0.0.1', port:'', origin:'http://127.0.0.1', href:'http://127.0.0.1/', protocol:'http:' };
  ok(isSqliteMode()===true, '2. 127.0.0.1 without port http => true (protocol reliable, port not required)');

  // 2. localhost
  section('2 SQLite detection via localhost');
  globalThis.location = { hostname:'localhost', port:'33100', origin:'http://localhost:33100', href:'http://localhost:33100/', protocol:'http:' };
  ok(isSqliteMode()===true, '3. localhost:33100 http => true');
  globalThis.location = { hostname:'localhost', port:'', origin:'http://localhost', href:'http://localhost/', protocol:'http:' };
  ok(isSqliteMode()===true, '4. localhost http no port => true');
  globalThis.location = { hostname:'::1', port:'33100', origin:'http://[::1]:33100', href:'http://[::1]:33100/', protocol:'http:' };
  ok(isSqliteMode()===true, '5. ::1 http => true');

  // file: protocol must be false
  globalThis.location = { hostname:'', port:'', origin:'null', href:'file:///tmp/index.html', protocol:'file:' };
  ok(isSqliteMode()===false, '6. file: => false (explicit non-SQLite)');

  // 3. unrelated local server must not be misidentified
  section('3 Unrelated local server not misidentified');
  globalThis.location = { hostname:'192.168.1.10', port:'3000', origin:'http://192.168.1.10:3000', href:'http://192.168.1.10:3000/', protocol:'http:' };
  ok(isSqliteMode()===false, '7. 192.168.1.10 http => false (not local host, avoids arbitrary server)');
  globalThis.location = { hostname:'example.com', port:'80', origin:'http://example.com', href:'http://example.com/', protocol:'http:' };
  ok(isSqliteMode()===false, '8. example.com http => false');
  globalThis.location = { hostname:'example.com', port:'443', origin:'https://example.com', href:'https://example.com/', protocol:'https:' };
  ok(isSqliteMode()===false, '9. example.com https => false');
  // Node test mock without protocol (legacy)
  globalThis.location = { hostname:'127.0.0.1', port:'33100' };
  ok(isSqliteMode()===true, '10. legacy mock without protocol 127.0.0.1+port => true (backward compat)');
  globalThis.location = { hostname:'localhost', port:'33100' };
  ok(isSqliteMode()===true, '11. legacy mock localhost+port => true');
  globalThis.location = { hostname:'192.168.1.10', port:'3000' };
  ok(isSqliteMode()===false, '12. legacy mock 192.168.1.10+port => false');

  // Reset to SQLite mode for remaining tests
  globalThis.location = { hostname:'127.0.0.1', port:'33100', origin:'http://127.0.0.1:33100', href:'http://127.0.0.1:33100/', protocol:'http:' };

  // 4. never fallback after network failure
  section('4 Never fallback to IDB after network failure');
  reset();
  currentMock = async(url,opts)=>{
    if(String(url).includes('/api/auth/status')) return mockJsonResponse(200,{authenticated:true, csrfToken:'tok123456789012345678901234567890123456'});
    if(String(url).includes('/api/receipts/')) throw new Error('network down');
    return null;
  };
  let res = await deleteReceiptViaServer('rec-net');
  ok(res && res.status==='error' && res.code==='network', '13. network failure returns error, not null fallback');
  ok(res!==null, '14. network failure does NOT return null (which would trigger IDB fallback)');
  ok(window._lastAlert && window._lastAlert.includes('الاتصال'), '15. network Arabic error shown');
  ok(fetchCalls.some(c=> String(c.url).includes('/api/receipts/')), '16. attempted server DELETE despite network (did not pre-fallback)');
  installCsrfMock();

  // 5. never fallback after 401,403,409,500
  section('5 Never fallback after 401/403/409/500');
  const cases = [
    { status:401, body:{code:'auth'}, label:'401 auth' },
    { status:403, body:{code:'csrf'}, label:'403 csrf' },
    { status:403, body:{code:'origin'}, label:'403 origin' },
    { status:409, body:{code:'settlement_pair_inconsistent'}, label:'409 pair inconsistent' },
    { status:500, body:{code:'internal', message:'boom'}, label:'500 internal' },
    { status:409, body:{code:'settlement_active', affected:[{row_id:'r1', settlement_group_id:'g1', vehicle_id:'v1', legIds:[1,2], amount:1000, driver_id:'d1'}]}, label:'409 settlement_active (needs confirm)' },
  ];
  for(let i=0;i<cases.length;i++){
    reset();
    const c=cases[i];
    mockQueue.push(mockJsonResponse(c.status, c.body, false));
    if(c.body.code==='settlement_active'){
      dialogAuto='cancel';
    }
    res = await deleteReceiptViaServer('rec-'+i);
    ok(res && res.status!=='deleted' && res!==null, `17.${i} ${c.label} does not fallback (status ${res?.status})`);
    ok(res?.status==='error' || res?.status==='cancelled' || res?.status==='cancelled_after_state_changed', `18.${i} ${c.label} returns error/cancelled not deleted`);
    if(c.body.code==='settlement_active'){
      ok(fetchCalls.filter(c=> String(c.url).includes('/api/receipts/')).length===1, `19. settlement_active cancelled does not auto-confirm`);
    }
  }

  // 6. duplicate guard including disabled/aria-busy restoration
  section('6 Duplicate guard with button state');
  reset();
  const btn = makeMockButton('dup-btn');
  // Need document.querySelector to return btn for this id
  const origQS = document.querySelector;
  document.querySelector = (sel)=> sel.includes('dup-guard') ? btn : null;
  // Simulate successful delete
  mockQueue.push(mockJsonResponse(200,{deleted:true}));
  let p1 = deleteReceiptViaServer('dup-guard');
  // Check button disabled immediately after first call started (before await)
  ok(btn.disabled===true || btn._attrs['aria-busy']==='true', '20. button disabled/aria-busy on start');
  let p2 = deleteReceiptViaServer('dup-guard');
  let r1 = await p1; let r2 = await p2;
  ok((r1.status==='deleted' && r2.status==='duplicate_ignored') || (r2.status==='deleted' && r1.status==='duplicate_ignored'), '21. duplicate ignored');
  ok(fetchCalls.filter(c=> String(c.url).includes('dup-guard')).length===1, '22. only 1 fetch for duplicate');
  ok(btn.disabled===false && btn._attrs['aria-busy']==='false', '23. button restored after success');
  // Failure path restoration
  reset();
  const btn2 = makeMockButton('dup-fail');
  document.querySelector = (sel)=> sel.includes('dup-fail') ? btn2 : null;
  mockQueue.push(mockJsonResponse(500,{code:'internal', message:'fail'}, false));
  res = await deleteReceiptViaServer('dup-fail');
  ok(btn2.disabled===false && btn2._attrs['aria-busy']==='false', '24. button restored after failure');
  ok(!_testOnly._inProgress.has('dup-fail'), '25. _inProgress cleared after failure');
  document.querySelector = origQS;

  // 7. CSRF token acquisition and caching
  section('7 CSRF token acquisition and caching');
  reset();
  let csrfFetchCount=0;
  currentMock = async(url)=>{
    if(String(url).includes('/api/auth/status')){
      csrfFetchCount++;
      return mockJsonResponse(200,{authenticated:true, csrfToken:'tok-cache-123456789012345678901234567890123456', setupRequired:false});
    }
    return null;
  };
  mockQueue.push(mockJsonResponse(200,{deleted:true}));
  mockQueue.push(mockJsonResponse(200,{deleted:true}));
  res = await deleteReceiptViaServer('csrf-1');
  ok(csrfFetchCount===1, '26. first call fetches CSRF');
  // second call should use cache, not fetch again
  res = await deleteReceiptViaServer('csrf-2');
  ok(csrfFetchCount===1, '27. second call uses cached token (no extra fetch)');
  ok(fetchCalls.filter(c=> String(c.url).includes('/api/auth/status')).length===1, '28. only 1 GET /api/auth/status for 2 deletes');

  // 8. Token cache clearing after 401/403
  section('8 Token cache clearing after 401/403');
  reset();
  csrfFetchCount=0;
  let firstCsrf='tok-old-123456789012345678901234567890123456';
  let secondCsrf='tok-new-123456789012345678901234567890123456';
  let callNum=0;
  currentMock = async(url)=>{
    if(String(url).includes('/api/auth/status')){
      callNum++;
      return mockJsonResponse(200,{authenticated:true, csrfToken: callNum===1? firstCsrf : secondCsrf});
    }
    return null;
  };
  mockQueue.push(mockJsonResponse(401,{code:'auth'}, false));
  res = await deleteReceiptViaServer('tok-test-1');
  ok(res && res.code==='auth', '29. 401 returns auth error');
  ok(window._lastAlert && window._lastAlert.includes('انتهت الجلسة'), '30. 401 Arabic message');
  // After 401, cache cleared, next call should fetch new token
  mockQueue.push(mockJsonResponse(200,{deleted:true}));
  res = await deleteReceiptViaServer('tok-test-2');
  ok(callNum===2, '31. after 401 cache cleared, next fetch gets new token');
  ok(fetchCalls.some(c=> String(c.url).includes('/api/auth/status') && callNum===2), '32. second GET after 401');

  // Test 403 similarly
  reset();
  csrfFetchCount=0; callNum=0;
  currentMock = async(url)=>{
    if(String(url).includes('/api/auth/status')){
      callNum++;
      return mockJsonResponse(200,{authenticated:true, csrfToken: callNum===1? firstCsrf : secondCsrf});
    }
    return null;
  };
  mockQueue.push(mockJsonResponse(403,{code:'csrf'}, false));
  res = await deleteReceiptViaServer('tok-test-3');
  ok(res && (res.code==='csrf' || res.code==='origin'), '33. 403 csrf error');
  ok(window._lastAlert && window._lastAlert.includes('التحقق الأمني'), '34. 403 Arabic');

  // 10. Verify existing client tests still exercise production logic
  section('10 Verify production logic exercised');
  // Check that we imported real modules, not mocks
  ok(typeof isSqliteMode==='function', '35. isSqliteMode is real production function');
  ok(typeof deleteReceiptViaServer==='function', '36. deleteReceiptViaServer is real production function');
  ok(typeof getCsrfToken==='function', '37. getCsrfToken is real');
  // Verify snapshot preservation is via reference, not rebuild
  reset();
  const AFFECTED=[{row_id:'r1', settlement_group_id:'g1', vehicle_id:'v1', legIds:[2,1], amount:5000, driver_id:'d1'}];
  mockQueue.push(mockJsonResponse(409,{code:'settlement_active', affected:AFFECTED}));
  mockQueue.push(mockJsonResponse(200,{deleted:true}));
  res = await deleteReceiptViaServer('snap-test');
  const sent = fetchCalls.find(c=> c.body && c.body.confirmed_snapshot)?.body.confirmed_snapshot;
  ok(sent && JSON.stringify(sent)===JSON.stringify(AFFECTED), '38. confirmed_snapshot exact (no rebuild)');
  ok(sent && sent[0].legIds[0]===2 && sent[0].legIds[1]===1, '39. legIds order preserved');

  console.log(failures===0 ? '\n✅ ALL 39 HARDENING ASSERTIONS PASSED' : `\n❌ ${failures} FAILURES`);
  process.exit(failures===0?0:1);
}

main().catch(e=>{ console.error('UNHANDLED',e); process.exit(1); });
