const TIMEZONE='Africa/Cairo';
function _isIntlSupported(){
  try{
    const f=new Intl.DateTimeFormat('en-CA',{timeZone:TIMEZONE,year:'numeric',month:'2-digit',day:'2-digit'});
    return /^\d{4}/.test(f.format(new Date(2026,0,1)));
  }catch{ return false; }
}
function _intlParts(date){
  const f=new Intl.DateTimeFormat('en-US',{timeZone:TIMEZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const parts={};
  for(const {type,value} of f.formatToParts(date)){
    if(type==='year') parts.year=value;
    if(type==='month') parts.month=value;
    if(type==='day') parts.day=value;
    if(type==='hour') parts.hour=value==='24'?'00':value;
    if(type==='minute') parts.minute=value;
    if(type==='second') parts.second=value;
  }
  return parts;
}
function _localParts(date){
  return {year:String(date.getFullYear()),month:String(date.getMonth()+1).padStart(2,'0'),day:String(date.getDate()).padStart(2,'0'),hour:String(date.getHours()).padStart(2,'0'),minute:String(date.getMinutes()).padStart(2,'0'),second:String(date.getSeconds()).padStart(2,'0')};
}
function _getParts(date){ return _isIntlSupported()? _intlParts(date): _localParts(date); }
function cairoTodayStrict(){
  try{
    // Primary: en-CA yields YYYY-MM-DD directly, most reliable for strict Cairo date
    const fmt = new Intl.DateTimeFormat('en-CA', {timeZone:TIMEZONE, year:'numeric', month:'2-digit', day:'2-digit'});
    const tz = fmt.resolvedOptions().timeZone;
    if(tz !== TIMEZONE) throw new Error(`Incorrect timezone: resolved ${tz} !== ${TIMEZONE}`);
    const str = fmt.format(new Date());
    if(!/^\d{4}-\d{2}-\d{2}$/.test(str)) throw new Error('Incomplete date');
    // Validate calendar
    const y=Number(str.slice(0,4)), m=Number(str.slice(5,7)), d=Number(str.slice(8,10));
    const isLeap=y%4===0&&(y%100!==0||y%400===0), dim=[31,isLeap?29:28,31,30,31,30,31,31,30,31,30,31];
    if(y<1||m<1||m>12||d<1||d>dim[m-1]) throw new Error('Invalid Cairo calendar date');
    return str;
  }catch(cause){ throw new Error('تعذر تحديد تاريخ القاهرة محلياً؛ لم يتم تسجيل حركة الصرف.',{cause}); }
}
function todayLocal(){ const p=_getParts(new Date()); return `${p.year}-${p.month}-${p.day}`; }
function nowLocal(){ const p=_getParts(new Date()); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`; }
function toLocalDate(date){ if(!(date instanceof Date)||isNaN(date.getTime())) return todayLocal(); const p=_getParts(date); return `${p.year}-${p.month}-${p.day}`; }
function toLocalDateTime(date){ if(!(date instanceof Date)||isNaN(date.getTime())) return nowLocal(); const p=_getParts(date); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`; }
const DateUtils=Object.freeze({cairoTodayStrict,todayLocal,nowLocal,toLocalDate,toLocalDateTime,TIMEZONE});
export { DateUtils };
export default DateUtils;
