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
  return msg.slice(0, 600).trim() || 'operation failed';
}

export function safeJsonError(res, status, code, err, fallbackMessage){
  const message = err ? sanitizeError(err) : (fallbackMessage || 'operation failed');
  return res.status(status).json({code, message});
}
