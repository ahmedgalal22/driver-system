import { getSession, refreshSession, sessionCookie, clearCookie } from '../auth/store.js';

export function authRequired(req,res,next){
  const token = req.cookies?.karta_sid;
  if(!token){
    res.setHeader('Set-Cookie', clearCookie());
    return res.status(401).json({code:'auth', message:'Authentication required'});
  }
  const sess = getSession(token);
  if(!sess){
    res.setHeader('Set-Cookie', clearCookie());
    return res.status(401).json({code:'auth', message:'Session expired'});
  }
  // 7d idle refresh
  refreshSession(token);
  // re-issue cookie with updated expiry
  const newExp = Date.now() + 7*24*60*60*1000;
  res.setHeader('Set-Cookie', sessionCookie(token, newExp));
  req.sessionToken = token;
  req.session = sess;
  next();
}
