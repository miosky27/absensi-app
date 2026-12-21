const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
test('Operational navigation stays in the Hub shell and has no external redirect',()=>{
 const html=read('public/admin.html'),business=read('public/business.js'),pos=read('pos/public/index.html');
 for(const page of ['produksi','persediaan','distribusi','penjualan','invoice']){
  assert.match(html,new RegExp('data-page="'+page+'"'));assert.match(html,new RegExp('id="page-'+page+'"'));
 }
 assert.doesNotMatch(business,/location\.assign\('\/pos/);
 assert.match(pos,/if\(HUB_EMBED\)document\.body\.classList\.add\('hub-embedded'\)/);
 assert.match(pos,/body\.hub-embedded #nav\{display:none!important\}/);
 assert.match(pos,/Belum ada produk siap jual/);
 assert.match(pos,/sc==='production'\?\['plan','produce','produce-order'\]/);
 assert.match(pos,/sc==='distribution'\?\['dispatch'\]/);
 assert.match(pos,/sc==='raw'\?\['raw-in','raw-waste','minimum','raw-count'\]/);
 assert.match(pos,/sc==='finished'\?\['finished-waste','finished-count'\]/);
 assert.match(pos,/sc==='inventory'\?\['raw-in','raw-waste','finished-waste','minimum','raw-count','finished-count'\]/);
});
test('One workspace routes all module buttons, ignores forged messages, restores native panels',()=>{
 const post=[],handlers={},els={};const frameWindow={postMessage:(d,o)=>post.push([d,o])};
 function element(id){return els[id]||=( {hidden:false,src:'',textContent:'',setAttribute(){},hasAttribute(k){return k==='src'&&!!this.src},removeAttribute(k){if(k==='src')this.src=''},contentWindow:frameWindow});}
 const ctx=vm.createContext({document:{getElementById:element,querySelectorAll:()=>[],querySelector:()=>null,addEventListener:(k,f)=>handlers[k]=f},window:{addEventListener:(k,f)=>handlers[k]=f},location:{origin:'https://example.invalid'},console});
 vm.runInContext(read('public/hub-operations.js'),ctx);
 ctx.goPage=p=>vm.runInContext('hubPosPageChanged('+JSON.stringify(p)+')',ctx);
 const click=route=>handlers.click({target:{closest:s=>s==='[data-pos-open]'?{dataset:{posOpen:route}}:null}});
 ctx.goPage('persediaan');assert.match(element('hubPosFrame').src,/view=operasi&scope=raw/);
 handlers.message({origin:'https://bad.invalid',source:frameWindow,data:{type:'erlys-hub:ready'}});assert.equal(post.length,0);
 handlers.message({origin:'https://example.invalid',source:{},data:{type:'erlys-hub:ready'}});assert.equal(post.length,0);
 handlers.message({origin:'https://example.invalid',source:frameWindow,data:{type:'erlys-hub:ready'}});assert.equal(post.at(-1)[0].scope,'raw');
 const src=element('hubPosFrame').src;
 for(const route of ['operasi:finished','stok','operasi:production','dapur','operasi:distribution','kasir','produk','promo','laporan','retur','pesanan','wa','setelan']){
   click(route);assert.equal(post.at(-1)[0].view,route.split(':')[0]);assert.equal(element('hubPosFrame').src,src);
 }
 click('produk');assert.equal(element('pjBody').hidden,false);
 assert.equal(vm.runInContext('hubPosPage',ctx),'persediaan');
 ctx.loadHpp=()=>{};
 handlers.click({target:{closest:s=>s==='[data-pos-native]'?{dataset:{posNative:'master-bahan'}}:null}});
 assert.equal(element('inventoryMasterBody').hidden,false);assert.equal(element('hubPosWorkspace').hidden,true);
 click('operasi:raw');assert.equal(element('inventoryMasterBody').hidden,true);assert.equal(element('hubPosWorkspace').hidden,false);
 ctx.goPage('invoice');assert.equal(element('hubPosWorkspace').hidden,true);assert.equal(element('pjBody').hidden,false);assert.equal(element('invBody').hidden,false);
 vm.runInContext('resetHubPos()',ctx);assert.equal(element('hubPosFrame').src,'');
});

test('Master management is centralized under Persediaan, recipes link existing catalog IDs',()=>{
 const html=read('public/admin.html'),business=read('public/business.js'),pos=read('pos/public/index.html');
 const inventory=html.match(/<div id="page-persediaan"[\s\S]*?(?=<div id="page-distribusi")/)[0];
 assert.match(inventory,/data-pos-native="master-bahan"/);assert.match(inventory,/data-pos-open="produk"/);
 assert.doesNotMatch(html.match(/<div id="page-penjualan"[\s\S]*?(?=<div id="page-invoice")/)[0],/data-pos-open="produk"/);
 assert.match(business,/body:\{productId,recipeId\}/);assert.doesNotMatch(business,/action:'create',recipeId/);
 assert.match(pos,/PR_RAW\.map\(r=>PR\[r\[0\]\]\)/);
 assert.match(pos,/d\.products\.filter\(p=>p\.kitchen===k/);
});

test('Laporan is report-only, with operational shortcuts moved out',()=>{
 const html=read('public/admin.html'),business=read('public/business.js');
 assert.doesNotMatch(business,/<h3 class="card-title">Modul operasional/);
 assert.match(html.match(/<div id="page-setting"[\s\S]*$/)[0],/id="bizPeople"/);
 assert.match(business,/Rekonsiliasi POS ke keuangan/);
});

test('Cart offers searchable customer master before payment, carries selected ID across retail and PO',()=>{
 const pos=read('pos/public/index.html');
 assert.match(pos,/data-a="custpick"/);
 assert.match(pos,/function customerResults/);
 assert.match(pos,/custId:k\.cust\?\.id/);
 assert.match(pos,/customerId:c\?\.id/);
 assert.match(pos,/P\.credit\|\|P\.custId/);
 assert.match(pos,/D\.customerId\?\{id:D\.customerId\}/);
});

test('Customer master has its own navigation and no duplicate manager inside invoices',()=>{
 const html=read('public/admin.html'),ui=read('public/customers.js');
 assert.match(html,/data-page="pelanggan"/);assert.match(html,/id="page-pelanggan"/);
 assert.doesNotMatch(html,/data-invtab="pelanggan"|INV_VIEW\.pelanggan|invFPelBaru/);
 assert.match(ui,/\/api\/customers/);assert.match(ui,/Riwayat belanja/);assert.match(ui,/Saldo poin/);
});
test('POS totals apply points instead of automatic promo and manual discount',()=>{
 const html=read('pos/public/index.html'),src=html.slice(html.indexOf('function totals('),html.indexOf('function fresh('));
 const items=[{id:'p',qty:2}],cart={items,cust:{id:'customer'},pointUsed:1000,mode:'retail'};
 const ctx=vm.createContext({S:{cart,cfg:{tax:0,mode:'excl',round:false},promos:[{}]},PR:{p:{price:20000}},calcPromos:()=>({amt:5000,list:[{amt:5000}]})});
 vm.runInContext(src,ctx);
 let v=ctx.totals(items,{kind:'rp',val:2000});assert.equal(v.total,30000);assert.equal(v.disc,10000);assert.equal(v.pointUsed,1000);assert.equal(v.pdisc,0);assert.equal(v.promos.length,0);
 cart.pointUsed=0;v=ctx.totals(items,{kind:'rp',val:2000});assert.equal(v.total,33000);assert.equal(v.pdisc,5000);assert.equal(v.pointUsed,undefined);
});
