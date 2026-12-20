const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const portFree=require('./helpers/port');
async function start(t,enabled,storage='',seed=null){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-pos-test-')),port=await portFree();
 if(seed)seed(dir);
 const p=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,HUB_STORAGE:storage,DATA_DIR:dir,PORT:String(port),HUB_POS_ENABLED:enabled?'1':'0',HUB_POS_DATA_DIR:dir,POS_DATABASE_URL:'',POS_ADMIN_PASSWORD:'test-only-pos-pass',POS_APP_SECRET:'test-only-key',ADMIN_EMAIL:'test@example.invalid',ADMIN_PASSWORD:'test-only-hub-pass'},stdio:'ignore'});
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
 const pos=(await call('POST','/pos/api/login',{identifier:'test@example.invalid',password:'test-only-hub-pass'})).body.token;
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
 const cashier=(await call('POST','/pos/api/login',{identifier:'+62 81200000001',password:'kasir-test-pass'})).body.token;
 assert.ok(cashier);assert.equal((await call('GET','/api/business',undefined,cashier)).status,401);assert.equal((await call('GET','/pos/api/users/list',undefined,cashier)).status,403);
 await call('POST','/api/logout',{},hub);
 assert.equal((await call('GET','/pos/api/me',undefined,hub)).status,401);
});
test('Hub recipe creates or links POS SKU, live cost updates, stock and historical cost preserved',async t=>{
 const {call}=await start(t,true);
 const hub=(await call('POST','/api/login',{email:'test@example.invalid',password:'test-only-hub-pass'})).body.token;
 const pos=(await call('POST','/pos/api/login',{identifier:'test@example.invalid',password:'test-only-hub-pass'})).body.token;
 const endpoint='/api/business/recipe-links';
 assert.equal((await call('GET',endpoint,undefined,pos)).status,401);
 const b=(await call('POST','/api/hpp/bahan',{nama:'Tepung',satuan:'gram',harga:10},hub)).body.bahan;
 const r=(await call('POST','/api/hpp/produk',{nama:'Roti asli',porsiHasil:2,resep:[{bahanId:b.id,jumlah:100}]},hub)).body.produk;
 const create={action:'create',recipeId:r.id,price:4000,category:'roti',kitchen:'RT'};
 assert.equal((await call('POST',endpoint,{...create,price:0},hub)).status,400);
 const result=await call('POST',endpoint,create,hub);assert.equal(result.status,200);
 const id=result.body.links[0].productId;assert.equal(result.body.costs[id].cost,500);
 assert.equal((await call('POST',endpoint,create,hub)).status,409);
 const pull=await call('GET','/pos/api/pull?since=0',undefined,pos);
 assert.equal(pull.body.hubCosts[id].cost,500);
 assert.ok(pull.body.changes.some(x=>x.col==='products'&&x.id===id&&x.data.price===4000));
 assert.ok(!pull.body.changes.some(x=>x.col==='hubRecipeLinks'));
 const at=Date.parse('2026-12-20T11:00:00+07:00');
 const ops=[{col:'history',id:'snap',data:{id:'snap',no:'#1',at,out:'t1',total:8000,items:[{id,name:'Roti asli',price:4000,qty:2,hpp:500}],pays:[{m:'cash',a:8000}]}},{col:'stock',id:'t1:'+id,delta:10}];
 assert.equal((await call('POST','/pos/api/push',{ops},hub)).status,200);
 assert.equal((await call('POST','/pos/api/push',{ops:[{col:'hubRecipeLinks',id:'main',data:{links:[]}}]},pos)).status,400);
 await call('POST','/api/hpp/bahan',{id:b.id,nama:'Tepung',satuan:'gram',harga:20},hub);
 const updated=await call('GET','/pos/api/pull?since='+pull.body.ver,undefined,pos);
 assert.equal(updated.body.hubCosts[id].cost,1000);
 const report=(await call('GET','/api/business?from=2026-12-20&to=2026-12-20',undefined,hub)).body;
 assert.equal(report.pos.products[0].estimatedCost,1000);
 assert.equal(report.finance.income,0);
 await call('POST','/api/hpp/bahan/'+b.id+'/aktif',{aktif:false},hub);
 assert.equal((await call('GET',endpoint,undefined,hub)).body.costs[id].cost,null);
 assert.equal((await call('POST',endpoint,{productId:id,recipeId:null},hub)).status,200);
 assert.equal((await call('GET','/pos/api/pull?since=0',undefined,pos)).body.hubCosts[id],undefined);
});

test('SQLite migration imports original JSON without reimporting stale legacy copies',t=>{
 const {openStorage}=require('../lib/storage'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-sqlite-migrate-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'hpp.json'),original={bahan:[{id:'a',nama:'Tepung',harga:10}],produk:[]};
 fs.writeFileSync(file,JSON.stringify(original));
 let s=openStorage(dir,true);assert.deepEqual(s.read(file),original);
 s.write(file,{...original,bahan:[]});s.write(path.join(dir,'pos-data.json'),{ver:1,docs:{},users:{},meta:{}});
 assert.ok(s.backup().some(x=>x.name==='pos-data.json'));s.close();
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),original);
 s=openStorage(dir,true);assert.deepEqual(s.read(file).bahan,[]);assert.equal(s.read(path.join(dir,'pos-data.json')).ver,1);s.close();
 assert.throws(()=>openStorage(dir,false),/Database terpadu/);
});
test('unified SQLite end-to-end: HR outlet+employee, raw materials, production, shipment, receipt, replay, sale and finance',async t=>{
 const s=await start(t,true,'sqlite',dir=>{
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({adminEmail:'test@example.invalid',adminPassword:'test-only-hub-pass',locations:[{name:'Outlet Uji A',shifts:[]},{name:'Outlet Uji B',shifts:[]}],employees:[{phone:'081200000011',name:'Kasir A',email:'kasir@example.invalid',status:'aktif'},{phone:'081200000012',name:'Dapur A',status:'aktif'}]}));
 });
 const {call}=s, hub=(await call('POST','/api/login',{email:'test@example.invalid',password:'test-only-hub-pass'})).body.token;assert.ok(hub);
 const people='/api/business/people',recipe='/api/business/recipe-links',operation='/pos/api/operations';
 const a=await call('POST',people,{action:'outlet',location:'Outlet Uji A'},hub);assert.equal(a.status,200,JSON.stringify(a.body));const outlet=a.body.outlets[0].id;
 const bOut=await call('POST',people,{action:'outlet',location:'Outlet Uji B'},hub);const other=bOut.body.outlets.find(o=>o.n==='Outlet Uji B').id;
 assert.equal((await call('POST',people,{action:'outlet',location:'Outlet Uji A'},hub)).status,409);
 assert.equal((await call('POST',people,{action:'employee',phone:'081200000011',role:'Kasir',outlet,password:'test-cashier-password'},hub)).status,200);
 assert.equal((await call('POST',people,{action:'employee',phone:'081200000012',role:'Produksi',kitchen:'KB',password:'test-kitchen-password'},hub)).status,200);
 const cashier=(await call('POST','/pos/api/login',{identifier:'KASIR@example.invalid',password:'test-cashier-password'})).body.token;
 const cook=(await call('POST','/pos/api/login',{phone:'081200000012',password:'test-kitchen-password'})).body.token;
 assert.ok(cashier&&cook);
 assert.equal((await call('GET',people,undefined,cashier)).status,401);
 const flour=(await call('POST','/api/hpp/bahan',{nama:'Tepung uji',satuan:'gram',harga:10},hub)).body.bahan;
 const r=(await call('POST','/api/hpp/produk',{nama:'Kue uji',porsiHasil:10,resep:[{bahanId:flour.id,jumlah:100}]},hub)).body.produk;
 const sku=(await call('POST',recipe,{action:'create',recipeId:r.id,price:2000,category:'basah',kitchen:'KB'},hub)).body.links[0].productId;
 const op=(id,action,fields,token)=>call('POST',operation,{id:'synthetic-'+id,action,...fields},token);
 assert.equal((await op('raw-other','raw-in',{kitchen:'RT',materialId:flour.id,qty:100,note:'test'},cook)).status,403);
 assert.equal((await op('raw-cashier','raw-in',{kitchen:'KB',materialId:flour.id,qty:100,note:'test'},cashier)).status,403);
 assert.equal((await op('raw-0001','raw-in',{kitchen:'KB',materialId:flour.id,qty:300,note:'supplier test'},cook)).status,200);
 const prod={kitchen:'KB',productId:sku,qty:10};
 assert.equal((await op('produce-01','produce',prod,cook)).status,200);
 assert.equal((await op('produce-01','produce',prod,cook)).body.replayed,true);
 assert.equal((await op('produce-02','produce',{...prod,qty:1000},cook)).status,409);
 const kitchen=(await call('GET',operation,undefined,cook)).body;
 assert.equal(kitchen.raw['KB:'+flour.id],200);assert.equal(kitchen.finished['KB:'+sku],10);
 assert.equal((await op('dispatch-01','dispatch',{...prod,qty:7,outlet},cook)).status,200);
 assert.equal((await op('dispatch-02','dispatch',{...prod,qty:2,outlet},cook)).status,200);
 assert.equal((await op('cancel-001','cancel-dispatch',{shipmentId:'synthetic-dispatch-02',note:'Belum berangkat'},cook)).status,200);
 const rece=await op('receipt-01','receive',{shipmentId:'synthetic-dispatch-01'},cashier);assert.equal(rece.status,200,JSON.stringify(rece.body));
 assert.equal((await op('receipt-01','receive',{shipmentId:'synthetic-dispatch-01'},cashier)).body.replayed,true);
 assert.equal((await op('receipt-02','receive',{shipmentId:'synthetic-dispatch-01'},cashier)).status,409);
 const pull=await call('GET','/pos/api/pull?since=0',undefined,cashier);assert.equal(pull.status,200);
 assert.equal(pull.body.strict,true);assert.equal(pull.body.changes.find(c=>c.col==='stock'&&c.id===outlet+':'+sku).data.q,7);
 assert.ok(!pull.body.changes.some(c=>c.col==='hubInventory'));
 assert.equal((await call('POST','/pos/api/push',{batchId:'synthetic-wrong-out',ops:[{col:'stock',id:other+':'+sku,delta:-1}]},cashier)).status,403);
 const at=Date.parse('2026-12-20T12:00:00+07:00'),body={batchId:'synthetic-sale-01',ops:[{col:'history',id:'h-test',data:{id:'h-test',no:'#1',at,out:outlet,total:4000,items:[{id:sku,name:'Kue uji',qty:2,price:2000,hpp:100}],pays:[{m:'cash',a:4000}]}},{col:'stock',id:outlet+':'+sku,delta:-2}]};
 assert.equal((await call('POST','/pos/api/push',body,cashier)).status,200);
 assert.equal((await call('POST','/pos/api/push',body,cashier)).body.replayed,true);
 assert.equal((await call('POST','/pos/api/push',{...body,ops:[{col:'stock',id:outlet+':'+sku,delta:-1}]},cashier)).status,409);
 const p2=(await call('GET','/pos/api/pull?since=0',undefined,cashier)).body;
 assert.equal(p2.changes.find(c=>c.col==='stock'&&c.id===outlet+':'+sku).data.q,5);
 assert.equal((await call('POST','/pos/api/push',{batchId:'synthetic-negative',ops:[{col:'stock',id:outlet+':'+sku,delta:-20}]},cashier)).status,409);
 // PO production consumes the recipe but is reserved to the order, not retail stock.
 const order={id:'po-test',code:'PO-001',out:outlet,at,status:'open',kst:{KB:'new'},items:[{id:sku,qty:4,price:2000}],pays:[],cust:{name:'Pelanggan Uji'},pick:{d:'2026-12-21',t:'11:00'}};
 assert.equal((await call('POST','/pos/api/push',{batchId:'synthetic-po-01',ops:[{col:'orders',id:order.id,data:order}]},cashier)).status,200);
 assert.equal((await op('po-prod-001','produce-order',{kitchen:'KB',productId:sku,qty:4,orderId:order.id},cook)).status,200);
 const poData=(await call('GET',operation,undefined,cook)).body;
 assert.equal(poData.raw['KB:'+flour.id],160);assert.equal(poData.finished['KB:'+sku],3);
 assert.equal(poData.orders[0].items[0].produced,4);
 const poPull=(await call('GET','/pos/api/pull?since=0',undefined,cook)).body;
 assert.equal(poPull.changes.find(c=>c.col==='orders'&&c.id===order.id).data.kst.KB,'ready');
 const report=(await call('GET','/api/business?from=2026-12-20&to=2026-12-20',undefined,hub)).body;
 assert.equal(report.reconciliation.unposted,1);
 assert.equal(report.storage,'sqlite');assert.equal(report.pos.sales,4000);assert.equal(report.finance.income,0);
 const akun=(await call('POST','/api/keuangan/akun',{nama:'Kas uji',saldoAwal:0},hub)).body.akun.id;
 const catat={tgl:'2026-12-20',akun:{Tunai:akun}};
 assert.equal((await call('POST','/api/penjualan/catat',catat,hub)).status,200);
 assert.equal((await call('POST','/api/penjualan/catat',catat,hub)).body.dilewati,1);
 const finalReport=(await call('GET','/api/business?from=2026-12-20&to=2026-12-20',undefined,hub)).body;
 assert.equal(finalReport.finance.income,4000);assert.equal(finalReport.reconciliation.posted,1);
 assert.ok(fs.existsSync(path.join(s.dir,'erlys-hub.sqlite')));
 assert.ok(!fs.existsSync(path.join(s.dir,'pos-data.json')));
 const backup=await fetch(s.base+'/api/backup',{headers:{Authorization:'Bearer '+hub}});assert.equal(backup.status,200);const bytes=Buffer.from(await backup.arrayBuffer());assert.ok(bytes.includes(Buffer.from('pos-data.json')));assert.ok(bytes.includes(Buffer.from('h-test')));
 const restoredDir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-restore-'));t.after(()=>fs.rmSync(restoredDir,{recursive:true,force:true}));
 const zip=require('../lib/xlsx-read').unzipEntries(bytes),{openStorage,FILES}=require('../lib/storage');
 for(const n of FILES)if(zip[n])fs.writeFileSync(path.join(restoredDir,n),zip[n]);
 const restored=openStorage(restoredDir,true);
 const restoredPos=restored.read('pos-data.json');assert.equal(restoredPos.docs['stock\u0000'+outlet+':'+sku].data.q,5);
 assert.equal(restored.read('keuangan.json').trx.filter(x=>x.ref?.tipe==='kasir').length,1);
 assert.ok(restoredPos.users&&Object.values(restoredPos.users).some(u=>u.hubPhone&&u.hash));
 restored.close();
 const config=(await call('GET','/api/config',undefined,hub)).body;config.employees.find(e=>e.phone==='081200000011').status='nonaktif';
 assert.equal((await call('POST','/api/config',config,hub)).status,200);
 assert.equal((await call('GET','/pos/api/me',undefined,cashier)).status,401);
});

test('POS unified credential login: email or phone, no password-only admin, scoped tokens and credential rotation',async t=>{
 const {call}=await start(t,true,'sqlite',dir=>{
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({adminEmail:'test@example.invalid',adminPassword:'test-only-hub-pass',locations:[{name:'Outlet A',shifts:[]}],employees:[{phone:'081222222221',name:'Kasir Uji',email:'crew@example.invalid',status:'aktif'},{phone:'081222222222',name:'Crew lain',email:'other@example.invalid',status:'aktif'}]}));
 });
 const admin=(await call('POST','/api/login',{email:'test@example.invalid',password:'test-only-hub-pass'})).body.token;
 const {body:master}=await call('POST','/api/business/people',{action:'outlet',location:'Outlet A'},admin);
 const outlet=master.outlets[0].id;
 assert.equal((await call('POST','/api/business/people',{action:'employee',phone:'081222222221',role:'Kasir',outlet,password:'test-crew-password'},admin)).status,200);
 const login=(identifier,password)=>call('POST','/pos/api/login',{identifier,password});
 const owner=await login(' TEST@example.invalid ','test-only-hub-pass');assert.equal(owner.status,200);assert.equal(owner.body.user.role,'Owner');
 assert.equal((await call('GET','/api/config',undefined,owner.body.token)).status,401);
 assert.equal((await call('POST','/pos/api/login',{admin:true,password:'test-only-pos-pass'})).status,401);
 assert.equal((await login('test@example.invalid','test-only-pos-pass')).status,401);
 const crew=await login('CREW@example.invalid','test-crew-password');assert.equal(crew.status,200);assert.equal(crew.body.user.role,'Kasir');
 assert.equal((await login('+62 812-2222-2221','test-crew-password')).status,200);
 assert.equal((await login('crew@example.invalid','test-only-hub-pass')).status,401);
 assert.equal((await call('GET','/api/business/people',undefined,crew.body.token)).status,401);
 assert.equal((await call('POST','/pos/api/me/password',{old:'test-only-hub-pass',new:'test-new-password'},owner.body.token)).status,403);
 const cfg=(await call('GET','/api/config',undefined,admin)).body;
 cfg.employees[1].email='crew@example.invalid';
 assert.equal((await call('POST','/api/config',cfg,admin)).status,200);
 assert.equal((await login('crew@example.invalid','test-crew-password')).status,401);
 assert.equal((await login('081222222221','test-crew-password')).status,200);
 assert.equal((await call('POST','/api/admin/profil',{email:'test@example.invalid',passwordLama:'test-only-hub-pass',passwordBaru:'test-new-hub-password',konfirmasi:'test-new-hub-password'},admin)).status,200);
 assert.equal((await call('GET','/pos/api/me',undefined,owner.body.token)).status,401);
 assert.equal((await login('test@example.invalid','test-new-hub-password')).status,200);
});
