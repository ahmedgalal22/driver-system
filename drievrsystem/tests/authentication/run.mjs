// Authentication integration with production modules and the IndexedDB shim.
// Single-operator: fixed admin credential, password-only login.
import { installIDB } from './idb-shim.mjs';
import { readFileSync } from 'node:fs';
installIDB();
const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key), clear: () => values.clear() };
};
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
const { DB } = await import('./database.js');
const { AuthService } = await import('./auth.js');
const { AuthRepository } = await import('./services/authRepository.js');
let failures = 0;
function ok(value, label) { console.log(`${value ? 'PASS' : 'FAIL'}  ${label}`); if (!value) failures++; }
async function rejects(fn) { try { await fn(); return false; } catch { return true; } }

await DB.init();

console.log('\n— fixed admin ID enforcement —');
ok(await rejects(() => AuthRepository.saveAdminCredentials({ id: 'admin2', password_hash: 'fixture' })), 'rejects save with non-admin id');
ok(!(await DB.getById('adminCredentials', 'admin')) && !(await DB.getById('adminCredentials', 'admin2')), 'no credential created after rejected save');

console.log('\n— first run and sessions —');
await AuthService.login('admin123');
const adminCredentials = await DB.getById('adminCredentials', 'admin');
ok(!!adminCredentials && adminCredentials.id === 'admin' && typeof adminCredentials.password_hash === 'string' && !('username' in adminCredentials) && !('role' in adminCredentials),
  'first login creates the default admin credential without username or role');
ok(DB.STORES.adminCredentials && !DB.STORES.adminCredentials.indexes.some(i => i.name.includes('username')),
  'adminCredentials store has no username index');
const session = AuthService.getSession();
ok(session && session.authenticated === true && !('username' in session) && !('role' in session),
  'session contains authenticated flag without username or role');
const reloadedAuth = await import('./auth.js?reload');
ok(reloadedAuth.AuthService.getSession()?.authenticated === true, 'session survives a fresh module load');
sessionStorage.setItem('financial_last_page', 'dashboardPage');
AuthService.logout();
ok(!localStorage.getItem('session') && !sessionStorage.getItem('financial_last_page') && !AuthService.getSession(),
  'logout clears the session and session storage');
ok(await rejects(() => AuthService.login('wrong')), 'incorrect password is rejected');

console.log('\n— admin credentials and data preservation —');
const hash = await AuthService.hashPassword('custom-admin-password');
await DB.update('adminCredentials', 'admin', { password_hash: hash });
const adminBefore = await DB.getById('adminCredentials', 'admin');
await DB.add('drivers', { id: 'data-preservation', name: 'Fixture driver' });
const driverBefore = await DB.getById('drivers', 'data-preservation');
await AuthService.initialize();
ok(JSON.stringify(await DB.getById('adminCredentials', 'admin')) === JSON.stringify(adminBefore)
  && JSON.stringify(await DB.getById('drivers', 'data-preservation')) === JSON.stringify(driverBefore),
  'initialization does not modify admin credentials or business data');
ok(await rejects(() => AuthService.login('admin123')), 'custom password is not reset to the default');
await AuthService.login('custom-admin-password');
ok(AuthService.getSession()?.authenticated === true
  && JSON.stringify(await DB.getById('adminCredentials', 'admin')) === JSON.stringify(adminBefore),
  'custom password authenticates without modifying admin data');

console.log('\n— password-only contract —');
ok(await rejects(() => AuthService.login('')), 'empty password is rejected');
const creds = await AuthRepository.getAdminCredentials();
ok(creds && creds.id === 'admin' && typeof creds.password_hash === 'string',
  'AuthRepository exposes fixed admin-credential operation');
const updated = await AuthRepository.saveAdminCredentials({ id: 'admin', password_hash: hash });
ok(updated && updated.password_hash === hash, 'admin credential save updates password hash');
ok(!(await DB.getById('adminCredentials', 'admin')).username, 'admin credential has no username field');

console.log('\n— business data without ownership —');
const businessDriver = await DB.add('drivers', { id: 'business-driver', name: 'Business driver' });
ok(businessDriver && businessDriver.name === 'Business driver' && !('username' in businessDriver),
  'business record creation does not require ownership metadata');
const updatedDriver = await DB.update('drivers', businessDriver.id, { name: 'Updated driver' });
ok(updatedDriver.name === 'Updated driver', 'business record update works');
const txResult = await DB.transaction(async tx => {
  await tx.add('drivers', { id: 'tx-driver', name: 'Tx driver' });
  return tx.getById('drivers', 'tx-driver');
});
ok(txResult && txResult.name === 'Tx driver', 'callback transaction works without user metadata');
const batchResult = await DB.transaction([{ op: 'add', store: 'drivers', payload: { id: 'batch-driver', name: 'Batch driver' } }]);
ok(batchResult.length === 1 && batchResult[0].name === 'Batch driver', 'batch transaction works without user metadata');

console.log('\n— navigation and login contracts —');
const app = readFileSync('./_src/app.js', 'utf8');
const dashboard = readFileSync('./_src/dashboard.js', 'utf8');
const loginHtml = readFileSync('./_src/login.html', 'utf8');
ok(!/session\??\.role|username.*admin/.test(app + dashboard),
  'application navigation and dashboard contain no username or role checks');
ok(app.includes('await initDashboardPage();') && app.includes('await AuthModule.initialize();'),
  'application initializes authentication and allows dashboard navigation');
ok(loginHtml.includes('id="loginForm"') && loginHtml.includes('id="password"') && !loginHtml.includes('id="username"'),
  'login screen requests password only');
const pageNames = ['homePage', 'dashboardPage', 'receiptPage', 'allReceiptsPage', 'ownersPage',
  'ownerDetailsPage', 'driverDetailsPage', 'officesPage', 'officeDetailsPage', 'loadPricesPage'];
const pages = Object.fromEntries(pageNames.map(id => [id, {
  id, hidden: false,
  classList: { add() { pages[id].hidden = true; }, remove() { pages[id].hidden = false; } } }]));
const dom = { getElementById: id => pages[id] || null,
  querySelectorAll: selector => selector === '.page' ? Object.values(pages) : [] };
const routing = app.slice(app.indexOf('const PAGE_MAP ='), app.indexOf('window.showPage = showPage;'));
let dashboardCalls = 0;
const showPage = new Function('document', 'sessionStorage', 'loadOwners', 'loadOffices', 'initAllReceiptsPage',
  'loadLoadPrices', 'initDashboardPage', 'initHomePage', `const LAST_PAGE_KEY = 'last';\n${routing}\nreturn showPage;`)(
  dom, sessionStorage, async () => {}, async () => {}, async () => {}, async () => {},
  async () => { dashboardCalls++; }, () => {});
let pagesAccessible = true;
for (const name of pageNames) {
  await showPage(name);
  if (pages[name].hidden) pagesAccessible = false;
}
ok(pagesAccessible && dashboardCalls === 1, 'all application pages, including dashboard, can be navigated without role checks');
console.log(failures ? `\n${failures} FAILURES` : '\nALL AUTHENTICATION ASSERTIONS PASSED');
process.exit(failures ? 1 : 0);
