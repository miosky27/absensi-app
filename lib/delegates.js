'use strict';
const crypto=require('node:crypto'),security=require('./security');
const ROLES=['Keuangan','SDM','Operasional'];
const normalize=email=>String(email||'').trim().toLowerCase();
function configure(doc,b,ownerEmail){
 const role=String(b.role||''),email=normalize(b.email),name=String(b.name||'').trim().slice(0,80);
 const old=doc.users.find(u=>u.id===b.id);
 if(b.action==='disable'){
   if(!old)throw Error('Akun tidak ditemukan');
   old.enabled=false;doc.sessions=doc.sessions.filter(s=>s.uid!==old.id);return;
 }
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email===normalize(ownerEmail)||!ROLES.includes(role)||!name||doc.users.some(u=>u.id!==old?.id&&u.email===email))throw Error('Email, nama atau peran tidak valid / sudah digunakan');
 if((!old||b.password)&& (typeof b.password!=='string'||b.password.length<12||b.password.length>512))throw Error('Password minimal 12 karakter');
 const u=old||{id:crypto.randomUUID()};
 Object.assign(u,{email,name,role,enabled:true});if(b.password)security.setPassword(u,b.password);
 if(!old)doc.users.push(u);
 doc.sessions=doc.sessions.filter(s=>s.uid!==u.id);
}
function signIn(doc,email,pw){const u=doc.users.find(x=>x.email===normalize(email)&&x.enabled);if(!u||!security.verifyPassword(u,pw))return null;
 const token=crypto.randomBytes(32).toString('hex'),now=Date.now();doc.sessions=doc.sessions.filter(s=>s.until>now);doc.sessions.push({uid:u.id,hash:security.digest(token),until:now+8*3600000});return {token,user:publicUser(u)};}
function session(doc,token){if(!token)return null;const s=doc.sessions.find(s=>s.hash===security.digest(token)&&s.until>Date.now());return s?doc.users.find(u=>u.id===s.uid&&u.enabled):null}
const publicUser=({id,name,email,role,enabled})=>({id,name,email,role,enabled});
module.exports={ROLES,configure,signIn,session,publicUser};
