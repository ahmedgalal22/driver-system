/**
 * health.js — minimal testable helper for backend readiness
 * Used by electron/main.js waitForBackendReady
 */

export function isHealthReady(httpOk, json) {
  // Backend is ready ONLY when HTTP ok and parsed JSON has ok === true
  // Explicit false, missing ok, malformed JSON must not mark ready
  return httpOk === true && json !== null && typeof json === 'object' && json.ok === true;
}

export function parseHealthJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
