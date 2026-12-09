import { getSession, refreshSession, sessionCookie, clearCookie } from '../auth/store.js';

const PERSISTENT_MS = 90*24*60*60*1000;

export function authRequired(req,res,next){
  const token = req.cookies?.karta_sid;
  if(!token){
    res.setHeader('Set-Cookie', clearCookie());
    return res.status(401).json({code:'auth', message:'المصادقة مطلوبة، يرجى تسجيل الدخول'});
  }
  const sess = getSession(token);
  if(!sess){
    res.setHeader('Set-Cookie', clearCookie());
    return res.status(401).json({code:'auth', message:'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول'});
  }
  // 90d sliding refresh
  refreshSession(token);
  const newExp = Date.now() + PERSISTENT_MS;
  res.setHeader('Set-Cookie', sessionCookie(token, newExp));
  req.sessionToken = token;
  req.session = sess;
  next();
}
