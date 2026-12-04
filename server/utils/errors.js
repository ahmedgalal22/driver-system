/**
 * sanitizeError — intentional 600-character response-length and error-output safety limit.
 *
 * Why 600: prevents unbounded error payloads from exhausting memory/bandwidth,
 * limits log/response size for malformed inputs, and bounds any accidental
 * leakage window (paths, stacks) to a safe, auditable slice. Arabic user-facing
 * messages are short (<200 chars) so they are never truncated by this limit.
 * Internal raw errors are still logged server-side before sanitization.
 */
export function sanitizeError(err){
  const raw = err && err.message ? err.message : String(err || 'unknown');
  let msg = String(raw);
  msg = msg.replace(/\/[^\s]*karta\.db[^\s]*/gi, '[database]');
  msg = msg.replace(/\/[^\s]*\.db[^\s]*/gi, '[database]');
  msg = msg.replace(/\/tmp\/[^\s]*/gi, '[tmp]');
  msg = msg.replace(/\/home\/[^\s]*/gi, '[home]');
  msg = msg.replace(/[A-Z]:\\[^\s]*/g, '[path]');
  msg = msg.replace(/at\s+.*\(.*:\d+:\d+\)/g, '');
  msg = msg.replace(/stack:.*/gi, '');
  // Intentional safety cap — see header comment. Keeps Arabic messages readable.
  return msg.slice(0, 600).trim() || 'operation failed';
}

export function safeJsonError(res, status, code, err, fallbackMessage){
  const message = err ? sanitizeError(err) : (fallbackMessage || 'operation failed');
  return res.status(status).json({code, message});
}
