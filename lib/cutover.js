'use strict';
const fs=require('node:fs'),path=require('node:path');
const {FILES}=require('./storage');
// Only enabled for explicit production preflight. Never create a directory,
// initialize a fresh config, or overwrite a legacy file from this routine.
function preflight(dir,root){
 const data=fs.realpathSync(dir),disk=fs.realpathSync(root),rel=path.relative(disk,data);
 if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('DATA_DIR is outside expected persistent disk');
 const migrated=fs.existsSync(path.join(data,'erlys-hub.sqlite'));
 const stats=fs.statfsSync(data),freeBytes=stats.bavail*stats.bsize;
 if(migrated)return {dataDir:data,configuredDir:dir,node:process.versions.node,alreadyMigrated:true,freeBytes};
 const docs={};let bytes=0;
 for(const file of FILES){const f=path.join(data,file);if(!fs.existsSync(f))continue;const raw=fs.readFileSync(f,'utf8');docs[file]=JSON.parse(raw);bytes+=Buffer.byteLength(raw);}
 if(!docs['config.json']||!Array.isArray(docs['config.json'].employees)||!Array.isArray(docs['records.json']))throw Error('Existing employee configuration or attendance records are missing');
 if(!docs['config.json'].adminPassword&&!(docs['config.json'].adminPasswordHash&&docs['config.json'].adminPasswordSalt))throw Error('Existing admin credentials missing');
 const minFree=Math.max(64*1024*1024,4*bytes);
 if(freeBytes<minFree)throw Error('Not enough free disk space for SQLite migration');
 require('node:sqlite'); // check runtime before mutating anything
 return {dataDir:data,configuredDir:dir,node:process.versions.node,alreadyMigrated:false,freeBytes,jsonBytes:bytes,files:Object.keys(docs).length,counts:counts(name=>docs[name])};
}
function counts(read){
 const n=x=>Array.isArray(x)?x.length:0;
 return {employees:n(read('config.json')?.employees),attendance:n(read('records.json')),leaves:n(read('leaves.json')),kasbon:n(read('kasbon.json')),invoices:n(read('invoice.json')?.invoice),finance:n(read('keuangan.json')?.trx),recipes:n(read('hpp.json')?.produk)};
}
module.exports={preflight,counts};
