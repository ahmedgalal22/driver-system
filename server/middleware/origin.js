import { EXPECTED_ORIGIN } from '../config.js';

export function originRequired(req,res,next){
  const origin = req.get('Origin');
  if(!origin || origin === 'null' || typeof origin !== 'string'){
    return res.status(403).json({code:'origin', message:'رأس الطلب Origin مطلوب'});
  }
  let parsed;
  try{ parsed = new URL(origin); }catch{
    return res.status(403).json({code:'origin', message:'صيغة رأس الطلب Origin غير صالحة'});
  }
  const norm = parsed.origin;
  if(norm !== EXPECTED_ORIGIN){
    return res.status(403).json({code:'origin', message:'أصل الطلب غير متوقع'});
  }
  next();
}
