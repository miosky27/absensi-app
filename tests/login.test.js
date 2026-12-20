const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {stagingCredentials}=require('../lib/login');
test('staging recovery cannot override production admin credentials',()=>{
 const env={ADMIN_EMAIL:'staging@example.invalid',STAGING_ADMIN_PASSWORD:'test-secret'};
 assert.equal(stagingCredentials('/data/absensi',env),null);
 assert.equal(stagingCredentials('/tmp/erlys-staging-data',{...env,ADMIN_EMAIL:'admin@example.invalid'}),null);
 assert.deepEqual(stagingCredentials('/tmp/erlys-staging-data',env),{adminEmail:env.ADMIN_EMAIL,adminPassword:env.STAGING_ADMIN_PASSWORD});
});
test('portal contains only three module links',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/hub.html'),'utf8');
 assert.deepEqual([...html.matchAll(/<a class="card"[^>]*href="([^"]+)"/g)].map(x=>x[1]),['/admin.html','/pos/','/']);
});
test('production preflight checks existing files and refuses another directory',()=>{
 const os=require('node:os'),{preflight}=require('../lib/cutover');
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'hub-cutover-'));
 try{
  const disk=path.join(temp,'disk'),data=path.join(disk,'data'),other=path.join(temp,'other');fs.mkdirSync(data,{recursive:true});fs.mkdirSync(other);
  assert.throws(()=>preflight(other,disk),/outside/);assert.throws(()=>preflight(data,disk),/missing/);
  fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({employees:[{name:'fixture'}],adminPassword:'test-only'}));
  fs.writeFileSync(path.join(data,'records.json'),JSON.stringify([{}]));
  const result=preflight(data,disk);assert.equal(result.counts.employees,1);assert.equal(result.counts.attendance,1);assert.equal(result.dataDir,data);assert.ok(result.freeBytes>result.jsonBytes);
  assert.equal(fs.existsSync(path.join(data,'erlys-hub.sqlite')),false);
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
