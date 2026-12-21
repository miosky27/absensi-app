'use strict';
const crypto=require('node:crypto');
const digest=(v)=>crypto.createHash('sha256').update(String(v)).digest('hex');
function equal(a,b){return typeof a==='string'&&typeof b==='string'&&crypto.timingSafeEqual(Buffer.from(digest(a),'hex'),Buffer.from(digest(b),'hex'))}
function setPassword(config,pw,{preserveReport=false}={}){
  if(typeof pw!=='string'||!pw||pw.length>512)throw Error('Password tidak valid');
  const salt=crypto.randomBytes(16).toString('hex');
  config.adminPasswordSalt=salt;config.adminPasswordHash=crypto.scryptSync(pw,salt,32).toString('hex');
  if(!preserveReport||!config.adminReportKey)config.adminReportKey=digest(pw+':report-key').slice(0,24);
  delete config.adminPassword;
  return config;
}
function verifyPassword(c,pw){return typeof pw==='string'&&pw.length>0&&pw.length<=512&&!!c.adminPasswordSalt&&!!c.adminPasswordHash&&equal(crypto.scryptSync(pw,c.adminPasswordSalt,32).toString('hex'),c.adminPasswordHash)}
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function encodeBase32(buf){let n=0,bits=0,result='';for(const x of buf){n=(n<<8)|x;bits+=8;while(bits>=5){bits-=5;result+=alphabet[(n>>>bits)&31]}}if(bits)result+=alphabet[(n<<(5-bits))&31];return result}
function decodeBase32(s){let n=0,bits=0;const a=[];for(const x of s){const i=alphabet.indexOf(x);if(i<0)throw Error('Invalid TOTP key');n=(n<<5)|i;bits+=5;if(bits>=8){bits-=8;a.push((n>>>bits)&255)}}return Buffer.from(a)}
function totp(secret,step){const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(step));const h=crypto.createHmac('sha1',decodeBase32(secret)).update(b).digest(),o=h[h.length-1]&15;return String((h.readUInt32BE(o)&0x7fffffff)%1e6).padStart(6,'0')}
function newMfa(){return encodeBase32(crypto.randomBytes(20))}
function acceptTotp(secret,code,last=-1,now=Date.now()){if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;const step=Math.floor(now/30000);for(const s of [step,step-1,step+1])if(s>last&&equal(totp(secret,s),code))return s;return null}
function recoveryCodes(){return Array.from({length:8},()=>crypto.randomBytes(8).toString('hex'))}
function consumeMfa(c,code,now=Date.now()){
 if(!c.adminMfaSecret)return true;
 const step=acceptTotp(c.adminMfaSecret,code,c.adminMfaStep??-1,now);
 if(step!==null){c.adminMfaStep=step;return true}
 if(typeof code!=='string'||code.length!==16)return false;
 const h=digest(code.toLowerCase()),idx=(c.adminMfaRecovery||[]).findIndex(v=>equal(v,h));
 if(idx<0)return false;c.adminMfaRecovery.splice(idx,1);return true
}
function limiter({max=8,windowMs=60000}={}){const attempts=new Map();return key=>{const now=Date.now();for(const [k,v] of attempts)if(v.until<=now)attempts.delete(k);let a=attempts.get(key);if(!a){if(attempts.size>=4096)return false;a={n:0,until:now+windowMs};attempts.set(key,a)}return ++a.n<=max}}
function safeConfig(c){return Object.fromEntries(Object.entries(c).filter(([k])=>!/^admin(Password|ReportKey|Mfa|AuthRevision)|^ownerPassword(Hash|Salt)$/.test(k)))}
module.exports={setPassword,verifyPassword,newMfa,totp,acceptTotp,recoveryCodes,consumeMfa,digest,limiter,safeConfig};
