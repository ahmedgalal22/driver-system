/**
 * auth.js — consolidated module
 * Single-operator: fixed admin credential
 */

import { AuthRepository } from './services/authRepository.js';
import { DB } from './database.js';


// ========================================
// Services — AuthService
// ========================================

const SESSION_KEY = 'session';
const ADMIN_ID = 'admin';

function _assertString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`[Auth] ${label} is required`);
  }
  return value;
}

function _assertCrypto() {
  if (!crypto || !crypto.subtle) {
    throw new Error('[Auth] Web Crypto API is required');
  }
}

function _toHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hashPassword(password) {
  const clean = _assertString(password, 'password');
  _assertCrypto();
  const encoded = new TextEncoder().encode(clean);
  const buffer = await crypto.subtle.digest('SHA-256', encoded);
  return _toHex(buffer);
}

async function verifyPassword(password, hash) {
  const clean = _assertString(password, 'password');
  if (typeof hash !== 'string' || hash.trim() === '') {
    throw new Error('[Auth] password hash is required');
  }
  const expected = await hashPassword(clean);
  return expected === hash;
}

async function initialize() {
  await DB.init();
}

async function createInitialAdmin() {
  const existing = await AuthRepository.getAdminCredentials();
  if (existing) return null;

  const adminPayload = {
    id: ADMIN_ID,
    password_hash: await hashPassword('admin123'),
  };
  await AuthRepository.saveAdminCredentials(adminPayload);
  return adminPayload;
}

async function login(password) {
  const cleanPassword = _assertString(password, 'password');

  await initialize();
  await createInitialAdmin();

  const credentials = await AuthRepository.getAdminCredentials();

  if (!credentials) {
    throw new Error('Invalid credentials');
  }

  const ok = await verifyPassword(cleanPassword, credentials.password_hash);
  if (!ok) {
    throw new Error('Invalid credentials');
  }

  localStorage.setItem(SESSION_KEY, JSON.stringify({
    authenticated: true,
  }));

  return credentials;
}

function logout() {
  localStorage.removeItem(SESSION_KEY);
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.clear();
  }
}

function getSession() {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.authenticated !== true) return null;

  return {
    authenticated: true,
  };
}

function requireSession() {
  const session = getSession();
  if (!session) {
    throw new Error('Session required');
  }
  return session;
}

const AuthService = Object.freeze({
  hashPassword,
  verifyPassword,
  initialize,
  createInitialAdmin,
  login,
  logout,
  getSession,
  requireSession,
});



// ========================================
// Module — AuthModule
// ========================================

const AuthModule = Object.freeze({
  initialize: () => AuthService.initialize(),
  login: (...args) => AuthService.login(...args),
  logout: () => AuthService.logout(),
  getSession: () => AuthService.getSession(),
  requireSession: () => AuthService.requireSession(),
});



// ========================================
// Login Page — Events / Boot
// ========================================

function _byId(id) {
  return document.getElementById(id);
}

function _setError(message) {
  const errorEl = _byId('error');
  if (!errorEl) return;
  if (!message) {
    errorEl.textContent = '';
    return;
  }
  errorEl.textContent = message;
}

async function _handleSubmit(event) {
  event.preventDefault();
  _setError('');

  const password = _byId('password')?.value;

  try {
    await AuthModule.login(password);
    window.location.href = 'index.html';
  } catch (err) {
    const message = err?.message;
    if (!message) throw err;
    _setError(message);
  }
}

async function bootLoginPage() {
  if (typeof document === 'undefined') return;
  const form = _byId('loginForm');
  if (!form) return;

  form.addEventListener('submit', _handleSubmit);
  try {
    await initialize();
    const session = AuthModule.getSession();
    if (session) {
      window.location.href = 'index.html';
      return;
    }
  } catch (err) {
    _setError(err?.message || 'تعذر تهيئة تسجيل الدخول');
  }
}

bootLoginPage();



// ========================================
// Public API
// ========================================

export { AuthService, AuthModule };
