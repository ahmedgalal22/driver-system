import { EXPECTED_ORIGIN } from '../config.js';

export function originRequired(req,res,next){
  const origin = req.get('Origin');
  if(!origin || origin === 'null' || typeof origin !== 'string'){
    return res.status(403).json({code:'origin', message:'Origin required'});
  }
  let parsed;
  try{ parsed = new URL(origin); }catch{
    return res.status(403).json({code:'origin', message:'Malformed Origin'});
  }
  const norm = parsed.origin;
  if(norm !== EXPECTED_ORIGIN){
    return res.status(403).json({code:'origin', message:'Unexpected Origin'});
  }
  next();
}
