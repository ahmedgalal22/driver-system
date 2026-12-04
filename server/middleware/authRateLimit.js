/**
 * Auth rate limiters for POST /api/auth/setup and POST /api/auth/login
 * Bounded in-memory, per-IP, rolling 60s window, respects trust-proxy.
 * 10 requests per IP per 60s; independent buckets for setup/login.
 */
const WINDOW_MS = 60_000;
const MAX = 10;
const MAX_BUCKETS = 1000; // hard cap to prevent unbounded growth

function getClientIp(req){
  // Respect existing trusted-proxy config (app.set('trust proxy',1))
  const ip = req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown';
  return String(ip);
}

function createLimiter(){
  const buckets = new Map(); // ip -> {timestamps: number[]}
  function cleanup(now){
    for(const [k,v] of buckets){
      const alive = v.timestamps.filter(t=> now - t < WINDOW_MS);
      if(alive.length===0) buckets.delete(k);
      else v.timestamps = alive;
    }
    // hard cap: if still over limit, evict oldest entries
    if(buckets.size > MAX_BUCKETS){
      const excess = buckets.size - MAX_BUCKETS;
      const keys = [...buckets.keys()];
      for(let i=0;i<excess;i++) buckets.delete(keys[i]);
    }
  }
  function middleware(req,res,next){
    const now = Date.now();
    const ip = getClientIp(req);
    if(buckets.size > 50) cleanup(now);
    else if(buckets.size > 0 && now % 20 === 0) cleanup(now);

    let entry = buckets.get(ip);
    if(!entry){
      entry = { timestamps: [] };
      // bound: if at cap, refuse to create new bucket (treat as rate limited)
      if(buckets.size >= MAX_BUCKETS){
        return res.status(429).json({ code:'rate_limited', message:'تم تجاوز الحد المسموح للطلبات، يرجى المحاولة بعد دقيقة' });
      }
      buckets.set(ip, entry);
    } else {
      entry.timestamps = entry.timestamps.filter(t=> now - t < WINDOW_MS);
    }
    if(entry.timestamps.length >= MAX){
      return res.status(429).json({ code:'rate_limited', message:'تم تجاوز الحد المسموح للطلبات، يرجى المحاولة بعد دقيقة' });
    }
    entry.timestamps.push(now);
    next();
  }
  middleware._buckets = buckets;
  middleware._cleanup = cleanup;
  middleware._reset = ()=> buckets.clear();
  middleware._size = ()=> buckets.size;
  return middleware;
}

export const loginRateLimiter = createLimiter();
export const setupRateLimiter = createLimiter();

// test helpers
export function _resetAuthRateLimiters(){
  loginRateLimiter._reset();
  setupRateLimiter._reset();
}
export function _getAuthRateLimiterState(){
  return {
    loginSize: loginRateLimiter._size(),
    setupSize: setupRateLimiter._size(),
    windowMs: WINDOW_MS,
    max: MAX,
    maxBuckets: MAX_BUCKETS
  };
}
