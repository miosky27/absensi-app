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
