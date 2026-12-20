const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const portFree=require('./helpers/port');
async function start(t,enabled){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-pos-test-')),port=await portFree();
 const p=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,DATA_DIR:dir,PORT:String(port),HUB_POS_ENABLED:enabled?'1':'0',HUB_POS_DATA_DIR:dir,POS_DATABASE_URL:'',POS_ADMIN_PASSWORD:'test-only-pos-pass',POS_APP_SECRET:'test-only-key',ADMIN_EMAIL:'test@example.invalid',ADMIN_PASSWORD:'test-only-hub-pass'},stdio:'ignore'});
 t.after(()=>{p.kill();fs.rmSync(dir,{recursive:true,force:true})});
 const base='http://127.0.0.1:'+port;
 for(let i=0;i<60;i++){try{if((await fetch(base+'/api/pos-status')).ok)break}catch{}await new Promise(r=>setTimeout(r,100))}
 const call=async(method,url,body,token)=>{const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>null)}};
 return {base,call,dir};
}
test('POS is opt-in; legacy Hub remains usable and does not create POS data',async t=>{
 const s=await start(t,false);assert.equal((await s.call('GET','/api/pos-status')).body.enabled,false);assert.equal((await s.call('GET','/pos/api/ping')).status,503);assert.equal(fs.existsSync(path.join(s.dir,'pos-data.json')),false);
});
test('one app: POS session bridge, stock and report, no cash double posting, role boundary',async t=>{
 const s=await start(t,true);const {call}=s;
 assert.equal((await call('GET','/api/pos-status')).body.enabled,true);
 assert.equal((await fetch(s.base+'/hub.html')).status,200);
 assert.equal((await fetch(s.base+'/pos/')).status,200);
 assert.equal((await fetch(s.base+'/pos/logo.png')).status,200);
 assert.equal((await call('GET','/pos/api/me')).status,401);
 assert.equal((await call('GET','/api/business')).status,401);
 const hub=(await call('POST','/api/login',{email:'test@example.invalid',password:'test-only-hub-pass'})).body.token;
 assert.ok(hub);assert.equal((await call('GET','/pos/api/me',undefined,hub)).body.role,'Owner');
 const pos=(await call('POST','/pos/api/login',{admin:true,password:'test-only-pos-pass'})).body.token;
 assert.ok(pos);assert.equal((await call('GET','/api/business',undefined,pos)).status,401);
 const date='2026-12-20',at=Date.parse(date+'T12:30:00+07:00');
 const push=await call('POST','/pos/api/push',{ops:[
  {col:'cfg',id:'main',data:{outlets:[{id:'t1',n:'Outlet Uji'}]}},
  {col:'products',id:'p1',data:{id:'p1',name:'Roti Uji',price:10000,active:true,cost:3000}},
  {col:'history',id:'h1',data:{id:'h1',no:'#0001',out:'t1',at,total:20000,items:[{id:'p1',name:'Roti Uji',qty:2,price:10000}],pays:[{m:'cash',a:20000}]}},
  {col:'stock',id:'t1:p1',delta:8}
 ]},hub);
 assert.equal(push.status,200);
 const sales=await call('GET','/api/penjualan?from='+date+'&to='+date,undefined,hub);assert.equal(sales.status,200);assert.equal(sales.body.total.penjualan,20000);
 const business=await call('GET','/api/business?from='+date+'&to='+date,undefined,hub);assert.equal(business.status,200);assert.equal(business.body.pos.sales,20000);assert.equal(business.body.finance.income,0);assert.equal(business.body.pos.products[0].estimatedCost,6000);
 assert.equal((await call('POST','/pos/api/reset',{},hub)).status,403);
 assert.equal((await call('POST','/pos/webhook/ycloud',{},hub)).status,403);
 // A POS employee must not be able to obtain Hub admin data.
 const user=await call('POST','/pos/api/users',{name:'Kasir Uji',phone:'081200000001',password:'kasir-test-pass',role:'Kasir',out:'t1'},hub);assert.equal(user.status,200);
 const cashier=(await call('POST','/pos/api/login',{phone:'081200000001',password:'kasir-test-pass'})).body.token;
 assert.ok(cashier);assert.equal((await call('GET','/api/business',undefined,cashier)).status,401);assert.equal((await call('GET','/pos/api/users/list',undefined,cashier)).status,403);
 await call('POST','/api/logout',{},hub);
 assert.equal((await call('GET','/pos/api/me',undefined,hub)).status,401);
});
