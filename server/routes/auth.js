import express from 'express';
import { hashPassword, verifyPassword, validateHashFormat, createSession, getSession, deleteSession, sessionCookie, clearCookie, getAdminCredentials, saveAdminCredentials, isSetupDone } from '../auth/store.js';
import { originRequired } from '../middleware/origin.js';
import { loginRateLimiter, setupRateLimiter } from '../middleware/authRateLimit.js';
import { sanitizeError } from '../utils/errors.js';

const router = express.Router();

router.post('/setup', originRequired, setupRateLimiter, async (req,res)=>{
  try{
    if(isSetupDone()){
      return res.status(403).json({code:'already_setup', message:'Setup already completed'});
    }
    const {password} = req.body || {};
    if(typeof password !== 'string' || !password.trim()){
      return res.status(400).json({code:'validation', message:'password is required'});
    }
    const hash = await hashPassword(password);
    if(!validateHashFormat(hash)) return res.status(500).json({code:'hash', message:'Hash generation failed'});
    await saveAdminCredentials(hash);
    return res.status(201).json({ok:true});
  }catch(e){
    if(e && e.code === 'kdf_concurrency'){
      return res.status(503).json({code:'kdf_busy', message:'Server busy, please retry'});
    }
    return res.status(500).json({code:'setup', message: sanitizeError(e)});
  }
});

router.post('/login', originRequired, loginRateLimiter, async (req,res)=>{
  try{
    const {password} = req.body || {};
    if(typeof password !== 'string' || !password.trim()){
      return res.status(400).json({code:'validation', message:'password is required'});
    }
    const creds = await getAdminCredentials();
    if(!creds){
      return res.status(401).json({code:'auth', message:'Invalid credentials'});
    }
    if(!validateHashFormat(creds.password_hash)){
      return res.status(500).json({code:'hash_format', message:'Stored hash malformed'});
    }
    const ok = await verifyPassword(password, creds.password_hash);
    if(!ok) return res.status(401).json({code:'auth', message:'Invalid credentials'});

    const {token, csrf, expiresAt} = createSession();
    res.setHeader('Set-Cookie', sessionCookie(token, expiresAt));
    return res.json({authenticated:true, csrfToken:csrf});
  }catch(e){
    if(e && e.code === 'kdf_concurrency'){
      return res.status(503).json({code:'kdf_busy', message:'Server busy, please retry'});
    }
    return res.status(500).json({code:'login', message: sanitizeError(e)});
  }
});

import { authRequired } from '../middleware/auth.js';
import { csrfRequired } from '../middleware/csrf.js';

router.post('/logout', originRequired, authRequired, csrfRequired, (req,res)=>{
  deleteSession(req.sessionToken);
  res.setHeader('Set-Cookie', clearCookie());
  return res.json({ok:true});
});

router.get('/status', (req,res)=>{
  const token = req.cookies?.karta_sid;
  const sess = token ? getSession(token) : null;
  if(sess){
    return res.json({authenticated:true, csrfToken:sess.csrf, setupRequired:false});
  }
  return res.json({authenticated:false, setupRequired: !isSetupDone()});
});

router.get('/csrf', authRequired, (req,res)=>{
  return res.json({csrfToken: req.session.csrf});
});

export default router;
