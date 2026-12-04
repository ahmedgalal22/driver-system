/**
 * In-memory rate limiter for POST /api/karta/settlements only.
 * Policy: 10 requests per authenticated client IP in a rolling 60s window.
 * 11th within window => 429 with Arabic message.
 * Applied after auth/origin/csrf, so unauthenticated does not consume quota.
 * IP identity: follow Express trust-proxy; if none, use direct socket IP.
 * Do not trust arbitrary X-Forwarded-For unless trust proxy is configured.
 * Isolated to this endpoint; no effect on other APIs.
 * No DB transaction opened for 429 (middleware returns before handler).
 * Bounded memory: stale entries expire after 60s; periodic cleanup.
 */

// rolling window: keep timestamps within last 60s
const WINDOW_MS = 60_000;
const MAX = 10;

// ip -> { timestamps: number[] }
const buckets = new Map();

function getClientIp(req){
  // Express req.ip respects app.set('trust proxy') — follow existing trusted-proxy config.
  // If trust proxy not configured, req.ip falls back to socket remote address.
  // Direct socket fallback for robustness.
  const ip = req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown';
  return String(ip);
}

function cleanup(now){
  for(const [k, v] of buckets){
    // filter timestamps within window; if none left, delete bucket
    const alive = v.timestamps.filter(t => now - t < WINDOW_MS);
    if(alive.length === 0) buckets.delete(k);
    else v.timestamps = alive;
  }
}

export function kartaRateLimiter(req, res, next){
  const now = Date.now();
  const ip = getClientIp(req);

  // Bounded cleanup: periodically purge stale buckets.
  // Simple bounded approach: cleanup when map grows or every ~100ms window.
  // We cleanup on every request if size > 50, otherwise opportunistically.
  if(buckets.size > 50){
    cleanup(now);
  } else if(buckets.size > 0 && now % 20 === 0){
    // light periodic: ~5% of requests
    cleanup(now);
  }

  let entry = buckets.get(ip);
  if(!entry){
    entry = { timestamps: [] };
    buckets.set(ip, entry);
  } else {
    // prune to rolling window
    entry.timestamps = entry.timestamps.filter(t => now - t < WINDOW_MS);
  }

  if(entry.timestamps.length >= MAX){
    // Arabic 429, no internal details, no DB transaction
    return res.status(429).json({
      code: 'rate_limited',
      message: 'تم تجاوز الحد المسموح للطلبات، يرجى المحاولة بعد دقيقة'
    });
  }

  entry.timestamps.push(now);
  // keep bounded: ensure no unbounded growth beyond MAX (already limited)
  next();
}

// Isolated batch limiter — same policy, separate bucket to not weaken single limiter
const batchBuckets = new Map();
function batchCleanup(now){
  for(const [k,v] of batchBuckets){
    const alive = v.timestamps.filter(t => now - t < WINDOW_MS);
    if(alive.length===0) batchBuckets.delete(k); else v.timestamps = alive;
  }
}
export function kartaBatchRateLimiter(req,res,next){
  const now = Date.now();
  const ip = getClientIp(req);
  if(batchBuckets.size > 50) batchCleanup(now);
  else if(batchBuckets.size>0 && now % 20 ===0) batchCleanup(now);
  let entry = batchBuckets.get(ip);
  if(!entry){ entry={timestamps:[]}; batchBuckets.set(ip, entry); }
  else entry.timestamps = entry.timestamps.filter(t=> now - t < WINDOW_MS);
  if(entry.timestamps.length >= MAX){
    return res.status(429).json({ code:'rate_limited', message:'تم تجاوز الحد المسموح للطلبات، يرجى المحاولة بعد دقيقة' });
  }
  entry.timestamps.push(now);
  next();
}
export function _resetKartaBatchRateLimiter(){ batchBuckets.clear(); }

// Isolated update limiter — same policy, separate bucket
const updateBuckets = new Map();
function updateCleanup(now){
  for(const [k,v] of updateBuckets){
    const alive = v.timestamps.filter(t => now - t < WINDOW_MS);
    if(alive.length===0) updateBuckets.delete(k); else v.timestamps = alive;
  }
}
export function kartaUpdateRateLimiter(req,res,next){
  const now = Date.now();
  const ip = getClientIp(req);
  if(updateBuckets.size > 50) updateCleanup(now);
  else if(updateBuckets.size>0 && now % 20 ===0) updateCleanup(now);
  let entry = updateBuckets.get(ip);
  if(!entry){ entry={timestamps:[]}; updateBuckets.set(ip, entry); }
  else entry.timestamps = entry.timestamps.filter(t=> now - t < WINDOW_MS);
  if(entry.timestamps.length >= MAX){
    return res.status(429).json({ code:'rate_limited', message:'تم تجاوز الحد المسموح للطلبات، يرجى المحاولة بعد دقيقة' });
  }
  entry.timestamps.push(now);
  next();
}
export function _resetKartaUpdateRateLimiter(){ updateBuckets.clear(); }

// For test isolation: allow clearing state between isolated DATA_DIR servers.
// Each server process has its own Map, but tests that reuse same process
// for sequential checks can reset.
export function _resetKartaRateLimiter(){
  buckets.clear();
  batchBuckets.clear();
  updateBuckets.clear();
}
export function _getKartaRateLimiterState(){
  return { size: buckets.size, batchSize: batchBuckets.size, updateSize: updateBuckets.size, windowMs: WINDOW_MS, max: MAX };
}
