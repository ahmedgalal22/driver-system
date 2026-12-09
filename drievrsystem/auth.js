/**
 * auth.js — SQLite session based auth
 */
const SESSION_KEY = 'session';

function _assertString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`[Auth] ${label} is required`);
  return value;
}
function _toHex(buffer){ return Array.from(new Uint8Array(buffer)).map(b=>b.toString(16).padStart(2,'0')).join(''); }
async function hashPassword(password){
  const clean=_assertString(password,'password');
  if(!crypto||!crypto.subtle) throw new Error('[Auth] Web Crypto API is required');
  const encoded=new TextEncoder().encode(clean);
  const buffer=await crypto.subtle.digest('SHA-256', encoded);
  return _toHex(buffer);
}
async function verifyPassword(password, hash){
  const clean=_assertString(password,'password');
  if(typeof hash!=='string'||!hash.trim()) throw new Error('[Auth] password hash is required');
  const expected=await hashPassword(clean);
  return expected===hash;
}
async function _getCsrf(){
  const res=await fetch('/api/auth/status', {credentials:'include'});
  const j=await res.json().catch(()=>null);
  return j;
}
async function initialize(){
  const status = await _getCsrf();
  if (!status || status.authenticated !== true) {
    try { localStorage.removeItem(SESSION_KEY); } catch {}
  }
  return status;
}
async function createInitialAdmin(){ return null; }
async function login(password){
  const cleanPassword=_assertString(password,'password');
  const headers={'Content-Type':'application/json','Origin': (typeof location!=='undefined'?location.origin:'http://127.0.0.1')};
  let res=await fetch('/api/auth/setup', {method:'POST', credentials:'include', headers, body: JSON.stringify({password: cleanPassword})});
  if(res.status===403){
    const j=await res.json().catch(()=>null);
    if(j && j.code==='already_setup'){
      // proceed to login
    } else throw new Error(j?.message||'Setup failed');
  } else if(!res.ok && res.status!==201 && res.status!==200){
    // setup may fail if already done; try login regardless
  }
  res=await fetch('/api/auth/login', {method:'POST', credentials:'include', headers:{'Content-Type':'application/json','Origin':headers.Origin}, body: JSON.stringify({password: cleanPassword})});
  if(!res.ok){
    const j=await res.json().catch(()=>null);
    throw new Error(j?.message||'Invalid credentials');
  }
  const lj=await res.json();
  localStorage.setItem(SESSION_KEY, JSON.stringify({authenticated:true, csrfToken: lj.csrfToken}));
  return {authenticated:true};
}
function logout(){
  localStorage.removeItem(SESSION_KEY);
  if(typeof sessionStorage!=='undefined') sessionStorage.clear();
  // also call server logout
  (async()=>{
    try{
      const st=await fetch('/api/auth/status', {credentials:'include'}).then(r=>r.json().catch(()=>null));
      const csrf=st?.csrfToken||'';
      await fetch('/api/auth/logout', {method:'POST', credentials:'include', headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,'Origin':(typeof location!=='undefined'?location.origin:'http://127.0.0.1')}});
    }catch{}
  })();
}
function getSession(){
  const raw=localStorage.getItem(SESSION_KEY);
  if(!raw) return null;
  let parsed=null;
  try{ parsed=JSON.parse(raw);}catch{ return null; }
  if(!parsed|| typeof parsed!=='object') return null;
  if(parsed.authenticated!==true) return null;
  return {authenticated:true};
}
function requireSession(){
  const s=getSession();
  if(!s) throw new Error('Session required');
  return s;
}
export const AuthService = Object.freeze({hashPassword, verifyPassword, initialize, createInitialAdmin, login, logout, getSession, requireSession});
export const AuthModule = Object.freeze({initialize:()=>AuthService.initialize(), login:(...a)=>AuthService.login(...a), logout:()=>AuthService.logout(), getSession:()=>AuthService.getSession(), requireSession:()=>AuthService.requireSession()});
function _byId(id){ return document.getElementById(id); }
function _setError(message){ const el=_byId('error'); if(!el) return; el.textContent=message||''; }
async function _handleSubmit(event){
  event.preventDefault(); _setError('');
  const password=_byId('password')?.value;
  try{ await AuthModule.login(password); window.location.href='index.html'; }catch(err){ _setError(err?.message||'خطأ'); }
}
async function bootLoginPage(){
  if(typeof document==='undefined') return;
  const form=_byId('loginForm'); if(!form) return;
  form.addEventListener('submit', _handleSubmit);
  try{
    const status = await initialize();
    if (status && status.authenticated === true) { window.location.href='index.html'; return; }
    const s=AuthModule.getSession(); if(s){ window.location.href='index.html'; return; }
  }catch(err){ _setError(err?.message||'تعذر تهيئة تسجيل الدخول'); }
}
bootLoginPage();
