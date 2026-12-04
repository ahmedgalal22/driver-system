import { validateCsrf } from '../auth/store.js';

export function csrfRequired(req,res,next){
  const token = req.cookies?.karta_sid;
  const header = req.get('X-CSRF-Token') || req.get('x-csrf-token');
  if(!header || typeof header !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(header)){
    return res.status(403).json({code:'csrf', message:'رمز الحماية CSRF مفقود أو غير صالح'});
  }
  // Validate via timingSafeEqual on base64url decoded 32B buffers
  // Note: login does NOT require CSRF (no session yet)
  if(!validateCsrf(token, header)){
    return res.status(403).json({code:'csrf', message:'رمز الحماية CSRF غير صالح'});
  }
  next();
}
